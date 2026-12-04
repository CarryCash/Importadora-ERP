import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosPolicyService } from './pos-policy.service';
import { PosSalesService } from './pos-sales.service';
import { PosReturnsService } from './pos-returns.service';

type AuthRequest = Request & { user?: { roles?: string[] } };

/** Venta, anulación, ticket y búsquedas del punto de venta (Etapa 2.3). */
@Controller('api/pos')
export class PosSalesController {
  constructor(
    private readonly service: PosSalesService,
    private readonly policy: PosPolicyService,
    private readonly returns: PosReturnsService,
  ) {}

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

  // ─── Devoluciones de clientes y notas de crédito (D38) ───
  @Get('returns/lookup') @Permissions('pos.access')
  returnLookup(@Req() req: AuthRequest, @Query('number') number: string) { return this.returns.lookup(this.actor(req), number); }

  @Post('returns') @Permissions('pos.access')
  createReturn(@Req() req: AuthRequest, @Body() body: unknown) { return this.returns.create(this.actor(req), body); }

  @Get('returns/:id') @Permissions('pos.access')
  returnReceipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.returns.receipt(this.actor(req), id); }

  @Get('customers/:id/credit-notes') @Permissions('pos.access')
  creditNotes(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.returns.creditNotes(this.actor(req), id); }

  @Get('catalog') @Permissions('pos.access')
  catalog(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.catalog(this.actor(req), q);
  }

  @Get('customers') @Permissions('pos.access')
  customers(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.customers(this.actor(req), q);
  }

  @Post('customers') @Permissions('pos.access')
  createCustomer(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createCustomer(this.actor(req), body);
  }

  @Get('price-lists') @Permissions('pos.access')
  priceLists(@Req() req: AuthRequest, @Query('customer_id') customerId?: string) {
    return this.service.priceLists(this.actor(req), customerId);
  }

  @Get('sessions/:id/sales') @Permissions('pos.access')
  sessionSales(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.sessionSales(this.actor(req), id);
  }

  @Get('settings') @Permissions('pos.access')
  settings(@Req() req: AuthRequest) {
    return this.policy.settings(this.actor(req).companyId);
  }

  @Patch('settings') @Permissions('pos.terminals')
  updateSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.policy.updateSettings(this.actor(req), body);
  }

  @Post('authorizations') @Permissions('pos.access')
  authorize(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.policy.authorize(this.actor(req), body);
  }
}
