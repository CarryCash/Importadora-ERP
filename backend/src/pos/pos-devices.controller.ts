import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { Public } from '../auth/public.decorator';
import { PosService } from './pos.service';
import { PosDevicesService } from './pos-devices.service';

type AuthRequest = Request & { user?: unknown };

/** Hardware del POS (D62): agente local de cada caja, su vinculación y las aperturas del cajón. */
@Controller('api/pos/devices')
export class PosDevicesController {
  constructor(private readonly service: PosDevicesService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  // Agente local (sin sesión de usuario: se autentica con el código y luego con su firma)
  @Public() @Post('pair') @HttpCode(200)
  pair(@Body() body: unknown) {
    return this.service.pair(body);
  }

  @Public() @Post('heartbeat') @HttpCode(200)
  heartbeat(@Headers('x-device-signature') signature: string, @Body() body: unknown) {
    return this.service.heartbeat(signature, body);
  }

  // Caja
  @Get('mine') @Permissions('pos.access')
  mine(@Req() req: AuthRequest) {
    return this.service.mine(this.actor(req));
  }

  @Post('drawer-events') @Permissions('pos.access')
  drawerEvent(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.drawerEvent(this.actor(req), body);
  }

  // ERP → Cajas → Dispositivos
  @Get() @Permissions('pos.terminals')
  list(@Req() req: AuthRequest) {
    return this.service.list(this.actor(req));
  }

  @Post() @Permissions('pos.terminals')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(this.actor(req), body);
  }

  @Get('drawer-events') @Permissions('pos.reports')
  drawerEvents(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    return this.service.drawerEvents(this.actor(req), query);
  }

  @Patch(':id') @Permissions('pos.terminals')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.update(this.actor(req), id, body);
  }

  @Post(':id/code') @Permissions('pos.terminals')
  newCode(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.newCode(this.actor(req), id);
  }

  @Delete(':id') @Permissions('pos.terminals')
  remove(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(this.actor(req), id);
  }
}
