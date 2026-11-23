import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosSalesService } from './pos-sales.service';

type AuthRequest = Request & { user?: { roles?: string[] } };

/** Venta, anulación, ticket y búsquedas del punto de venta (Etapa 2.3). */
@Controller('api/pos')
export class PosSalesController {
  constructor(private readonly service: PosSalesService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  @Post('sales') @Permissions('pos.access')
  create(@Req() req: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    return this.service.createSale(this.actor(req), req.user?.roles || [], body, key);
  }

  @Post('sales/preview') @Permissions('pos.access')
  preview(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.previewSale(this.actor(req), req.user?.roles || [], body);
  }

  @Get('sales/:id') @Permissions('pos.access')
  ticket(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.ticket(this.actor(req), id);
  }

  @Post('sales/:id/void') @Permissions('pos.void')
  void(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.voidSale(this.actor(req), id, body);
  }

  @Get('catalog') @Permissions('pos.access')
  catalog(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.catalog(this.actor(req), q);
  }

  @Get('customers') @Permissions('pos.access')
  customers(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.customers(this.actor(req), q);
  }
}
