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
 * Aislamiento multiempresa, Lote 2: transferencias entre bodegas y almacenaje.
 * Ver docs/backend/ISOLATION_AUDIT.md §5.2.
 */
describe('Transferencias y almacenaje (Lote 2)', () => {
  const MARK = `ZZT${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;

  /** Bodega física con ubicación predeterminada, de tránsito y de cuarentena. */
  const seedWarehouse = async (company: TestCompany, label: string) => {
    const code = `${label}${randomUUID().slice(0, 6)}`;
    const warehouse = await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
      [company.companyId, company.branchId, `${MARK} ${label}`, code],
    );
    const warehouseId = warehouse.rows[0].id as string;
    const location = async (suffix: string, isDefault: boolean) =>
      (
        await pool.query(
          `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [company.companyId, warehouseId, suffix.endsWith('TRANSFER') ? suffix : `${code}-${suffix}`, `${MARK} ${suffix}`, isDefault],
        )
      ).rows[0].id as string;
    return {
      warehouseId,
      defaultLocationId: await location('DEF', true),
      transitLocationId: await location('TR-TRANSFER', false),
      quarantineLocationId: await location('QA-TRANSFER', false),
    };
  };

  /** Producto, lote e inventario disponible en la ubicación predeterminada. */
  const seedStock = async (
    company: TestCompany,
    warehouse: { warehouseId: string; defaultLocationId: string },
    quantity: number,
  ) => {
    const product = await pool.query(
      `INSERT INTO products (company_id, name, sku, sale_price) VALUES ($1, $2, $3, 10) RETURNING id`,
      [company.companyId, `${MARK} Producto`, `${MARK}-${randomUUID().slice(0, 6)}`],
    );
    const batch = await pool.query(
      `INSERT INTO product_batches (product_id, batch_number, expiration_date) VALUES ($1, $2, '2030-01-01') RETURNING id`,
      [product.rows[0].id, `L-${randomUUID().slice(0, 8)}`],
    );
    const inventory = await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status)
       VALUES ($1, $2, $3, $4, 'available') RETURNING id`,
      [batch.rows[0].id, warehouse.warehouseId, warehouse.defaultLocationId, quantity],
    );
    return { productId: product.rows[0].id as string, inventoryId: inventory.rows[0].id as string };
  };

  const quantityAt = async (locationId: string, status: string) =>
    Number(
      (
        await pool.query(
          'SELECT COALESCE(SUM(quantity), 0) q FROM inventory WHERE storage_location_id = $1 AND stock_status = $2',
          [locationId, status],
        )
      ).rows[0].q,
    );

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('el ciclo completo de una transferencia de A funciona (solicitar → aprobar → despachar → recibir)', async () => {
    const asA = api(app, a.token);
    const origin = await seedWarehouse(a, 'AORI');
    const destination = await seedWarehouse(a, 'ADES');
    const stock = await seedStock(a, origin, 10);

    const requested = await asA.post('/api/transfers', {
      from_warehouse_id: origin.warehouseId,
      to_warehouse_id: destination.warehouseId,
      to_location_id: destination.defaultLocationId,
      reason: `${MARK} reposición`,
      items: [{ inventory_id: stock.inventoryId, quantity: 4 }],
    });
    expect(requested.status).toBe(201);
    const id = requested.body.id as string;

    expect((await asA.post(`/api/transfers/${id}/approve`, {})).status).toBe(201);
    expect(await quantityAt(origin.defaultLocationId, 'available')).toBe(6);
    expect(await quantityAt(origin.defaultLocationId, 'reserved')).toBe(4);

    const detail = await asA.get(`/api/transfers/${id}`);
    const itemId = detail.body.items[0].id as string;
    const shipped = await asA.post(`/api/transfers/${id}/ship`, {
      items: [{ transfer_item_id: itemId, quantity: 4 }],
    });
    expect(shipped.status).toBe(201);
    expect(shipped.body.status).toBe('in_transit');
    expect(await quantityAt(origin.transitLocationId, 'reserved')).toBe(4);
    // La nota del movimiento nombra la bodega destino (antes decía "Despacho a undefined").
    const note = await pool.query(
      `SELECT notes FROM storage_movements WHERE company_id = $1 AND to_location_id = $2 AND movement_type = 'transfer'`,
      [a.companyId, origin.transitLocationId],
    );
    expect(note.rows[0].notes).toContain(`${MARK} ADES`);

    const received = await asA.post(`/api/transfers/${id}/receive`, {
      items: [{ transfer_item_id: itemId, received_quantity: 4 }],
    });
    expect(received.status).toBe(201);
    expect(received.body.status).toBe('received');
    expect(await quantityAt(destination.defaultLocationId, 'available')).toBe(4);
    expect(await quantityAt(origin.transitLocationId, 'reserved')).toBe(0);
  });

  it('A no puede ver ni operar una transferencia de B', async () => {
    const origin = await seedWarehouse(b, 'BORI');
    const destination = await seedWarehouse(b, 'BDES');
    const stock = await seedStock(b, origin, 5);
    const transfer = await pool.query(
      `INSERT INTO inventory_transfers (company_id, transfer_number, from_warehouse_id, to_warehouse_id, to_location_id, status, reason)
       VALUES ($1, $2, $3, $4, $5, 'requested', $6) RETURNING id`,
      [b.companyId, MARK, origin.warehouseId, destination.warehouseId, destination.defaultLocationId, `${MARK} B`],
    );
    const id = transfer.rows[0].id as string;
    const item = await pool.query(
      `INSERT INTO inventory_transfer_items (transfer_id, product_id, batch_id, source_inventory_id, source_location_id, requested_quantity)
       SELECT $1, $2, i.batch_id, i.id, i.storage_location_id, 2 FROM inventory i WHERE i.id = $3 RETURNING id`,
      [id, stock.productId, stock.inventoryId],
    );
    const itemId = item.rows[0].id as string;

    const asA = api(app, a.token);
    const attempts = {
      get: await asA.get(`/api/transfers/${id}`),
      approve: await asA.post(`/api/transfers/${id}/approve`, {}),
      ship: await asA.post(`/api/transfers/${id}/ship`, { items: [{ transfer_item_id: itemId, quantity: 1 }] }),
      receive: await asA.post(`/api/transfers/${id}/receive`, { items: [{ transfer_item_id: itemId, received_quantity: 1 }] }),
      cancel: await asA.post(`/api/transfers/${id}/cancel`, {}),
    };
    const allowed = Object.entries(attempts)
      .filter(([, response]) => response.status < 400 || (response.text ?? '').includes(MARK))
      .map(([action, response]) => `${action} (${response.status})`);
    expect(allowed).toEqual([]);

    const after = await pool.query('SELECT status FROM inventory_transfers WHERE id = $1', [id]);
    expect(after.rows[0].status).toBe('requested');
    expect(await quantityAt(origin.defaultLocationId, 'available')).toBe(5);
  });

  describe('Reglas de almacenaje (POST /api/storage/rules)', () => {
    let productB: string;
    let locationB: string;

    beforeAll(async () => {
      const warehouse = await seedWarehouse(b, 'BREG');
      productB = (await seedStock(b, warehouse, 1)).productId;
      locationB = warehouse.defaultLocationId;
    });

    const rulesOfA = async () =>
      Number(
        (
          await pool.query('SELECT COUNT(*) c FROM storage_rules WHERE company_id = $1 AND name LIKE $2', [
            a.companyId,
            `${MARK}%`,
          ])
        ).rows[0].c,
      );

    it('A no puede crear una regla con un producto de B (404)', async () => {
      const response = await api(app, a.token).post('/api/storage/rules', {
        name: `${MARK} regla producto ajeno`,
        product_id: productB,
      });
      expect(response.status).toBe(404);
      expect(await rulesOfA()).toBe(0);
    });

    it('A no puede crear una regla con una ubicación preferida de B (404)', async () => {
      const response = await api(app, a.token).post('/api/storage/rules', {
        name: `${MARK} regla ubicación ajena`,
        category: 'general',
        preferred_location_id: locationB,
      });
      expect(response.status).toBe(404);
      expect(await rulesOfA()).toBe(0);
    });

    it('las reglas con datos propios siguen funcionando', async () => {
      const own = await seedWarehouse(a, 'AREG');
      const product = await seedStock(a, own, 1);
      const response = await api(app, a.token).post('/api/storage/rules', {
        name: `${MARK} regla propia`,
        product_id: product.productId,
        preferred_location_id: own.defaultLocationId,
      });
      expect(response.status).toBe(201);
      expect(await rulesOfA()).toBe(1);
    });
  });
});
