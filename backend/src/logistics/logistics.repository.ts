import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class LogisticsRepository {
  constructor(private readonly db: DatabaseService) {}

  async getConfiguration(companyId: string) {
    const result = await this.db.query(
      `SELECT configuration FROM logistics_configurations WHERE company_id = $1`,
      [companyId],
    );
    return result.rows[0]?.configuration || {};
  }

  async saveConfiguration(companyId: string, userId: string, configuration: Record<string, unknown>) {
    const result = await this.db.query(
      `INSERT INTO logistics_configurations (company_id, configuration, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, CURRENT_TIMESTAMP)
       ON CONFLICT (company_id) DO UPDATE SET
         configuration = EXCLUDED.configuration,
         updated_by = EXCLUDED.updated_by,
         updated_at = CURRENT_TIMESTAMP
       RETURNING configuration, updated_at`,
      [companyId, JSON.stringify(configuration), userId],
    );
    return result.rows[0];
  }

  async getUpcomingDeliveries(companyId: string) {
    const res = await this.db.query(`
      SELECT d.*, s.sale_number 
      FROM deliveries d
      JOIN sales s ON d.sale_id = s.id
      WHERE d.company_id = $1 AND d.status != 'Entregado' AND d.status != 'Cancelado'
      ORDER BY d.scheduled_time ASC
    `, [companyId]);
    return res.rows;
  }

  async getStats(companyId: string) {
    // En Tránsito (En Ruta)
    const inTransitRes = await this.db.query(`SELECT COUNT(*) FROM deliveries WHERE company_id = $1 AND status = 'En Ruta'`, [companyId]);
    
    // Entregados Hoy
    const deliveredTodayRes = await this.db.query(`
      SELECT COUNT(*) FROM deliveries 
      WHERE company_id = $1 AND status = 'Entregado' AND DATE(updated_at) = CURRENT_DATE
    `, [companyId]);

    // Flota Activa % (asumiendo max 5 vehículos para este ejemplo, calculado dinámicamente)
    // Número de entregas 'En Ruta' o 'Preparando' / capacidad flota (ej. 10)
    const activeDeliveriesRes = await this.db.query(`SELECT COUNT(*) FROM deliveries WHERE company_id = $1 AND status IN ('En Ruta', 'Preparando')`, [companyId]);
    const activeDeliveries = parseInt(activeDeliveriesRes.rows[0].count);
    const fleetCapacity = 5; // Valor fijo de ejemplo
    const activeFleetPercent = Math.min(Math.round((activeDeliveries / fleetCapacity) * 100), 100);

    // Capacidad de bodega
    const inventoryRes = await this.db.query(`SELECT COALESCE(SUM(i.quantity), 0) as total FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id WHERE w.company_id = $1`, [companyId]);
    const warehouseCapacity = 5000; // Valor de ejemplo
    const currentInventory = parseInt(inventoryRes.rows[0].total) || 0;
    const warehousePercent = Math.min(Math.round((currentInventory / warehouseCapacity) * 100), 100);

    // Tiempo promedio (ejemplo: 2.4 días fijo por ahora)
    const avgDeliveryTime = 2.4; 

    return {
      inTransit: parseInt(inTransitRes.rows[0].count),
      deliveredToday: parseInt(deliveredTodayRes.rows[0].count),
      activeFleetPercent,
      warehousePercent,
      avgDeliveryTime
    };
  }

  async updateDeliveryStatus(companyId: string, id: string, status: string) {
    const res = await this.db.query(`
      UPDATE deliveries 
      SET status = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND company_id = $3
      RETURNING *
    `, [status, id, companyId]);
    return res.rows[0];
  }

  async assignDriver(
    companyId: string,
    id: string,
    driverName: string,
    vehiclePlate: string,
    scheduledTime: string,
  ) {
    const res = await this.db.query(`
      UPDATE deliveries
      SET driver_name = $1, vehicle_plate = $2, scheduled_time = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = $4 AND company_id = $5
      RETURNING *
    `, [driverName, vehiclePlate, scheduledTime, id, companyId]);
    return res.rows[0];
  }
}
