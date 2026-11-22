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
 * Aislamiento multiempresa, Lote 3: recepción y despacho.
 * Ver docs/backend/ISOLATION_AUDIT.md §5.3.
 */
describe('Recepción y despacho (Lote 3)', () => {
  const MARK = `ZZR${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;

  /** Bodega física con ubicación predeterminada y zona de despacho. */
  const seedWarehouse = async (company: TestCompany, label: string) => {
    const code = `${label}${randomUUID().slice(0, 6)}`;
    const warehouse = await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
      [company.companyId, company.branchId, `${MARK} ${label}`, code],
    );
    const warehouseId = warehouse.rows[0].id as string;
    const location = async (suffix: string, type: string, isDefault: boolean) =>
      (
        await pool.query(
          `INSERT INTO storage_locations (company_id, warehouse_id, code, name, location_type, is_default)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [company.companyId, warehouseId, `${code}-${suffix}`, `${MARK} ${suffix}`, type, isDefault],
        )
      ).rows[0].id as string;
    return {
      warehouseId,
      defaultLocationId: await location('DEF', 'storage', true),
      dispatchLocationId: await location('DSP', 'dispatch', false),
    };
  };

  const seedProduct = async (company: TestCompany) =>
    (
      await pool.query(
        `INSERT INTO products (company_id, name, sku, sale_price) VALUES ($1, $2, $3, 10) RETURNING id`,
        [company.companyId, `${MARK} Producto`, `${MARK}-${randomUUID().slice(0, 6)}`],
      )
    ).rows[0].id as string;

  /** Recepción manual creada y cerrada por la API (el camino real de entrada de mercancía). */
  const receiveManually = async (
    company: TestCompany,
    warehouseId: string,
    productId: string,
    quantity: number,
  ) => {
    const asCompany = api(app, company.token);
    const created = await asCompany.post('/api/receiving', {
      source_type: 'manual',
      target_warehouse_id: warehouseId,
      items: [{ product_id: productId, expected_quantity: quantity }],
    });
    expect(created.status).toBe(201);
    const receiptId = created.body.id as string;
    const itemId = created.body.items[0].id as string;
    const inspected = await asCompany.patch(`/api/receiving/${receiptId}/items/${itemId}`, {
      received_quantity: quantity,
      quality_status: 'approved',
      batch_number: `${MARK}-${randomUUID().slice(0, 6)}`,
    });
    expect(inspected.status).toBe(200);
    return { receiptId, itemId };
  };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  describe('Recepción', () => {
    it('al cerrar una recepción, cada lote nuevo queda en inventory_lots y el stock se puede transferir', async () => {
      const asA = api(app, a.token);
      const warehouse = await seedWarehouse(a, 'AREC');
      const destination = await seedWarehouse(a, 'ADES');
      const productId = await seedProduct(a);
      const { receiptId } = await receiveManually(a, warehouse.warehouseId, productId, 6);

      const closed = await asA.post(`/api/receiving/${receiptId}/close`, {});
      expect(closed.status).toBe(201);
      expect(closed.body.status).toBe('closed');

      const batchId = closed.body.items[0].batch_id as string;
      const lot = await pool.query(
        'SELECT company_id, product_id, initial_quantity, current_quantity, status FROM inventory_lots WHERE id = $1',
        [batchId],
      );
      expect(lot.rows[0]).toMatchObject({ company_id: a.companyId, product_id: productId, status: 'available' });
      expect(Number(lot.rows[0].current_quantity)).toBe(6);

      // Capa FIFO y saldo en la bodega, ubicación y lote reales del inventario recibido.
      const layer = await pool.query(
        `SELECT warehouse_id, location_id, lot_id, initial_quantity FROM inventory_cost_layers
         WHERE company_id = $1 AND origin_doc_type = 'goods_receipt' AND origin_doc_id = $2`,
        [a.companyId, receiptId],
      );
      expect(layer.rows).toHaveLength(1);
      expect(layer.rows[0]).toMatchObject({
        warehouse_id: warehouse.warehouseId,
        location_id: warehouse.defaultLocationId,
        lot_id: batchId,
      });
      expect(Number(layer.rows[0].initial_quantity)).toBe(6);
      const balance = await pool.query(
        `SELECT physical_stock, available_stock FROM inventory_balances
         WHERE company_id = $1 AND warehouse_id = $2 AND location_id = $3 AND lot_id = $4`,
        [a.companyId, warehouse.warehouseId, warehouse.defaultLocationId, batchId],
      );
      expect(Number(balance.rows[0].physical_stock)).toBe(6);
      expect(Number(balance.rows[0].available_stock)).toBe(6);

      // Antes: 500 por la clave foránea inventory_balances.lot_id (hallazgo del Lote 1).
      const inventory = await pool.query(
        `SELECT id FROM inventory WHERE batch_id = $1 AND warehouse_id = $2 AND stock_status = 'available'`,
        [batchId, warehouse.warehouseId],
      );
      const transfer = await asA.post('/api/inventory/transfer', {
        from_inventory_id: inventory.rows[0].id,
        to_warehouse_id: destination.warehouseId,
        quantity: 2,
      });
      expect(transfer.status).toBeLessThan(300);
    });

    it('A no puede ver, modificar ni cerrar una recepción de B', async () => {
      const warehouse = await seedWarehouse(b, 'BREC');
      const productId = await seedProduct(b);
      const { receiptId, itemId } = await receiveManually(b, warehouse.warehouseId, productId, 3);

      const asA = api(app, a.token);
      const attempts = {
        get: await asA.get(`/api/receiving/${receiptId}`),
        details: await asA.patch(`/api/receiving/${receiptId}/details`, { notes: 'Intruso' }),
        item: await asA.patch(`/api/receiving/${receiptId}/items/${itemId}`, {
          received_quantity: 1,
          quality_status: 'approved',
        }),
        evidence: await asA.post(`/api/receiving/${receiptId}/evidence`, {
          file_name: 'x.png',
          mime_type: 'image/png',
          data_url: 'data:image/png;base64,AA==',
        }),
        close: await asA.post(`/api/receiving/${receiptId}/close`, {}),
      };
      const allowed = Object.entries(attempts)
        .filter(([, response]) => response.status < 400 || (response.text ?? '').includes(MARK))
        .map(([action, response]) => `${action} (${response.status})`);
      expect(allowed).toEqual([]);

      const after = await pool.query(
        `SELECT r.status, r.notes, i.received_quantity FROM goods_receipts r JOIN goods_receipt_items i ON i.receipt_id = r.id WHERE r.id = $1`,
        [receiptId],
      );
      expect(after.rows[0]).toMatchObject({ status: 'in_progress', notes: null, received_quantity: 3 });
    });
  });

  describe('Despacho', () => {
    let orderA: string;
    let fulfillmentItemA: string;

    beforeAll(async () => {
      const warehouse = await seedWarehouse(a, 'ADSP');
      const productId = await seedProduct(a);
      const batch = await pool.query(
        `INSERT INTO product_batches (product_id, batch_number, expiration_date) VALUES ($1, $2, '2030-01-01') RETURNING id`,
        [productId, `L-${randomUUID().slice(0, 8)}`],
      );
      const inventory = await pool.query(
        `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status)
         VALUES ($1, $2, $3, 10, 'available') RETURNING id`,
        [batch.rows[0].id, warehouse.warehouseId, warehouse.defaultLocationId],
      );
      const customer = await api(app, a.token).post('/api/customers', {
        name: `${MARK} Cliente`,
        customer_type: 'natural',
        identification_type: 'cedula',
      });
      expect(customer.status).toBe(201);
      const sale = await pool.query(
        `INSERT INTO sales (company_id, branch_id, customer_id, sale_date, status, total_amount)
         VALUES ($1, $2, $3, CURRENT_DATE, 'completed', 30) RETURNING id`,
        [a.companyId, a.branchId, customer.body.id],
      );
      await pool.query(
        `INSERT INTO sales_items (sale_id, batch_id, inventory_id, storage_location_id, quantity, unit_price, input_quantity,
           unit_code_snapshot, conversion_factor_snapshot, list_unit_price_snapshot, price_currency_snapshot)
         VALUES ($1, $2, $3, $4, 3, 10, 3, 'unidad', 1, 10, 'USD')`,
        [sale.rows[0].id, batch.rows[0].id, inventory.rows[0].id, warehouse.defaultLocationId],
      );
      const order = await api(app, a.token).post('/api/dispatch/orders', { sale_id: sale.rows[0].id });
      expect(order.status).toBe(201);
      orderA = order.body.id;
      const detail = await api(app, a.token).get(`/api/dispatch/orders/${orderA}`);
      fulfillmentItemA = detail.body.items[0].id;
    });

    it('A no puede asignar una ola a un usuario de B (404)', async () => {
      const userB = await pool.query('SELECT id FROM users WHERE username = $1', [b.username]);
      const response = await api(app, a.token).post('/api/dispatch/waves', {
        order_ids: [orderA],
        assigned_to: userB.rows[0].id,
      });
      expect(response.status).toBe(404);
      const waves = await pool.query(
        'SELECT COUNT(*) c FROM fulfillment_wave_orders WHERE fulfillment_order_id = $1',
        [orderA],
      );
      expect(Number(waves.rows[0].c)).toBe(0);
    });

    it('el ciclo completo funciona: ola → picking → empaque → controles → salida', async () => {
      const asA = api(app, a.token);
      const wave = await asA.post('/api/dispatch/waves', { order_ids: [orderA] });
      expect(wave.status).toBe(201);
      const waveDetail = await asA.get(`/api/dispatch/waves/${wave.body.id}`);
      const picked = await asA.post(`/api/dispatch/waves/${wave.body.id}/pick`, {
        wave_item_id: waveDetail.body.items[0].wave_item_id,
        quantity: 3,
      });
      expect(picked.status).toBe(201);
      const packed = await asA.post(`/api/dispatch/orders/${orderA}/packages`, {
        package_type: 'box',
        items: [{ fulfillment_item_id: fulfillmentItemA, quantity: 3 }],
      });
      expect(packed.status).toBe(201);
      const checklist = (await asA.get(`/api/dispatch/orders/${orderA}`)).body.checklist as Array<{ check_key: string }>;
      for (const { check_key } of checklist) {
        expect((await asA.patch(`/api/dispatch/orders/${orderA}/checklist/${check_key}`, { is_complete: true })).status).toBe(200);
      }

      // Antes: 500 ("inconsistent types deduced for parameter $1") al confirmar la salida.
      const dispatched = await asA.post(`/api/dispatch/orders/${orderA}/dispatch`, {
        carrier_name: 'Transporte propio',
        items: [{ fulfillment_item_id: fulfillmentItemA, quantity: 3 }],
      });
      expect(dispatched.status).toBe(201);
      expect(dispatched.body.status).toBe('dispatched');
      const order = await pool.query('SELECT status, completed_at FROM fulfillment_orders WHERE id = $1', [orderA]);
      expect(order.rows[0].status).toBe('dispatched');
      expect(order.rows[0].completed_at).not.toBeNull();
    });

    it('B no puede operar un pedido de preparación de A', async () => {
      const asB = api(app, b.token);
      const attempts = {
        get: await asB.get(`/api/dispatch/orders/${orderA}`),
        package: await asB.post(`/api/dispatch/orders/${orderA}/packages`, {
          package_type: 'box',
          items: [{ fulfillment_item_id: fulfillmentItemA, quantity: 1 }],
        }),
        checklist: await asB.patch(`/api/dispatch/orders/${orderA}/checklist/items_verified`, { is_complete: false }),
        evidence: await asB.post(`/api/dispatch/orders/${orderA}/evidence`, { evidence_type: 'photo', file_name: 'x.png' }),
        dispatch: await asB.post(`/api/dispatch/orders/${orderA}/dispatch`, {
          items: [{ fulfillment_item_id: fulfillmentItemA, quantity: 1 }],
        }),
      };
      const allowed = Object.entries(attempts)
        .filter(([, response]) => response.status < 400 || (response.text ?? '').includes(MARK))
        .map(([action, response]) => `${action} (${response.status})`);
      expect(allowed).toEqual([]);
      const checklist = await pool.query(
        `SELECT is_complete FROM fulfillment_checklist WHERE fulfillment_order_id = $1 AND check_key = 'items_verified'`,
        [orderA],
      );
      expect(checklist.rows[0].is_complete).toBe(true);
    });
  });
});
