import { Controller, Get, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { WarehousesRepository } from './warehouses.repository';

type InventoryRequest = Request & {
  user?: { sub: string; company_id: string; branch_id?: string; assigned_warehouse_id?: string; roles?: string[] };
};

/**
 * Lo que queda de la API antigua de inventario: la lista de bodegas (la usa Usuarios para asignar
 * bodega). Existencias, ajustes, conteos, kardex y valoración viven en /api/inventory-admin, y los
 * traslados en /api/bodega y /api/transfers, todos sobre el stock real (inventory + kardex).
 */
@Controller('api/inventory')
export class InventoryController {
  constructor(private readonly warehouses: WarehousesRepository) {}

  @Get('warehouses')
  @Permissions('inventory.read')
  getWarehouses(@Req() request: InventoryRequest) {
    const user = request.user!;
    const global = user.roles?.some((role) => ['admin', 'erp_admin'].includes(role));
    return this.warehouses.findAll(user.company_id, global ? null : user.branch_id || null, global ? null : user.assigned_warehouse_id || null);
  }
}
