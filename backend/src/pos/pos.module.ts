import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module';
import { CustomersModule } from '../customers/customers.module';
import { PosPolicyService } from './pos-policy.service';
import { PosController } from './pos.controller';
import { PosRepository } from './pos.repository';
import { PosService } from './pos.service';
import { PosSalesController } from './pos-sales.controller';
import { PosSalesService } from './pos-sales.service';
import { PosReturnsService } from './pos-returns.service';

@Module({
  imports: [SalesModule, CustomersModule],
  controllers: [PosController, PosSalesController],
  providers: [PosService, PosRepository, PosSalesService, PosPolicyService, PosReturnsService],
  exports: [PosRepository],
})
export class PosModule {}
