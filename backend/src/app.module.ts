import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { ProductsModule } from './products/products.module';
import { InventoryModule } from './inventory/inventory.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { ImportsModule } from './imports/imports.module';
import { CustomersModule } from './customers/customers.module';
import { SalesModule } from './sales/sales.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/auth.guard';
import { ReportsModule } from './reports/reports.module';
import { FinanceModule } from './finance/finance.module';
import { CompanyModule } from './company/company.module';
import { PermissionsGuard } from './auth/permissions.guard';
import { AuditInterceptor } from './database/audit.interceptor';
import { SecurityModule } from './security/security.module';
import { PosModule } from './pos/pos.module';
import { TaxModule } from './tax/tax-parameters.controller';
import { SriModule } from './tax/sri-taxpayer';
import { SearchModule } from './search/search';
import { BodegaModule } from './bodega/bodega.controller';
import { AccountingModule } from './accounting/accounting.module';
import { TreasuryModule } from './treasury/treasury.module';
import { PrivacyModule } from './privacy/privacy.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { RepairsModule } from './repairs/repairs.module';
import { BackupsModule } from './backups/backups.module';
import { FeaturesGuard } from './company/features.guard';
import { ConfigHistoryModule } from './config-history/config-history.module';
import { SriElectronicModule } from './sri/sri-electronic.module';
import { PluginsModule } from './plugins/plugins.module';

@Module({
  imports: [
    DatabaseModule, 
    ProductsModule, 
    InventoryModule, 
    SuppliersModule, 
    ImportsModule, 
    CustomersModule, 
    SalesModule,
    UsersModule,
    AuthModule,
    ReportsModule,
    FinanceModule,
    CompanyModule,
    SecurityModule,
    PosModule,
    TaxModule,
    SriModule,
    SearchModule,
    BodegaModule,
    AccountingModule,
    TreasuryModule,
    PrivacyModule,
    WebhooksModule,
    BackupsModule,
    RepairsModule,
    ConfigHistoryModule,
    SriElectronicModule,
    PluginsModule
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    {
      provide: APP_GUARD,
      useClass: FeaturesGuard, // D82: funciones apagadas por empresa
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
  ],
})
export class AppModule {}
