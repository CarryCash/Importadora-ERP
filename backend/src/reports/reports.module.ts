import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { DatabaseModule } from '../database/database.module';
import { DashboardOverviewController, DashboardOverviewService } from './dashboard-overview.controller';

@Module({
  imports: [DatabaseModule],
  controllers: [ReportsController, DashboardOverviewController],
  providers: [ReportsService, DashboardOverviewService],
})
export class ReportsModule {}
