import { CompanyAdminController, CompanyAdminService } from './company-admin.controller';
import { Module } from '@nestjs/common';
import { CompanyController } from './company.controller';
import { CompanyRepository } from './company.repository';
import { CompanyService } from './company.service';

@Module({
  controllers: [CompanyController, CompanyAdminController],
  providers: [CompanyRepository, CompanyService, CompanyAdminService],
  exports: [CompanyService],
})
export class CompanyModule {}
