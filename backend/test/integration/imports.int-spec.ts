import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Importaciones (D40): lista con indicadores, estados con orden fijo, datos del embarque
 * editables, anulación con motivo y seguimiento (antes «Embarques y aduana») dentro de la importación.
 */
describe('Importaciones', () => {
  const MARK = `ZZI${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let supplierId: string;
  let productId: string;
  let warehouseId: string;

  const createImport = async (extra: object = {}) => {
    const res = await api(app, a.token).post('/api/imports', {
      supplier_id: supplierId,
      import_date: '2026-12-01',
      incoterm: 'FOB',
      country: 'China',
      bl_number: `${MARK}-BL-${randomUUID().slice(0, 4)}`,
      estimated_arrival: '2026-12-20',
      items: [{ product_id: productId, quantity: 10, fob_unit_price: 2 }],
      ...extra,
    });
    expect(res.status).toBe(201);
    return (res.body.id ?? res.body.import?.id) as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    const s = await api(app, a.token).post('/api/supplier-admin/suppliers', { supplier_type: 'international', legal_name: `${MARK} Factory`, country: 'China' });
    expect(s.status).toBe(201);
    supplierId = s.body.id;
    productId = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`])).rows[0].id;
    warehouseId = (await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type, operating_type, is_active) VALUES ($1, $2, $3, $4, 'physical', 'principal', true) RETURNING id`,
      [a.companyId, a.branchId, `${MARK} Bodega`, `${MARK}W`],
    )).rows[0].id;
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('lista con indicadores y filtros; el detalle trae estados permitidos', async () => {
    const id = await createImport();
    const asA = api(app, a.token);
    const list = await asA.get(`/api/import-admin/imports?search=${MARK}&view=open`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(id);
    expect(list.body.kpis).toEqual(expect.objectContaining({ pending: expect.any(Number), late: expect.any(Number), to_receive: expect.any(Number) }));
    const detail = await asA.get(`/api/import-admin/imports/${id}`);
    expect(detail.body.import).toMatchObject({ status: 'PENDING', status_label: 'Pedido', supplier: `${MARK} Factory` });
    expect(detail.body.allowed).toEqual(['IN_TRANSIT', 'CUSTOMS']);
    expect(detail.body).toMatchObject({ can_cancel: true, can_receive: true, totals: { units: 10, received: 0 } });
    expect((await api(app, b.token).get(`/api/import-admin/imports/${id}`)).status).toBe(404);
  });

  it('los estados siguen su orden: «en bodega» solo lo pone Recepción', async () => {
    const id = await createImport();
    const asA = api(app, a.token);
    expect((await asA.post(`/api/import-admin/imports/${id}/status`, { status: 'WAREHOUSE' })).status).toBe(400);
    expect((await asA.post(`/api/import-admin/imports/${id}/status`, { status: 'IN_TRANSIT', note: 'Zarpó' })).status).toBe(201);
    expect((await asA.post(`/api/import-admin/imports/${id}/status`, { status: 'CUSTOMS' })).status).toBe(201);
    const back = await asA.post(`/api/import-admin/imports/${id}/status`, { status: 'PENDING' });
    expect(back.status).toBe(409);
    const detail = (await asA.get(`/api/import-admin/imports/${id}`)).body;
    expect(detail.import.status).toBe('CUSTOMS');
    expect(detail.tracking.events.map((e: { title: string }) => e.title)).toEqual(['En tránsito → En aduana', 'Pedido → En tránsito']);
    // La vieja ruta de estado libre ya no existe.
    expect((await asA.patch(`/api/imports/${id}/status`, { status: 'WAREHOUSE' })).status).toBe(404);
  });

  it('edita los datos del embarque y el seguimiento; la DAI pasa a la cabecera', async () => {
    const id = await createImport();
    const asA = api(app, a.token);
    const container = `MSCU${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    const edited = await asA.patch(`/api/import-admin/imports/${id}`, { estimated_arrival: '2026-12-28', courier: 'MSC', tracking_number: 'TRK-1' });
    expect(edited.status).toBe(200);
    expect(edited.body.import).toMatchObject({ courier: 'MSC', tracking_number: 'TRK-1' });
    expect(edited.body.tracking.events[0].title).toBe('Nueva llegada estimada: 2026-12-28');
    expect((await asA.patch(`/api/import-admin/imports/${id}`, { estimated_arrival: '28/12/2026' })).status).toBe(400);

    const tracking = await asA.patch(`/api/import-admin/imports/${id}/tracking`, { mode: 'sea', container_number: container, origin_port: 'Shanghái', destination_port: 'Guayaquil', etd: '2026-12-02' });
    expect(tracking.status).toBe(200);
    expect(tracking.body.expedition).toMatchObject({ mode: 'sea', container_number: container, destination_port: 'Guayaquil' });
    expect((await asA.patch(`/api/import-admin/imports/${id}/tracking`, { mode: 'barco' })).status).toBe(400);

    expect((await asA.post(`/api/import-admin/imports/${id}/events`, { title: 'Llegó a Guayaquil', location: 'Puerto de Guayaquil' })).status).toBe(201);
    const doc = await asA.post(`/api/import-admin/imports/${id}/documents`, { document_type: 'dai', document_number: '028-2026-10-00012345' });
    expect(doc.status).toBe(201);
    expect(doc.body.documents[0]).toMatchObject({ document_type: 'dai', document_number: '028-2026-10-00012345' });
    expect((await asA.get(`/api/import-admin/imports/${id}`)).body.import.customs_declaration_number).toBe('028-2026-10-00012345');
    const list = await asA.get(`/api/import-admin/imports?search=${container}&view=all`);
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([id]);
    expect((await api(app, b.token).post(`/api/import-admin/imports/${id}/events`, { title: 'Intruso' })).status).toBe(404);
  });

  it('se anula con motivo mientras no se reciba nada; recibida en parte ya no', async () => {
    const asA = api(app, a.token);
    const id = await createImport();
    expect((await asA.post(`/api/import-admin/imports/${id}/cancel`, { reason: 'x' })).status).toBe(400);
    const cancelled = await asA.post(`/api/import-admin/imports/${id}/cancel`, { reason: 'Pedido duplicado por error' });
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.import).toMatchObject({ status: 'CANCELED', cancel_reason: 'Pedido duplicado por error' });
    expect(cancelled.body).toMatchObject({ can_cancel: false, can_receive: false, allowed: [] });
    expect((await asA.patch(`/api/import-admin/imports/${id}`, { courier: 'X' })).status).toBe(409);

    const received = await createImport();
    const lines = (await asA.get(`/api/bodega/receiving/imports/${received}`)).body.lines as Array<{ id: string }>;
    const r = await asA.post('/api/bodega/receiving/import', { import_id: received, warehouse_id: warehouseId, lines: [{ import_item_id: lines[0].id, received: 4, damaged: 0 }] });
    expect(r.status).toBe(201);
    const detail = (await asA.get(`/api/import-admin/imports/${received}`)).body;
    expect(detail.import.status).toBe('PARTIAL');
    expect(detail).toMatchObject({ can_cancel: false, totals: { received: 4 } });
    expect(detail.receipts).toHaveLength(1);
    expect((await asA.post(`/api/import-admin/imports/${received}/cancel`, { reason: 'Ya no se quiere' })).status).toBe(409);
  });
  describe('costeo ecuatoriano completo (D41)', () => {
    let light: string;
    let heavy: string;
    const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    beforeAll(async () => {
      const mk = async (label: string) =>
        (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} ${label}`, `${MARK}-${label}`])).rows[0].id as string;
      light = await mk('LIVIANO');
      heavy = await mk('PESADO');
    });

    const items = () => [
      // Caro y liviano: 10 × $10, 100 kg en total, salvaguardia 10 %, ICE $20.
      { product_id: light, quantity: 10, fob_unit_price: 10, ad_valorem_rate: 10, weight_kg: 100, volume_m3: 1, safeguard_rate: 10, ice_amount: 20 },
      // Barato y pesado: 10 × $1, 300 kg, arancel específico $0,50 por unidad.
      { product_id: heavy, quantity: 10, fob_unit_price: 1, ad_valorem_rate: 0, weight_kg: 300, volume_m3: 3, specific_duty_unit: 0.5 },
    ];

    it('reparte el flete por peso y suma arancel específico, salvaguardia e ICE a la base del IVA', async () => {
      const asA = api(app, a.token);
      const preview = await asA.post('/api/imports/liquidation/preview', { import_date: '2026-12-01', incoterm: 'FOB', allocation_basis: 'weight', freight_cost: 400, insurance_cost: 0, isd_applies: false, items: items() });
      expect(preview.status).toBe(201);
      const [l, h] = preview.body.lines;
      expect([l.freight_amount, h.freight_amount]).toEqual([100, 300]);
      expect(l.cif_amount).toBe(200);
      expect(l.safeguard_amount).toBe(20);
      expect(l.ice_amount).toBe(20);
      expect(h.specific_duty_amount).toBe(5);
      const { fodinfa_rate, import_iva_rate } = preview.body.params;
      const fodinfa = r2((200 * fodinfa_rate) / 100);
      expect(l.iva_amount).toBe(r2(((200 + 20 + 20 + fodinfa + 20) * import_iva_rate) / 100));
      expect(l.landed_total).toBe(r2(200 + 20 + 20 + fodinfa + 20));
      expect(preview.body.totals).toMatchObject({ specific_duty: 5, safeguard: 20, ice: 20, weight_kg: 400 });

      // Por valor, el caro se lleva casi todo el flete.
      const byValue = await asA.post('/api/imports/liquidation/preview', { import_date: '2026-12-01', freight_cost: 400, items: items() });
      expect(byValue.body.lines[0].freight_amount).toBeGreaterThan(300);
    });

    it('respeta el incoterm y pide peso si se reparte por peso', async () => {
      const asA = api(app, a.token);
      const cif = await asA.post('/api/imports/liquidation/preview', { incoterm: 'CIF', freight_cost: 50, items: items() });
      expect(cif.status).toBe(400);
      expect(cif.body.message).toMatch(/CIF el flete ya viene/);
      const cfr = await asA.post('/api/imports/liquidation/preview', { incoterm: 'CFR', freight_cost: 0, insurance_cost: 5, items: items() });
      expect(cfr.status).toBe(201);
      const noWeight = await asA.post('/api/imports/liquidation/preview', { allocation_basis: 'weight', freight_cost: 10, items: [{ product_id: light, quantity: 1, fob_unit_price: 1 }] });
      expect(noWeight.status).toBe(400);
      expect(noWeight.body.message).toMatch(/peso/);
    });

    it('los gastos detallados reemplazan al estimado antes de recibir y ajustan el costo después', async () => {
      const asA = api(app, a.token);
      const id = await createImport({ allocation_basis: 'weight', freight_cost: 400, local_costs: 999, items: items() });
      const before = (await asA.get(`/api/imports/${id}`)).body;
      expect(Number(before.local_costs)).toBe(999);

      // Antes de recibir: el gasto real reemplaza al estimado y se reparte por unidades.
      const added = await asA.post(`/api/import-admin/imports/${id}/costs`, { concept: 'storage', amount: 50, iva_rate: 15, basis: 'units', supplier_name: 'Contecon', invoice_number: '001-001-000000045' });
      expect(added.status).toBe(201);
      expect(added.body.costs[0]).toMatchObject({ amount: 50, iva_amount: 7.5, after_receipt: false });
      const liq = (await asA.get(`/api/imports/${id}`)).body;
      expect(liq.items.map((i: { local_costs_amount: number }) => i.local_costs_amount)).toEqual([25, 25]);
      expect((await asA.post(`/api/import-admin/imports/${id}/costs`, { concept: 'storage', amount: 10, invoice_number: '12' })).status).toBe(400);

      // Se recibe el producto liviano; luego llega el demoraje y ajusta el costo de lo recibido.
      const lines = (await asA.get(`/api/bodega/receiving/imports/${id}`)).body.lines as Array<{ id: string; product_id: string }>;
      const lightLine = lines.find((x) => x.product_id === light)!;
      expect((await asA.post('/api/bodega/receiving/import', { import_id: id, warehouse_id: warehouseId, lines: [{ import_item_id: lightLine.id, received: 10, damaged: 0 }] })).status).toBe(201);
      const batch = await pool.query('SELECT id, unit_cost FROM product_batches WHERE import_id = $1 AND product_id = $2', [id, light]);
      const unitBefore = Number(batch.rows[0].unit_cost);

      const late = await asA.post(`/api/import-admin/imports/${id}/costs`, { concept: 'demurrage', amount: 40, basis: 'units' });
      expect(late.status).toBe(201);
      const lateCost = late.body.costs.find((c: { concept: string }) => c.concept === 'demurrage');
      expect(lateCost).toMatchObject({ after_receipt: true, sold_share: 0 });
      expect(late.body.import.post_receipt_costs).toBe(40);
      const batchAfter = await pool.query('SELECT unit_cost FROM product_batches WHERE id = $1', [batch.rows[0].id]);
      expect(Number(batchAfter.rows[0].unit_cost)).toBeCloseTo(unitBefore + 2, 4); // $20 de 10 unidades
      expect((await asA.post(`/api/import-admin/imports/${id}/costs/${lateCost.id}/remove`, {})).status).toBe(409);

      // Lo que falta recibir entra ya con el costo ajustado.
      const heavyLine = lines.find((x) => x.product_id === heavy)!;
      const heavyCost = Number((await pool.query('SELECT unit_cost FROM import_items WHERE id = $1', [heavyLine.id])).rows[0].unit_cost);
      expect((await asA.post('/api/bodega/receiving/import', { import_id: id, warehouse_id: warehouseId, lines: [{ import_item_id: heavyLine.id, received: 10, damaged: 0 }] })).status).toBe(201);
      const heavyBatch = await pool.query('SELECT unit_cost FROM product_batches WHERE import_id = $1 AND product_id = $2', [id, heavy]);
      expect(Number(heavyBatch.rows[0].unit_cost)).toBeCloseTo(heavyCost, 4);
    });

    it('guarda los datos de la declaración aduanera', async () => {
      const asA = api(app, a.token);
      const id = await createImport();
      const saved = await asA.patch(`/api/import-admin/imports/${id}`, { customs_regime: '10', inspection_channel: 'physical', senae_liquidation_number: 'LIQ-123', taxes_paid_at: '2026-12-03' });
      expect(saved.status).toBe(200);
      expect(saved.body.import).toMatchObject({ customs_regime: '10', inspection_channel: 'physical', senae_liquidation_number: 'LIQ-123' });
      expect(saved.body.customs_regimes['10']).toMatch(/consumo/);
    });
  });
});
