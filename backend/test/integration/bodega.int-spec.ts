import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Bodega (D32, D36) sobre /api/bodega: compra nacional con lote, vencimiento y totales de la
 * factura; nota de ingreso; cuarentena (liberar, devolver, dar de baja); transferencia con guía
 * de remisión; despacho de una venta con guía; y aislamiento entre empresas.
 */

/** RUC de sociedad privada válido y al azar (no choca entre corridas). */
function randomRuc() {
  for (;;) {
    const body = `179${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    const sum = [4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((t, w, i) => t + Number(body[i]) * w, 0);
    const check = (11 - (sum % 11)) % 11;
    if (check < 10) return `${body}${check}001`;
  }
}

/** Cédula ecuatoriana válida para el transportista de la guía. */
function randomCedula() {
  // Tercer dígito menor a 6 (persona natural).
  const body = `170${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  const sum = [2, 1, 2, 1, 2, 1, 2, 1, 2].reduce((t, c, i) => {
    let d = Number(body[i]) * c;
    if (d >= 10) d -= 9;
    return t + d;
  }, 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

const invoiceNumber = () => `001-001-${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe('Bodega', () => {
  const MARK = `ZZB${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let main: string;
  let second: string;
  let supplierId: string;
  let taxed: string;
  let zero: string;
  let receiptId: string;

  const warehouse = async (company: TestCompany, label: string, operatingType = 'principal', code = `${label}${randomUUID().slice(0, 5)}`) =>
    (
      await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code, type, operating_type, is_active) VALUES ($1, $2, $3, $4, 'physical', $5, true)
         ON CONFLICT DO NOTHING RETURNING id`,
        [company.companyId, company.branchId, `${MARK} ${label}`, code, operatingType],
      )
    ).rows[0]?.id as string;

  const product = async (company: TestCompany, iva: number) =>
    (
      await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, $4) RETURNING id`, [
        company.companyId,
        `${MARK} Producto IVA ${iva}`,
        `${MARK}-${randomUUID().slice(0, 6)}`,
        iva,
      ])
    ).rows[0].id as string;

  const available = async (productId: string, warehouseId: string) =>
    Number(
      (
        await pool.query(
          `SELECT COALESCE(SUM(i.quantity), 0) q FROM inventory i JOIN product_batches b ON b.id = i.batch_id
           WHERE b.product_id = $1 AND i.warehouse_id = $2 AND i.stock_status = 'available'`,
          [productId, warehouseId],
        )
      ).rows[0].q,
    );

  const guide = () => ({
    reason: 'venta',
    carrier_name: `${MARK} Transportes`,
    carrier_id_type: 'CEDULA',
    carrier_id: randomCedula(),
    vehicle_plate: 'PBA-1234',
    origin_address: 'Av. Principal y Calle 1, Quito',
    destination_address: 'Calle Secundaria 22, Quito',
    start_date: future(0),
    end_date: future(1),
  });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    // Bodega de cuarentena de la empresa (la usa Recepción para los dañados).
    const q = await pool.query(`SELECT id FROM warehouses WHERE company_id = $1 AND code = 'WH-QUARANTINE'`, [a.companyId]);
    if (!q.rowCount) await warehouse(a, 'Cuarentena', 'cuarentena', 'WH-QUARANTINE');
    main = await warehouse(a, 'Principal');
    second = await warehouse(a, 'Local', 'secundaria');
    const s = await api(app, a.token).post('/api/supplier-admin/suppliers', { supplier_type: 'national', legal_name: `${MARK} Distribuidora`, tax_id: randomRuc() });
    expect(s.status).toBe(201);
    supplierId = s.body.id;
    taxed = await product(a, 15);
    zero = await product(a, 0);
    // El producto con IVA vence (lleva lote y fecha); el de IVA 0 no (D45).
    await pool.query('UPDATE products SET has_expiry = true WHERE id = $1', [taxed]);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  describe('compra nacional', () => {
    const body = (extra: object = {}) => ({
      supplier_id: supplierId,
      invoice_number: invoiceNumber(),
      invoice_date: future(0),
      warehouse_id: main,
      lines: [
        { product_id: taxed, quantity: 10, unit_cost: 2, damaged: 2, batch_number: `${MARK}-L1`, expiration_date: future(200) },
        { product_id: zero, quantity: 5, unit_cost: 4 },
      ],
      ...extra,
    });

    it('rechaza el total impreso que no cuadra, salvo que se acepte la diferencia', async () => {
      const asA = api(app, a.token);
      // 10 × 2 = 20 con IVA 15 % (3) + 5 × 4 = 20 al 0 % → total 43.
      const wrong = await asA.post('/api/bodega/receiving/national', body({ declared_total: '45,00' }));
      expect(wrong.status).toBe(409);
      expect(wrong.body.message).toContain('43.00');
      expect((await asA.post('/api/bodega/receiving/national', body({ lines: [{ product_id: taxed, quantity: 1, unit_cost: 1, expiration_date: '2020-01-01' }] }))).status).toBe(400);
    });

    it('solo pide vencimiento a los productos que vencen; a los demás no se les guarda fecha (D45)', async () => {
      const asA = api(app, a.token);
      const missing = await asA.post('/api/bodega/receiving/national', body({ lines: [{ product_id: taxed, quantity: 1, unit_cost: 1 }] }));
      expect(missing.status).toBe(400);
      expect(missing.body.message).toMatch(/vence: escribe la fecha/);
      const plain = await asA.post('/api/bodega/receiving/national', body({ lines: [{ product_id: zero, quantity: 1, unit_cost: 1, expiration_date: future(90) }] }));
      expect(plain.status).toBe(201);
      const note = await asA.get(`/api/bodega/receiving/${plain.body.id}/note`);
      expect(note.body.items[0].expiration_date).toBeNull();
    });

    it('registra lote, vencimiento y totales de la factura; lo dañado va a cuarentena', async () => {
      const response = await api(app, a.token).post('/api/bodega/receiving/national', body({ declared_total: '43' }));
      expect(response.status).toBe(201);
      expect(response.body.totals).toEqual({ subtotal_taxed: 20, subtotal_zero: 20, tax: 3, total: 43, declared: 43 });
      receiptId = response.body.id;

      expect(await available(taxed, main)).toBe(8);
      const batch = await pool.query(`SELECT batch_number, to_char(expiration_date, 'YYYY-MM-DD') exp FROM product_batches WHERE product_id = $1`, [taxed]);
      expect(batch.rows[0]).toEqual({ batch_number: `${MARK}-L1`, exp: future(200) });
    });

    it('la nota de ingreso trae la factura, los lotes y los totales', async () => {
      const note = await api(app, a.token).get(`/api/bodega/receiving/${receiptId}/note`);
      expect(note.status).toBe(200);
      expect(note.body).toMatchObject({ status: 'closed', supplier_invoice_tax: 3, supplier_invoice_total: 43, totals: { received: 15, damaged: 2, value: 40 } });
      const line = note.body.items.find((i: { batch_number: string }) => i.batch_number === `${MARK}-L1`);
      expect(line).toMatchObject({ received: 10, damaged: 2, expiration_date: future(200) });
      expect(note.body.items.find((i: { batch_number: string }) => i.batch_number !== `${MARK}-L1`).expiration_date).toBeNull();
    });
  });

  describe('cuarentena', () => {
    const held = async () =>
      (await api(app, a.token).get(`/api/bodega/quarantine?search=${encodeURIComponent(`${MARK}-L1`)}`)).body.items as Array<{ inventory_id: string; quantity: number; origin: { supplier_id: string } }>;

    it('muestra lo dañado con su proveedor de origen', async () => {
      const items = await held();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ quantity: 2, origin: { supplier_id: supplierId } });
    });

    it('libera, devuelve y da de baja con su documento; no deja pasar más de lo retenido', async () => {
      const asA = api(app, a.token);
      const [lot] = await held();
      const resolve = (extra: object) => asA.post('/api/bodega/quarantine/resolve', { inventory_id: lot.inventory_id, quantity: 1, reason: 'Revisado en bodega', ...extra });

      expect((await resolve({ action: 'release', quantity: 3, target_warehouse_id: main })).status).toBe(409);
      expect((await resolve({ action: 'write_off' })).status).toBe(400); // sin acta
      expect((await resolve({ action: 'return', document: 'NC-1' })).status).toBe(400); // sin proveedor

      expect((await resolve({ action: 'release', target_warehouse_id: main })).status).toBe(201);
      expect(await available(taxed, main)).toBe(9);
      expect((await resolve({ action: 'return', supplier_id: supplierId, document: 'NC-001-123' })).status).toBe(201);
      expect(await held()).toHaveLength(0);

      const history = (await asA.get('/api/bodega/quarantine')).body.history as Array<{ action: string; product: string }>;
      expect(history.filter((h) => h.product.startsWith(MARK)).map((h) => h.action)).toEqual(['return', 'release']);
      const kardex = await pool.query(
        `SELECT movement_type, quantity_change FROM stock_movements WHERE notes LIKE 'Devolución al proveedor%' AND batch_id IN (SELECT id FROM product_batches WHERE product_id = $1)`,
        [taxed],
      );
      expect(kardex.rows).toEqual([{ movement_type: 'return', quantity_change: -1 }]);
    });
  });

  describe('transferencia y despacho con guía de remisión', () => {
    it('transfiere entre bodegas con guía y se ve el detalle', async () => {
      const asA = api(app, a.token);
      const stock = await pool.query(
        `SELECT i.id FROM inventory i JOIN product_batches b ON b.id = i.batch_id WHERE b.product_id = $1 AND i.warehouse_id = $2 AND i.stock_status = 'available' AND i.quantity >= 2 ORDER BY i.quantity DESC LIMIT 1`,
        [zero, main],
      );
      const created = await asA.post('/api/bodega/transfers', { from_warehouse_id: main, to_warehouse_id: second, items: [{ inventory_id: stock.rows[0].id, quantity: 2 }] });
      expect(created.status).toBe(201);
      const id = created.body.id as string;
      const shipped = await asA.post(`/api/bodega/transfers/${id}/ship`, { guide: guide() });
      expect(shipped.status).toBe(201);
      expect(shipped.body.guide_number).toMatch(/^\d{3}-001-\d{9}$/);

      const detail = await asA.get(`/api/bodega/transfers/${id}`);
      expect(detail.status).toBe(200);
      const items = detail.body.items as Array<{ id: string; shipped_quantity: number }>;
      const received = await asA.post(`/api/bodega/transfers/${id}/receive`, { items: items.map((i) => ({ transfer_item_id: i.id, received_quantity: Number(i.shipped_quantity) })) });
      expect(received.status).toBe(201);
      expect(await available(zero, second)).toBe(2);
    });

    it('despacha una venta con entrega: reserva, prepara y sale con su guía', async () => {
      const asA = api(app, a.token);
      const customer = await asA.post('/api/customers', { name: `${MARK} Cliente`, customer_type: 'natural', identification_type: 'cedula' });
      expect(customer.status).toBe(201);
      const stock = await pool.query(
        `SELECT i.id, i.batch_id, i.storage_location_id FROM inventory i JOIN product_batches b ON b.id = i.batch_id
         WHERE b.product_id = $1 AND i.warehouse_id = $2 AND i.stock_status = 'available' AND i.quantity > 0 LIMIT 1`,
        [zero, main],
      );
      const sale = await pool.query(
        `INSERT INTO sales (company_id, branch_id, customer_id, sale_date, status, total_amount) VALUES ($1, $2, $3, CURRENT_DATE, 'completed', 30) RETURNING id`,
        [a.companyId, a.branchId, customer.body.id],
      );
      await pool.query(
        `INSERT INTO sales_items (sale_id, batch_id, inventory_id, storage_location_id, quantity, unit_price, input_quantity, unit_code_snapshot, conversion_factor_snapshot, list_unit_price_snapshot, price_currency_snapshot)
         VALUES ($1, $2, $3, $4, 1, 10, 1, 'unidad', 1, 10, 'USD')`,
        [sale.rows[0].id, stock.rows[0].batch_id, stock.rows[0].id, stock.rows[0].storage_location_id],
      );
      // La venta ya descontó el disponible; el pedido lo reserva y el despacho saca la reserva.
      const reserved = async () =>
        Number((await pool.query(`SELECT COALESCE(SUM(quantity), 0) q FROM inventory WHERE batch_id = $1 AND stock_status = 'reserved'`, [stock.rows[0].batch_id])).rows[0].q);
      const order = await asA.post('/api/bodega/dispatch/orders', { sale_id: sale.rows[0].id });
      expect(order.status).toBe(201);
      expect(await reserved()).toBe(1);
      expect((await asA.post(`/api/bodega/dispatch/orders/${order.body.id}/ship`, { guide: guide() })).status).toBe(409); // sin preparar
      expect((await asA.post(`/api/bodega/dispatch/orders/${order.body.id}/prepare`, {})).status).toBe(201);
      const shipped = await asA.post(`/api/bodega/dispatch/orders/${order.body.id}/ship`, { guide: guide() });
      expect(shipped.status).toBe(201);
      const printed = await asA.get(`/api/bodega/guides/${shipped.body.guide_id}`);
      expect(printed.body.items).toEqual([expect.objectContaining({ quantity: 1 })]);
      expect(await reserved()).toBe(0);
      const orders = (await asA.get('/api/bodega/dispatch/orders?status=dispatched')).body.items as Array<{ id: string; guides: Array<{ number: string }> }>;
      expect(orders.find((o) => o.id === order.body.id)?.guides[0].number).toBe(shipped.body.guide_number);
    });
  });

  describe('reposición del local y panel (D39)', () => {
    it('sugiere lo que falta en el local según su mínimo y crea la transferencia con los lotes que vencen primero', async () => {
      const asA = api(app, a.token);
      await pool.query('UPDATE products SET min_stock = 5 WHERE id = $1', [taxed]);
      const origin = await available(taxed, main);
      const suggestion = await asA.get(`/api/bodega/replenishment?from=${main}&to=${second}&days=7`);
      expect(suggestion.status).toBe(200);
      const line = (suggestion.body.items as Array<{ product_id: string; suggested: number; dest_available: number; target: number }>).find((i) => i.product_id === taxed);
      expect(line).toMatchObject({ dest_available: 0, target: 5, suggested: Math.min(5, origin) });
      expect((await asA.get(`/api/bodega/replenishment?from=${main}&to=${main}`)).status).toBe(400);

      expect((await asA.post('/api/bodega/replenishment', { from_warehouse_id: main, to_warehouse_id: second, lines: [{ product_id: taxed, quantity: origin + 1 }] })).status).toBe(409);
      const created = await asA.post('/api/bodega/replenishment', { from_warehouse_id: main, to_warehouse_id: second, lines: [{ product_id: taxed, quantity: line!.suggested }] });
      expect(created.status).toBe(201);
      const detail = await asA.get(`/api/bodega/transfers/${created.body.id}`);
      expect(detail.body.reason).toBe('Reposición del local');
      expect((detail.body.items as Array<{ requested_quantity: number }>).reduce((t, i) => t + Number(i.requested_quantity), 0)).toBe(line!.suggested);
    });

    it('el panel resume lo pendiente de bodega', async () => {
      const panel = await api(app, a.token).get('/api/bodega/panel');
      expect(panel.status).toBe(200);
      expect(panel.body.counts).toEqual(expect.objectContaining({ transfers_open: expect.any(Number), receipts_today: expect.any(Number) }));
      expect(panel.body.quarantine).toEqual(expect.objectContaining({ units: expect.any(Number), value: expect.any(Number) }));
      expect(Array.isArray(panel.body.restock)).toBe(true);
      expect((await api(app, b.token).get('/api/bodega/panel')).body.transfers.some((t: { id: string }) => t.id)).toBe(false);
    });
  });

  it('otra empresa no ve ni opera la recepción, la cuarentena ni las transferencias de A', async () => {
    const asB = api(app, b.token);
    expect((await asB.get(`/api/bodega/receiving/${receiptId}/note`)).status).toBe(404);
    const transfer = await pool.query(`SELECT id FROM inventory_transfers WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1`, [a.companyId]);
    expect((await asB.get(`/api/bodega/transfers/${transfer.rows[0].id}`)).status).toBe(404);
    const lot = await pool.query(
      `SELECT i.id FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id WHERE w.company_id = $1 AND i.quantity > 0 LIMIT 1`,
      [a.companyId],
    );
    expect((await asB.post('/api/bodega/quarantine/resolve', { action: 'write_off', inventory_id: lot.rows[0].id, quantity: 1, reason: 'Intruso intenta', document: 'X' })).status).toBe(404);
    const list = (await asB.get('/api/bodega/quarantine')).body.items as Array<{ product: string }>;
    expect(list.some((l) => l.product.startsWith(MARK))).toBe(false);
  });
});
