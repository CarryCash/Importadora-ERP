import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  api,
  createPool,
  createTestApp,
  setupTwoCompanies,
  TestCompany,
} from './helpers';

/*
 * Aislamiento multiempresa (decisión D13, prioridad P0).
 *
 * Estrategia de caja negra:
 *   1. La empresa B crea registros (por su API cuando existe, o por SQL con su
 *      company_id explícito) que llevan un MARCADOR único en el texto.
 *   2. ESCRITURA: lo que B crea por la API debe quedar con company_id = B.
 *      Varias tablas tienen DEFAULT company_id = empresa A, así que un INSERT
 *      que olvide la empresa escribiría en la A sin dar error.
 *   3. LECTURA: el administrador de A recorre todos los listados GET; ninguna
 *      respuesta puede contener el marcador de B.
 *
 * Así se detecta una fuga sin importar en qué consulta SQL esté.
 */

const READ_ENDPOINTS = [
  '/api/company/roles',
  '/api/company/settings',
  '/api/customers',
  '/api/customers/analytics',
  '/api/customers/export.csv',
  '/api/dispatch/orders',
  '/api/dispatch/sales',
  '/api/dispatch/waves',
  '/api/finance/cost-centers',
  '/api/finance/expenses',
  '/api/finance/summary',
  '/api/finance/supplier-payments',
  '/api/imports',
  '/api/imports/containers/active',
  '/api/imports/containers/alerts',
  '/api/inventory',
  '/api/inventory/balances',
  '/api/inventory/cost-layers',
  '/api/inventory/counts',
  '/api/inventory/forecasting',
  '/api/inventory/product-totals',
  '/api/inventory/stats',
  '/api/inventory/valuation',
  '/api/inventory/warehouses',
  '/api/logistics/configuration',
  '/api/logistics/control/context',
  '/api/logistics/costs/context',
  '/api/logistics/deliveries/upcoming',
  '/api/logistics/docks/context',
  '/api/logistics/export-shipments',
  '/api/logistics/import-expeditions',
  '/api/logistics/import-expeditions/sources',
  '/api/logistics/inventory/context',
  '/api/logistics/inventory/counts',
  '/api/logistics/inventory/movements',
  '/api/logistics/inventory/serials',
  '/api/logistics/inventory/trace',
  '/api/logistics/quality/context',
  '/api/logistics/returns',
  '/api/logistics/returns/context',
  '/api/logistics/stats',
  '/api/product-pricing/available',
  '/api/product-pricing/branches',
  '/api/product-pricing/lists',
  '/api/products',
  '/api/receiving',
  '/api/receiving/purchase-orders',
  '/api/receiving/sources',
  '/api/reports/aging-balance',
  '/api/reports/cost-centers',
  '/api/reports/customers',
  '/api/reports/dashboard',
  '/api/reports/inventory-fifo',
  '/api/reports/purchases-imports',
  '/api/reports/sales-margin',
  '/api/sales',
  '/api/sales/quotes',
  '/api/sales/returns',
  '/api/sales/summary',
  '/api/security/approval-requests',
  '/api/security/approval-workflows',
  '/api/security/audit',
  '/api/security/branches',
  '/api/security/departments',
  '/api/security/invitations',
  '/api/security/login-attempts',
  '/api/security/sessions',
  '/api/storage/inventory',
  '/api/storage/locations',
  '/api/storage/movements',
  '/api/storage/replenishment',
  '/api/storage/rules',
  '/api/storage/suggestions',
  '/api/suppliers',
  '/api/suppliers/approvals',
  '/api/suppliers/categories',
  '/api/suppliers/dashboard',
  '/api/suppliers/evaluations',
  '/api/tms/context',
  '/api/tms/trips',
  '/api/transfers',
  '/api/transfers/context',
  '/api/users',
];

describe('Aislamiento multiempresa', () => {
  const MARK = `ZZB${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  const createdByB: Record<string, { table: string; id: string }> = {};

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    const asB = api(app, b.token);

    // Registros creados por la API de B.
    const viaApi: Array<[string, string, string, object]> = [
      [
        'customer',
        'customers',
        '/api/customers',
        {
          name: `${MARK} Cliente`,
          customer_type: 'natural',
          identification_type: 'cedula',
        },
      ],
      [
        'supplier',
        'suppliers',
        '/api/suppliers',
        { name: `${MARK} Proveedor`, supplier_type: 'national' },
      ],
      [
        'product',
        'products',
        '/api/products',
        { name: `${MARK} Producto`, sku: `${MARK}-SKU`, sale_price: 10 },
      ],
      [
        'expense',
        'expenses',
        '/api/finance/expenses',
        {
          description: `${MARK} Gasto`,
          amount: 5,
          category: 'otros',
          date: '2026-11-20',
        },
      ],
    ];
    for (const [key, table, path, body] of viaApi) {
      const response = await asB.post(path, body);
      if (response.status >= 300) {
        throw new Error(
          `B no pudo crear ${key}: ${response.status} ${JSON.stringify(response.body)}`,
        );
      }
      createdByB[key] = { table, id: response.body.id };
    }

    // Registros sembrados por SQL con company_id explícito de B (no hay API simple).
    const warehouse = await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code) VALUES ($1, $2, $3, $4) RETURNING id`,
      [b.companyId, b.branchId, `${MARK} Bodega`, MARK.slice(0, 10)],
    );
    createdByB.warehouse = { table: 'warehouses', id: warehouse.rows[0].id };
    const sale = await pool.query(
      `INSERT INTO sales (company_id, branch_id, customer_id, sale_date, status, total_amount, notes)
       VALUES ($1, $2, $3, CURRENT_DATE, 'completed', 99, $4) RETURNING id`,
      [b.companyId, b.branchId, createdByB.customer.id, `${MARK} Venta`],
    );
    createdByB.sale = { table: 'sales', id: sale.rows[0].id };
    const delivery = await pool.query(
      `INSERT INTO deliveries (company_id, sale_id, delivery_number, status, driver_name, delivery_address)
       VALUES ($1, $2, $3, 'En Ruta', $4, $5) RETURNING id`,
      [
        b.companyId,
        sale.rows[0].id,
        MARK,
        `${MARK} Conductor`,
        `${MARK} Dirección`,
      ],
    );
    createdByB.delivery = { table: 'deliveries', id: delivery.rows[0].id };
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('ESCRITURA: lo que B crea por la API queda registrado en la empresa B', async () => {
    const wrong: string[] = [];
    for (const [key, { table, id }] of Object.entries(createdByB)) {
      const row = await pool.query(
        `SELECT company_id FROM ${table} WHERE id = $1`,
        [id],
      );
      if (row.rows[0]?.company_id !== b.companyId)
        wrong.push(`${key} → ${row.rows[0]?.company_id}`);
    }
    expect(wrong).toEqual([]);
  });

  it('LECTURA: ningún listado de la empresa A muestra datos de la empresa B', async () => {
    const asA = api(app, a.token);
    const leaks: string[] = [];
    const statuses: Record<string, number> = {};
    for (const path of READ_ENDPOINTS) {
      const response = await asA.get(path);
      statuses[path] = response.status;
      const text = response.text ?? '';
      if (text.includes(MARK) || text.includes(b.username))
        leaks.push(`${path} (${response.status})`);
    }
    // Deja constancia de los endpoints que no responden 200 (no es fuga, pero conviene revisarlos).
    const nonOk = Object.entries(statuses).filter(
      ([, status]) => status !== 200,
    );
    if (nonOk.length)
      console.log(
        'Endpoints sin 200:',
        JSON.stringify(Object.fromEntries(nonOk)),
      );
    expect(leaks).toEqual([]);
  });

  it('LECTURA: A no puede abrir por id un registro de B', async () => {
    const asA = api(app, a.token);
    const direct: Array<[string, string]> = [
      ['customer', `/api/customers/${createdByB.customer.id}`],
      ['supplier', `/api/suppliers/${createdByB.supplier.id}`],
      ['product', `/api/products/${createdByB.product.id}`],
      ['sale', `/api/sales/${createdByB.sale.id}`],
    ];
    const leaks: string[] = [];
    for (const [key, path] of direct) {
      const response = await asA.get(path);
      if (response.status === 200 && (response.text ?? '').includes(MARK))
        leaks.push(`${key} ${path}`);
    }
    expect(leaks).toEqual([]);
  });

  it('ESCRITURA: A no puede modificar por id una entrega de B', async () => {
    const asA = api(app, a.token);
    const id = createdByB.delivery.id;
    const status = await asA.patch(`/api/logistics/deliveries/${id}/status`, {
      status: 'Cancelado',
    });
    const assign = await asA.patch(`/api/logistics/deliveries/${id}/assign`, {
      driver_name: 'Intruso',
      vehicle_plate: 'XXX-000',
      scheduled_time: '2026-11-30T10:00:00',
    });
    expect(status.status).toBe(404);
    expect(assign.status).toBe(404);
    const row = await pool.query(
      'SELECT status, driver_name FROM deliveries WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({
      status: 'En Ruta',
      driver_name: `${MARK} Conductor`,
    });
  });

  it('LECTURA: las estadísticas de logística de A no cuentan entregas de B', async () => {
    const before = (await api(app, a.token).get('/api/logistics/stats')).body
      .inTransit;
    await pool.query(
      `INSERT INTO deliveries (company_id, sale_id, delivery_number, status)
       VALUES ($1, $2, $3, 'En Ruta')`,
      [b.companyId, createdByB.sale.id, `${MARK}-2`],
    );
    const after = (await api(app, a.token).get('/api/logistics/stats')).body
      .inTransit;
    expect(after).toBe(before);
  });

  describe('Transferencia de inventario (POST /api/inventory/transfer)', () => {
    let sourceInventoryId: string;
    let ownWarehouseId: string;

    // Bodega con su ubicación predeterminada activa (requisito del destino).
    const seedWarehouse = async (company: TestCompany, label: string) => {
      const code = `${label}${randomUUID().slice(0, 6)}`;
      const warehouse = await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code) VALUES ($1, $2, $3, $4) RETURNING id`,
        [company.companyId, company.branchId, `${MARK} ${label}`, code],
      );
      const warehouseId = warehouse.rows[0].id as string;
      const existing = await pool.query(
        `SELECT id FROM storage_locations WHERE warehouse_id = $1 AND is_default AND status = 'active'`,
        [warehouseId],
      );
      const locationId = existing.rowCount
        ? (existing.rows[0].id as string)
        : ((
            await pool.query(
              `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default)
               VALUES ($1, $2, $3, $4, true) RETURNING id`,
              [company.companyId, warehouseId, `${code}-DEF`, 'Predeterminada'],
            )
          ).rows[0].id as string);
      return { warehouseId, locationId };
    };

    beforeAll(async () => {
      const product = await api(app, a.token).post('/api/products', {
        name: 'Producto A transferible',
        sku: `A-${randomUUID().slice(0, 8)}`,
        sale_price: 10,
      });
      if (product.status >= 300)
        throw new Error(`A no pudo crear producto: ${product.status}`);
      const batch = await pool.query(
        `INSERT INTO product_batches (product_id, batch_number, expiration_date)
         VALUES ($1, $2, '2030-01-01') RETURNING id`,
        [product.body.id, `L-${randomUUID().slice(0, 8)}`],
      );
      // La migración 20261121 copió cada batch a inventory_lots con el mismo id, y
      // la transferencia depende de eso (FK inventory_balances.lot_id). Los batches
      // que crea hoy Recepción no reciben su lote: hallazgo documentado en la auditoría.
      await pool.query(
        `INSERT INTO inventory_lots (id, company_id, product_id, lot_number, expiration_date, initial_quantity, current_quantity, status)
         SELECT id, $2, product_id, batch_number, expiration_date, 10, 10, 'available' FROM product_batches WHERE id = $1`,
        [batch.rows[0].id, a.companyId],
      );
      const source = await seedWarehouse(a, 'AORI');
      ownWarehouseId = (await seedWarehouse(a, 'ADES')).warehouseId;
      createdByB.transferTarget = {
        table: 'warehouses',
        id: (await seedWarehouse(b, 'BDES')).warehouseId,
      };
      const inventory = await pool.query(
        `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status)
         VALUES ($1, $2, $3, 10, 'available') RETURNING id`,
        [batch.rows[0].id, source.warehouseId, source.locationId],
      );
      sourceInventoryId = inventory.rows[0].id;
    });

    const stockIn = async (warehouseId: string) =>
      Number(
        (
          await pool.query(
            'SELECT COALESCE(SUM(quantity), 0) q FROM inventory WHERE warehouse_id = $1',
            [warehouseId],
          )
        ).rows[0].q,
      );

    it('A no puede mover su stock a una bodega de B (404, nada cambia)', async () => {
      const response = await api(app, a.token).post('/api/inventory/transfer', {
        from_inventory_id: sourceInventoryId,
        to_warehouse_id: createdByB.transferTarget.id,
        quantity: 3,
      });
      expect(response.status).toBe(404);
      expect(await stockIn(createdByB.transferTarget.id)).toBe(0);
      const source = await pool.query('SELECT quantity FROM inventory WHERE id = $1', [
        sourceInventoryId,
      ]);
      expect(Number(source.rows[0].quantity)).toBe(10);
    });

    it('rechaza cantidades no positivas (400)', async () => {
      for (const quantity of [-5, 0, 'abc']) {
        const response = await api(app, a.token).post('/api/inventory/transfer', {
          from_inventory_id: sourceInventoryId,
          to_warehouse_id: ownWarehouseId,
          quantity,
        });
        expect(response.status).toBe(400);
      }
    });

    it('la transferencia entre bodegas de A sigue funcionando', async () => {
      const response = await api(app, a.token).post('/api/inventory/transfer', {
        from_inventory_id: sourceInventoryId,
        to_warehouse_id: ownWarehouseId,
        quantity: 4,
      });
      expect(response.status).toBeLessThan(300);
      expect(await stockIn(ownWarehouseId)).toBe(4);
    });
  });
});
