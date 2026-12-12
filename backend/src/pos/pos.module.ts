import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module';
import { CustomersModule } from '../customers/customers.module';
import { PosPolicyService } from './pos-policy.service';
import { PosController } from './pos.controller';
import { PosRepository } from './pos.repository';
import { PosService } from './pos.service';
import { PosSalesController } from './pos-sales.controller';
import { PosSalesService } from './pos-sales.service';
import { PosReturnsService } from './pos-returns.service';
import { PosCatalogService } from './pos-catalog.service';
import { PosTreasuryController } from './pos-treasury.controller';
import { PosTreasuryService } from './pos-treasury.service';
import { PosHeldController } from './pos-held.controller';
import { PosHeldService } from './pos-held.service';
import { PosVoidsService } from './pos-voids.service';
import { PosDocumentsController } from './pos-documents.controller';
import { PosDocumentsService } from './pos-documents.service';
import { PosCommercialController } from './pos-commercial.controller';
import { PosCommercialService } from './pos-commercial.service';
import { PosOfflineController } from './pos-offline.controller';
import { PosOfflineService } from './pos-offline.service';
import { PosCardController } from './pos-card.controller';
import { PosCardService } from './pos-card.service';
import { PosDevicesController } from './pos-devices.controller';
import { PosDashboardController } from './pos-dashboard.controller';
import { PosDashboardService } from './pos-dashboard.service';
import { PosDevicesService } from './pos-devices.service';

import { PosConfigController } from './pos-config.controller';
import { PosConfigService } from './pos-config.service';

@Module({
  imports: [SalesModule, CustomersModule],
  controllers: [PosController, PosSalesController, PosTreasuryController, PosHeldController, PosDocumentsController, PosCommercialController, PosOfflineController, PosDevicesController, PosDashboardController, PosCardController, PosConfigController],
  providers: [PosService, PosRepository, PosSalesService, PosPolicyService, PosReturnsService, PosCatalogService, PosTreasuryService, PosHeldService, PosVoidsService, PosDocumentsService, PosCommercialService, PosOfflineService, PosDevicesService, PosDashboardService, PosCardService, PosConfigService],
  exports: [PosRepository],
})
export class PosModule {}
