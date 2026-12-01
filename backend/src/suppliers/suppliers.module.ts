import { Module } from '@nestjs/common';
import { SuppliersController } from './suppliers.controller';
import { SuppliersService } from './suppliers.service';
import { SuppliersRepository } from './suppliers.repository';
import { SupplierAdminController, SupplierAdminService } from './supplier-admin.controller';

@Module({
  controllers: [SuppliersController, SupplierAdminController],
  providers: [SuppliersService, SuppliersRepository, SupplierAdminService],
  exports: [SuppliersService],
})
export class SuppliersModule {}
