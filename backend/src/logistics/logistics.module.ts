import { Module } from '@nestjs/common';
import { LogisticsExpeditionsController } from './expeditions.controller';
import { LogisticsExpeditionsService } from './expeditions.service';

/*
 * De Logística solo queda el seguimiento de embarques de importación (/api/logistics/import-expeditions).
 * El centro de control, muelles, calidad, costos, devoluciones, conteos y operaciones se retiraron
 * (D32 en pantalla, D36 en el backend); sus tablas quedan en la base con su historia.
 */
@Module({
  controllers: [LogisticsExpeditionsController],
  providers: [LogisticsExpeditionsService],
})
export class LogisticsModule {}
