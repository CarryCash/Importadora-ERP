import { Module } from '@nestjs/common';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { ImportsRepository } from './imports.repository';
import { ImportAdminController, ImportAdminService } from './import-admin.controller';

@Module({
  controllers: [ImportsController, ImportAdminController],
  providers: [ImportsService, ImportsRepository, ImportAdminService],
  exports: [ImportsService],
})
export class ImportsModule {}
