import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { EmailPluginController } from './email/email-plugin.controller';
import { EmailPluginService } from './email/email-plugin.service';
import { PluginCoreBridgeService } from './plugin-core-bridge.service';
import { PluginEventBusService } from './plugin-event-bus.service';
import { PluginRegistryService } from './plugin-registry.service';
import { PluginSecurityScannerService } from './plugin-security-scanner.service';
import { PluginsController } from './plugins.controller';
import { PluginsService } from './plugins.service';
import { RidePluginController } from './ride/ride-plugin.controller';
import { RidePluginService } from './ride/ride-plugin.service';

@Module({
  imports: [DatabaseModule],
  controllers: [PluginsController, RidePluginController, EmailPluginController],
  providers: [
    PluginRegistryService,
    PluginCoreBridgeService,
    PluginSecurityScannerService,
    PluginEventBusService,
    PluginsService,
    RidePluginService,
    EmailPluginService,
  ],
  exports: [
    PluginRegistryService,
    PluginCoreBridgeService,
    PluginSecurityScannerService,
    PluginEventBusService,
    PluginsService,
    RidePluginService,
    EmailPluginService,
  ],
})
export class PluginsModule {}
