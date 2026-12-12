import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosConfigService } from './pos-config.service';

type AuthRequest = Request & { user?: unknown };

/** Configuración del POS en Cajas (D79): margen mínimo por categoría o marca y tarjetas por adquirente. */
@Controller('api/pos')
export class PosConfigController {
  constructor(private readonly service: PosConfigService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  /** D79: direcciones del cliente para elegir en la caja. */
  @Get('customers/:id/addresses') @Permissions('pos.access')
  addresses(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.addresses(this.actor(req), id);
  }

  @Post('customers/:id/addresses') @Permissions('pos.access')
  addAddress(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.addAddress(this.actor(req), id, body);
  }

  @Get('config/margin-rules') @Permissions('pos.terminals')
  marginRules(@Req() req: AuthRequest) {
    return this.service.marginRules(this.actor(req));
  }

  @Post('config/margin-rules') @Permissions('pos.terminals')
  saveMarginRule(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveMarginRule(this.actor(req), body);
  }

  @Delete('config/margin-rules/:id') @Permissions('pos.terminals')
  deleteMarginRule(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deleteMarginRule(this.actor(req), id);
  }

  @Get('config/card-routes') @Permissions('pos.terminals')
  cardRoutes(@Req() req: AuthRequest) {
    return this.service.cardRoutes(this.actor(req));
  }

  @Post('config/card-routes') @Permissions('pos.terminals')
  createCardRoute(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveCardRoute(this.actor(req), null, body);
  }

  @Patch('config/card-routes/:id') @Permissions('pos.terminals')
  updateCardRoute(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.saveCardRoute(this.actor(req), id, body);
  }

  @Delete('config/card-routes/:id') @Permissions('pos.terminals')
  deleteCardRoute(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deleteCardRoute(this.actor(req), id);
  }
}
