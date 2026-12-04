import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Proveedores (D35): la ficha muestra las compras nacionales recibidas en Bodega y un
 * proveedor suspendido o archivado no recibe importaciones ni compras nuevas.
 */

/** RUC de sociedad privada (tercer dígito 9) válido y al azar, para no chocar entre corridas. */
function randomRuc() {
  for (;;) {
    const body = `17${'9'}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    const weights = [4, 3, 2, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((t, w, i) => t + Number(body[i]) * w, 0);
    const check = (11 - (sum % 11)) % 11;
    if (check < 10) return `${body}${check}001`;
  }
}

describe('Proveedores', () => {
  const MARK = `ZZP${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  const seedWarehouse = async () =>
    (
      await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
        [a.companyId, a.branchId, `${MARK} Bodega`, `${MARK}${randomUUID().slice(0, 4)}`],
      )
    ).rows[0].id as string;

  const seedProduct = async () =>
    (
      await pool.query(`INSERT INTO products (company_id, name, sku, sale_price) VALUES ($1, $2, $3, 10) RETURNING id`, [
        a.companyId,
        `${MARK} Producto`,
        `${MARK}-${randomUUID().slice(0, 6)}`,
      ])
    ).rows[0].id as string;

  it('la ficha de un proveedor nacional muestra sus facturas de compra y la lista las cuenta', async () => {
    const asA = api(app, a.token);
    const created = await asA.post('/api/supplier-admin/suppliers', {
      supplier_type: 'national',
      legal_name: `${MARK} Distribuidora`,
      tax_id: randomRuc(),
    });
    expect(created.status).toBe(201);
    const supplierId = created.body.id as string;

    const received = await asA.post('/api/bodega/receiving/national', {
      supplier_id: supplierId,
      invoice_number: `001-001-${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
      invoice_date: '2026-12-01',
      warehouse_id: await seedWarehouse(),
      lines: [{ product_id: await seedProduct(), quantity: 4, unit_cost: 2.5 }],
    });
    expect(received.status).toBe(201);

    const detail = await asA.get(`/api/supplier-admin/suppliers/${supplierId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.purchases).toHaveLength(1);
    expect(detail.body.purchases[0].subtotal).toBe(10);
    expect(detail.body.totals.purchases).toBe(1);
    expect(detail.body.totals.purchases_total).toBe(10);

    const list = await asA.get(`/api/supplier-admin/suppliers?search=${encodeURIComponent(MARK)}&type=national`);
    expect(list.body.items.find((s: { id: string }) => s.id === supplierId)?.purchases).toBe(1);
  });

  it('un proveedor suspendido no recibe importaciones ni compras nuevas', async () => {
    const asA = api(app, a.token);
    const foreign = await asA.post('/api/supplier-admin/suppliers', { supplier_type: 'international', legal_name: `${MARK} Factory`, country: 'China' });
    const national = await asA.post('/api/supplier-admin/suppliers', { supplier_type: 'national', legal_name: `${MARK} Local`, tax_id: randomRuc() });
    expect(foreign.status).toBe(201);
    expect(national.status).toBe(201);
    for (const id of [foreign.body.id, national.body.id]) {
      expect((await asA.post(`/api/supplier-admin/suppliers/${id}/status`, { status: 'suspended' })).status).toBe(201);
    }
    const productId = await seedProduct();

    const imported = await asA.post('/api/imports', {
      supplier_id: foreign.body.id,
      import_date: '2026-12-01',
      incoterm: 'FOB',
      items: [{ product_id: productId, quantity: 1, fob_unit_price: 1 }],
    });
    expect(imported.status).toBe(400);
    expect(imported.body.message).toContain('suspendido');

    const bought = await asA.post('/api/bodega/receiving/national', {
      supplier_id: national.body.id,
      invoice_number: '001-001-000000001',
      invoice_date: '2026-12-01',
      warehouse_id: await seedWarehouse(),
      lines: [{ product_id: productId, quantity: 1, unit_cost: 1 }],
    });
    expect(bought.status).toBe(400);
    expect(bought.body.message).toContain('suspendido');

    // La lista de activos (la que usa Nueva importación) no lo trae.
    const active = await asA.get(`/api/supplier-admin/suppliers?type=international&status=active&pageSize=100&search=${encodeURIComponent(MARK)}`);
    expect(active.body.items.map((s: { id: string }) => s.id)).not.toContain(foreign.body.id);
  });
});
