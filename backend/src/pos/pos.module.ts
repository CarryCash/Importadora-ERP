import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module';
import { PosController } from './pos.controller';
import { PosRepository } from './pos.repository';
import { PosService } from './pos.service';
import { PosSalesController } from './pos-sales.controller';
import { PosSalesService } from './pos-sales.service';

@Module({
  imports: [SalesModule],
  controllers: [PosController, PosSalesController],
  providers: [PosService, PosRepository, PosSalesService],
  exports: [PosRepository],
})
export class PosModule {}
