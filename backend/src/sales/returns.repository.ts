import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class ReturnsRepository {
  constructor(private readonly db: DatabaseService) {}

  // createReturn() se eliminó el 2026-11-22: no tenía ruta que lo usara y no
  // validaba la empresa (insertaba en returns sin company_id → empresa por defecto).
  // Las devoluciones se registran en POST /api/logistics/returns
  // (logistics/operations.repository.ts), que sí está acotado por empresa.

  async findAll(companyId:string) {
    const res = await this.db.query(`
      SELECT r.*, s.sale_number, c.name as customer_name
      FROM returns r
      JOIN sales s ON r.sale_id = s.id
      LEFT JOIN customers c ON r.customer_id = c.id
      WHERE r.company_id=$1
      ORDER BY r.created_at DESC
    `,[companyId]);
    return res.rows;
  }
}
