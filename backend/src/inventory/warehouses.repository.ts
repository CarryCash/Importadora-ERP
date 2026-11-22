import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class WarehousesRepository {
  constructor(private readonly db: DatabaseService) {}

  async findAll(companyId: string,branchId?:string|null,restrictedWarehouseId?:string|null) {
    const res = await this.db.query('SELECT * FROM warehouses WHERE is_active = true AND company_id=$1 AND ($2::uuid IS NULL OR branch_id=$2) AND ($3::uuid IS NULL OR id=$3) ORDER BY name ASC',[companyId,branchId||null,restrictedWarehouseId||null]);
    return res.rows;
  }

  async findById(companyId: string, id: string) {
    const res = await this.db.query('SELECT * FROM warehouses WHERE id = $1 AND company_id = $2', [id, companyId]);
    return res.rows[0];
  }

  async create(companyId: string, data: { name: string, code: string, type: string }) {
    const res = await this.db.query(
      'INSERT INTO warehouses (company_id, name, code, type) VALUES ($1, $2, $3, $4) RETURNING *',
      [companyId, data.name, data.code, data.type]
    );
    return res.rows[0];
  }
}
