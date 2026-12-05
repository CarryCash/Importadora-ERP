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
});
