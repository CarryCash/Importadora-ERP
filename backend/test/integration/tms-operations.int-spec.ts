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
 * Aislamiento multiempresa, Lote 4: transporte (TMS) y operaciones logísticas
 * (devoluciones y conteos). Ver docs/backend/ISOLATION_AUDIT.md §5.4.
 */
describe('Transporte y operaciones (Lote 4)', () => {
  const MARK = `ZZM${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;

  const deniedActions = (attempts: Record<string, { status: number; text?: string }>) =>
    Object.entries(attempts)
      .filter(([, response]) => response.status < 400 || (response.text ?? '').includes(MARK))
      .map(([action, response]) => `${action} (${response.status})`);

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  describe('Recursos de transporte', () => {
    let carrierA: string;
    let carrierB: string;
    const resourcesA: Record<string, string> = {};

    beforeAll(async () => {
      const asA = api(app, a.token);
      const created = async (path: string, body: object) => {
        const response = await asA.post(path, body);
        expect(response.status).toBe(201);
        return response.body.id as string;
      };
      carrierA = await created('/api/tms/carriers', { name: `${MARK} Transporte A` });
      resourcesA.vehicles = await created('/api/tms/vehicles', {
        plate: `A${randomUUID().slice(0, 6)}`,
        vehicle_type: 'camion',
      });
      resourcesA.drivers = await created('/api/tms/drivers', {
        full_name: `${MARK} Conductor A`,
        license_number: `L-${randomUUID().slice(0, 6)}`,
        license_expiry: '2030-01-01',
      });
      resourcesA.tariffs = await created('/api/tms/tariffs', { name: `${MARK} Tarifa A` });
      const carrier = await api(app, b.token).post('/api/tms/carriers', { name: `${MARK} Transporte B` });
      expect(carrier.status).toBe(201);
      carrierB = carrier.body.id;
    });

    it('A no puede asignar un transportista de B al editar vehículo, conductor o tarifa (404)', async () => {
      const asA = api(app, a.token);
      const accepted: string[] = [];
      for (const [kind, id] of Object.entries(resourcesA)) {
        const response = await asA.patch(`/api/tms/${kind}/${id}`, { carrier_id: carrierB });
        if (response.status !== 404) accepted.push(`${kind} (${response.status})`);
      }
      expect(accepted).toEqual([]);
      const rows = await pool.query(
        `SELECT carrier_id FROM tms_vehicles WHERE id = $1
         UNION ALL SELECT carrier_id FROM tms_drivers WHERE id = $2
         UNION ALL SELECT carrier_id FROM tms_tariffs WHERE id = $3`,
        [resourcesA.vehicles, resourcesA.drivers, resourcesA.tariffs],
      );
      expect(rows.rows.map((row) => row.carrier_id)).toEqual([null, null, null]);
    });

    it('con un transportista propio la edición sigue funcionando', async () => {
      const response = await api(app, a.token).patch(`/api/tms/vehicles/${resourcesA.vehicles}`, {
        carrier_id: carrierA,
      });
      expect(response.status).toBe(200);
      expect(response.body.carrier_id).toBe(carrierA);
    });

    it('B no puede editar recursos de transporte de A', async () => {
      const asB = api(app, b.token);
      const attempts: Record<string, { status: number; text?: string }> = {
        carrier: await asB.patch(`/api/tms/carriers/${carrierA}`, { name: 'Intruso' }),
      };
      for (const [kind, id] of Object.entries(resourcesA))
        attempts[kind] = await asB.patch(`/api/tms/${kind}/${id}`, { notes: 'Intruso', name: 'Intruso', full_name: 'Intruso' });
      expect(deniedActions(attempts)).toEqual([]);
    });
  });

  it('B no puede ver ni operar una devolución de A', async () => {
    const sale = await pool.query(
      `INSERT INTO sales (company_id, branch_id, sale_date, status, total_amount) VALUES ($1, $2, CURRENT_DATE, 'completed', 10) RETURNING id`,
      [a.companyId, a.branchId],
    );
    const created = await pool.query(
      `INSERT INTO returns (company_id, return_number, direction, sale_id, reason, status) VALUES ($1, $2, 'customer', $3, $4, 'pending') RETURNING id`,
      [a.companyId, MARK, sale.rows[0].id, `${MARK} motivo`],
    );
    const id = created.rows[0].id as string;
    const asB = api(app, b.token);
    const attempts = {
      authorize: await asB.patch(`/api/logistics/returns/${id}/authorize`, { notes: 'Intruso' }),
      reject: await asB.patch(`/api/logistics/returns/${id}/reject`, { notes: 'Intruso' }),
      receive: await asB.patch(`/api/logistics/returns/${id}/receive`, { warehouse_id: randomUUID() }),
      inspect: await asB.patch(`/api/logistics/returns/${id}/inspect`, { items: [] }),
      resolve: await asB.patch(`/api/logistics/returns/${id}/resolve`, { resolution: 'scrap' }),
      ship: await asB.post(`/api/logistics/returns/${id}/ship-to-supplier`, {}),
    };
    expect(deniedActions(attempts)).toEqual([]);
    const after = await pool.query('SELECT status FROM returns WHERE id = $1', [id]);
    expect(after.rows[0].status).toBe('pending');
  });

  it('B no puede ver ni operar un conteo de inventario de A', async () => {
    const warehouse = await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
      [a.companyId, a.branchId, `${MARK} Bodega conteo`, `C${randomUUID().slice(0, 6)}`],
    );
    const count = await api(app, a.token).post('/api/logistics/inventory/counts', {
      warehouse_id: warehouse.rows[0].id,
      count_type: 'full',
      notes: `${MARK} conteo`,
    });
    expect(count.status).toBe(201);
    const id = count.body.id as string;
    const asB = api(app, b.token);
    const attempts = {
      get: await asB.get(`/api/logistics/inventory/counts/${id}`),
      lines: await asB.patch(`/api/logistics/inventory/counts/${id}/lines`, {
        lines: [{ id: randomUUID(), counted_quantity: 1 }],
      }),
      submit: await asB.post(`/api/logistics/inventory/counts/${id}/submit`, {}),
      reconcile: await asB.post(`/api/logistics/inventory/counts/${id}/reconcile`, {}),
    };
    expect(deniedActions(attempts)).toEqual([]);
    const after = await pool.query('SELECT status FROM logistics_inventory_counts WHERE id = $1', [id]);
    expect(after.rows[0].status).toBe('counting');
  });
});
