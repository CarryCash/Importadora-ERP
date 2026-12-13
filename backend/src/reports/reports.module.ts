import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { DatabaseModule } from '../database/database.module';
import { BackupsModule } from '../backups/backups.module';
import { DashboardOverviewController, DashboardOverviewService } from './dashboard-overview.controller';
import { NotificationsController, NotificationsService } from './notifications.controller';

@Module({
  imports: [DatabaseModule, BackupsModule],
  controllers: [ReportsController, DashboardOverviewController, NotificationsController],
  providers: [ReportsService, DashboardOverviewService, NotificationsService],
})
export class ReportsModule {}
