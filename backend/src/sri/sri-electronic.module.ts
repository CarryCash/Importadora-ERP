import { Global, Module } from '@nestjs/common';
import { PluginsModule } from '../plugins/plugins.module';
import { SriDocumentsController, SriElectronicController } from './sri-electronic.controller';
import { SriDocumentsService } from './sri-documents.service';
import { SriElectronicService } from './sri-electronic.service';

@Global()
@Module({
  imports: [PluginsModule],
  controllers: [SriElectronicController, SriDocumentsController],
  providers: [SriElectronicService, SriDocumentsService],
  exports: [SriElectronicService],
})
export class SriElectronicModule {}
