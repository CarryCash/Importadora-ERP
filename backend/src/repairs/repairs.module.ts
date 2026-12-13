import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { RepairsController } from './repairs.controller';
import { RepairsService } from './repairs.service';
import { RepairsPosController } from './repairs-pos.controller';
import { RepairsPosService } from './repairs-pos.service';

@Module({
  imports: [CustomersModule],
  controllers: [RepairsController, RepairsPosController],
  providers: [RepairsService, RepairsPosService],
})
export class RepairsModule {}
