import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { StockMovementsRepository } from './stock-movements.repository';
import { WarehousesRepository } from './warehouses.repository';
import { InventoryAdminController, InventoryAdminService } from './inventory-admin.controller';

@Module({
  controllers: [InventoryController, InventoryAdminController],
  providers: [StockMovementsRepository, WarehousesRepository, InventoryAdminService],
  exports: [StockMovementsRepository, WarehousesRepository],
})
export class InventoryModule {}
