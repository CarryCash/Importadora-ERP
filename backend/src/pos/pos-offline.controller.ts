import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosOfflineService } from './pos-offline.service';

type AuthRequest = Request & { user?: { roles?: string[] } };

/** Venta sin conexión parcial (D61): catálogo para la caja, cola de ventas y revisión en el ERP. */
@Controller('api/pos/offline')
export class PosOfflineController {
  constructor(private readonly service: PosOfflineService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  // Caja
  @Get('catalog') @Permissions('pos.access')
  catalog(@Req() req: AuthRequest) {
    return this.service.catalog(this.actor(req));
  }

  @Post('sales') @Permissions('pos.access')
  sync(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.sync(this.actor(req), req.user?.roles || [], body);
  }

  /** D79: turno que la caja abrió sin servidor; se registra al volver la conexión. */
  @Post('sessions') @Permissions('pos.access')
  syncSession(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.syncSession(this.actor(req), body);
  }

  // ERP → Cajas → Ventas sin conexión
  @Get('sales') @Permissions('pos.reports')
  list(@Req() req: AuthRequest, @Query('status') status?: string) {
    return this.service.list(this.actor(req), status);
  }

  @Get('sales/:id') @Permissions('pos.reports')
  detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(this.actor(req), id);
  }

  @Post('sales/:id/retry') @Permissions('pos.terminals')
  retry(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.retry(this.actor(req), id);
  }

  @Post('sales/:id/discard') @Permissions('pos.terminals')
  discard(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }) {
    return this.service.discard(this.actor(req), id, body?.reason);
  }

  @Post('sales/:id/review') @Permissions('pos.terminals')
  review(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: { note?: unknown }) {
    return this.service.review(this.actor(req), id, body?.note);
  }
}
