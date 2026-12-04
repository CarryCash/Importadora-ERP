import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { ReceivingRepository } from '../receiving/receiving.repository';
import { DispatchRepository } from '../dispatch/dispatch.repository';
import { TransfersRepository } from '../transfers/transfers.repository';
import { StorageRepository } from '../storage/storage.repository';
import { BodegaService, GUIDE_REASONS } from './bodega.service';

@Controller('api/bodega')
export class BodegaController {
  constructor(private readonly service: BodegaService) {}

  @Get('panel') @Permissions('inventory.read')
  panel(@Req() req: any) { return this.service.panel(req.user.company_id); }

  @Get('replenishment') @Permissions('transfers.read')
  replenishment(@Req() req: any, @Query() q: unknown) { return this.service.replenishment(req.user.company_id, q); }

  @Post('replenishment') @Permissions('transfers.request')
  createReplenishment(@Req() req: any, @Body() body: unknown) { return this.service.createReplenishment(req.user.company_id, req.user.sub, body); }

  @Get('overview') @Permissions('receiving.read')
  overview(@Req() req: any) { return this.service.overview(req.user.company_id); }

  @Get('guide-reasons')
  reasons() { return GUIDE_REASONS; }

  // Recepción
  @Get('receiving/pending') @Permissions('receiving.read')
  pending(@Req() req: any) { return this.service.receivingPending(req.user.company_id); }

  @Get('receiving/imports/:id') @Permissions('receiving.read')
  importLines(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.importLines(req.user.company_id, id); }

  @Get('receiving/history') @Permissions('receiving.read')
  receipts(@Req() req: any, @Query() q: unknown) { return this.service.receipts(req.user.company_id, q); }

  @Post('receiving/import') @Permissions('receiving.close')
  receiveImport(@Req() req: any, @Body() body: unknown) { return this.service.receiveImport(req.user.company_id, req.user.sub, body); }

  @Post('receiving/national') @Permissions('receiving.close')
  receiveNational(@Req() req: any, @Body() body: unknown) { return this.service.receiveNational(req.user.company_id, req.user.sub, body); }

  @Get('receiving/:id/note') @Permissions('receiving.read')
  receiptNote(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.receiptNote(req.user.company_id, id); }

  @Get('quarantine') @Permissions('inventory.read')
  quarantine(@Req() req: any, @Query() q: unknown) { return this.service.quarantine(req.user.company_id, q); }

  @Post('quarantine/resolve') @Permissions('inventory.adjust')
  resolveQuarantine(@Req() req: any, @Body() body: unknown) { return this.service.resolveQuarantine(req.user.company_id, req.user.sub, body); }

  @Post('receiving/:id/cancel') @Permissions('receiving.close')
  cancelReceipt(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.cancelReceipt(req.user.company_id, req.user.sub, id, body); }

  // Guías
  @Get('guides/:id') @Permissions('dispatch.read')
  guide(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.guide(req.user.company_id, id); }

  // Despacho
  @Get('dispatch/sales') @Permissions('dispatch.read')
  sales(@Req() req: any) { return this.service.salesToDispatch(req.user.company_id); }

  @Get('dispatch/orders') @Permissions('dispatch.read')
  orders(@Req() req: any, @Query() q: unknown) { return this.service.dispatchOrders(req.user.company_id, q); }

  @Post('dispatch/orders') @Permissions('dispatch.manage')
  createOrder(@Req() req: any, @Body() body: unknown) { return this.service.createDispatchOrder(req.user.company_id, req.user.sub, body); }

  @Post('dispatch/orders/:id/prepare') @Permissions('dispatch.pick')
  prepare(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.prepare(req.user.company_id, req.user.sub, id, body); }

  @Post('dispatch/orders/:id/cancel') @Permissions('dispatch.manage')
  cancelDispatch(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.cancelDispatchOrder(req.user.company_id, req.user.sub, id, body); }

  @Post('dispatch/orders/:id/ship') @Permissions('dispatch.confirm')
  ship(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.ship(req.user.company_id, req.user.sub, id, body); }

  // Transferencias
  @Get('transfers') @Permissions('transfers.read')
  transfers(@Req() req: any, @Query() q: unknown) { return this.service.transfersList(req.user.company_id, q); }

  @Get('transfers/:id') @Permissions('transfers.read')
  transfer(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.transfer(req.user.company_id, id); }

  @Post('transfers') @Permissions('transfers.request')
  createTransfer(@Req() req: any, @Body() body: unknown) { return this.service.createTransfer(req.user.company_id, req.user.sub, body); }

  @Post('transfers/:id/ship') @Permissions('transfers.ship')
  shipTransfer(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.shipTransfer(req.user.company_id, req.user.sub, id, body); }

  @Post('transfers/:id/receive') @Permissions('transfers.receive')
  receiveTransfer(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.receiveTransfer(req.user.company_id, req.user.sub, id, body); }

  // Bodegas y ubicaciones
  @Get('warehouses') @Permissions('inventory.read')
  warehouses(@Req() req: any) { return this.service.warehouses(req.user.company_id); }

  @Post('warehouses') @Permissions('storage.write')
  createWarehouse(@Req() req: any, @Body() body: unknown) { return this.service.saveWarehouse(req.user.company_id, null, body); }

  @Patch('warehouses/:id') @Permissions('storage.write')
  updateWarehouse(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.saveWarehouse(req.user.company_id, id, body); }

  @Get('warehouses/:id/locations') @Permissions('inventory.read')
  locations(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.locations(req.user.company_id, id); }

  @Post('warehouses/:id/locations') @Permissions('storage.write')
  createLocation(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.saveLocation(req.user.company_id, id, null, body); }

  @Patch('warehouses/:id/locations/:locationId') @Permissions('storage.write')
  updateLocation(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Param('locationId', ParseUUIDPipe) locationId: string, @Body() body: unknown) {
    return this.service.saveLocation(req.user.company_id, id, locationId, body);
  }

  @Get('warehouses/:id/stock') @Permissions('inventory.read')
  stock(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.service.warehouseStock(req.user.company_id, id, q); }

  @Post('moves') @Permissions('storage.write')
  move(@Req() req: any, @Body() body: unknown) { return this.service.move(req.user.company_id, req.user.sub, body); }
}

@Module({
  controllers: [BodegaController],
  providers: [BodegaService, ReceivingRepository, DispatchRepository, TransfersRepository, StorageRepository],
})
export class BodegaModule {}
