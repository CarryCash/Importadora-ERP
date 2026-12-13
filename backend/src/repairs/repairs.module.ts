import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { RepairsController } from './repairs.controller';
import { RepairsService } from './repairs.service';

@Module({
  imports: [CustomersModule],
  controllers: [RepairsController],
  providers: [RepairsService],
})
export class RepairsModule {}
