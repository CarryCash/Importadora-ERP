import { Module } from '@nestjs/common';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
import { SalesRepository } from './sales.repository';
import { ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';
import { ReturnsRepository } from './returns.repository';
import { InvoicesRepository } from './invoices.repository';
import { QuotesController } from './quotes.controller';
import { QuotesService } from './quotes.service';
import { QuotesRepository } from './quotes.repository';
import { InventoryModule } from '../inventory/inventory.module';

@Module({
  imports: [InventoryModule],
  // El orden importa: Nest registra las rutas en este orden. SalesController
  // tiene GET /api/sales/:id, que capturaría /api/sales/quotes y /returns si se
  // registrara primero (con id="quotes" → 500 al convertirlo en UUID).
  controllers: [ReturnsController, QuotesController, SalesController],
  providers: [
    SalesService, SalesRepository, 
    ReturnsService, ReturnsRepository, 
    InvoicesRepository, 
    QuotesService, QuotesRepository
  ],
  exports: [SalesService, SalesRepository, ReturnsService, QuotesService],
})
export class SalesModule {}
