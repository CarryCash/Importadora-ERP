import { Global, Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { AccountingCloseService } from './accounting-close.service';

@Global()
@Module({
  controllers: [AccountingController],
  providers: [AccountingService, AccountingCloseService],
  exports: [AccountingService],
})
export class AccountingModule {}
