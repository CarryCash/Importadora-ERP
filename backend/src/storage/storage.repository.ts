import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { decrementInventory } from '../common/logistics-idempotency';

@Injectable()
export class StorageRepository {
  constructor(private readonly db: DatabaseService) {}








  private async setDefault(companyId: string, warehouseId: string, locationId: string) {
    await this.db.query('UPDATE storage_locations SET is_default=(id=$3),updated_at=CURRENT_TIMESTAMP WHERE company_id=$1 AND warehouse_id=$2',[companyId,warehouseId,locationId]);
  }

  async move(companyId: string, userId: string, data: any) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const source = await client.query(`SELECT i.*,b.product_id,p.category,p.weight_kg,p.volume_m3,p.units_per_pallet,p.is_hazardous,p.hazard_class,l.warehouse_id,l.location_type AS source_type
        FROM inventory i JOIN product_batches b ON b.id=i.batch_id JOIN products p ON p.id=b.product_id JOIN storage_locations l ON l.id=i.storage_location_id
        JOIN warehouses w ON w.id=l.warehouse_id WHERE i.id=$1 AND w.company_id=$2 FOR UPDATE OF i`,[data.inventory_id,companyId]);
      if (!source.rowCount) throw new NotFoundException('No existe la línea de inventario.');
      const item=source.rows[0];
      if (Number(item.quantity)<data.quantity) throw new BadRequestException('La cantidad supera las existencias disponibles en la ubicación.');
      const targetRes=await client.query('SELECT * FROM storage_locations WHERE id=$1 AND company_id=$2 FOR UPDATE',[data.target_location_id,companyId]);
      if (!targetRes.rowCount) throw new NotFoundException('La ubicación destino no existe.');
      const target=targetRes.rows[0];
      if (target.warehouse_id!==item.warehouse_id) throw new BadRequestException('Los movimientos de almacenamiento deben permanecer en la misma bodega.');
      if (target.status!=='active') throw new BadRequestException('No se puede ubicar mercancía en una ubicación bloqueada.');
      const status=data.target_status;
      const current=await client.query(`SELECT COALESCE(SUM(i.quantity),0) quantity,COALESCE(SUM(i.quantity*p.weight_kg),0) weight,
        COALESCE(SUM(i.quantity*p.volume_m3),0) volume,COALESCE(SUM(i.quantity/p.units_per_pallet),0) pallets,COALESCE(ARRAY_AGG(DISTINCT b.product_id) FILTER(WHERE i.quantity>0),'{}') product_ids
        FROM inventory i JOIN product_batches b ON b.id=i.batch_id JOIN products p ON p.id=b.product_id WHERE i.storage_location_id=$1`,[target.id]);
      const occupied=current.rows[0];
      const additionalQuantity=target.id===item.storage_location_id?0:data.quantity;
      if (target.capacity_units>0 && Number(occupied.quantity)+additionalQuantity>Number(target.capacity_units)) throw new BadRequestException('La ubicación no tiene capacidad suficiente en unidades.');
      if (target.capacity_weight_kg>0 && Number(occupied.weight)+additionalQuantity*Number(item.weight_kg)>Number(target.capacity_weight_kg)) throw new BadRequestException('La ubicación no tiene capacidad suficiente en peso.');
      if (target.capacity_volume_m3>0 && Number(occupied.volume)+additionalQuantity*Number(item.volume_m3)>Number(target.capacity_volume_m3)) throw new BadRequestException('La ubicación no tiene capacidad suficiente en volumen.');
      if (target.capacity_pallets>0 && Number(occupied.pallets)+additionalQuantity/Number(item.units_per_pallet)>Number(target.capacity_pallets)) throw new BadRequestException('La ubicación no tiene capacidad suficiente en pallets.');
      if (!target.allow_mixed_products && occupied.product_ids.length && !occupied.product_ids.includes(item.product_id)) throw new BadRequestException('Esta ubicación no permite mezclar productos.');
      if (item.is_hazardous && (!target.allows_hazardous || (target.allowed_hazard_classes.length && !target.allowed_hazard_classes.includes(item.hazard_class)))) throw new BadRequestException('La ubicación no admite esta clase de producto peligroso.');
      if (target.compatible_categories.length && !target.compatible_categories.includes(item.category)) throw new BadRequestException('La categoría del producto no es compatible con la ubicación.');
      const applicableRules=await client.query(`SELECT * FROM storage_rules WHERE company_id=$1 AND is_active AND (product_id=$2 OR (product_id IS NULL AND category=$3)) ORDER BY priority`,[companyId,item.product_id,item.category]);
      for (const rule of applicableRules.rows) {
        if (rule.required_location_type && target.location_type!==rule.required_location_type) throw new BadRequestException(`La regla «${rule.name}» exige una ubicación de tipo ${rule.required_location_type}.`);
        if (rule.incompatible_categories.length) {
          const conflict=await client.query(`SELECT 1 FROM inventory i JOIN product_batches b ON b.id=i.batch_id JOIN products p ON p.id=b.product_id WHERE i.storage_location_id=$1 AND p.category=ANY($2) LIMIT 1`,[target.id,rule.incompatible_categories]);
          if (conflict.rowCount) throw new BadRequestException(`La regla «${rule.name}» detectó una categoría incompatible en destino.`);
        }
      }
      if (item.storage_location_id===target.id && item.stock_status===status) throw new BadRequestException('El inventario ya está en esa ubicación y estado.');
      await decrementInventory(client,item.id,Number(data.quantity));
      const upsert=await client.query(`INSERT INTO inventory(batch_id,warehouse_id,storage_location_id,stock_status,quantity,bin_location)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(batch_id,warehouse_id,storage_location_id,stock_status)
        DO UPDATE SET quantity=inventory.quantity+EXCLUDED.quantity,last_updated=CURRENT_TIMESTAMP RETURNING id`,[item.batch_id,item.warehouse_id,target.id,status,data.quantity,target.code]);
      await client.query(`INSERT INTO storage_movements(company_id,inventory_id,batch_id,product_id,warehouse_id,from_location_id,to_location_id,movement_type,quantity,from_status,to_status,reference,notes,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[companyId,upsert.rows[0].id,item.batch_id,item.product_id,item.warehouse_id,item.storage_location_id,target.id,data.movement_type,data.quantity,item.stock_status,status,data.reference||null,data.notes||null,userId||null]);
      await client.query('COMMIT');
      return { success:true, inventory_id:upsert.rows[0].id, quantity:data.quantity };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }

}
