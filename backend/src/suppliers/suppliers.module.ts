import { Module } from '@nestjs/common';
import { SupplierAdminController, SupplierAdminService } from './supplier-admin.controller';

/*
 * Proveedores: una sola API (/api/supplier-admin). La API anterior (/api/suppliers con
 * aprobaciones, evaluaciones, riesgos, documentos y vista 360) se retiró el 2026-12-04;
 * sus tablas quedan en la base con su historia.
 */
@Module({
  controllers: [SupplierAdminController],
  providers: [SupplierAdminService],
})
export class SuppliersModule {}
