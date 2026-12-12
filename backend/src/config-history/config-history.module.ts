import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { ConfigHistoryController } from './config-history.controller';
import { ConfigHistoryService } from './config-history.service';

@Module({
  imports: [DatabaseModule],
  controllers: [ConfigHistoryController],
  providers: [ConfigHistoryService],
})
export class ConfigHistoryModule {}
