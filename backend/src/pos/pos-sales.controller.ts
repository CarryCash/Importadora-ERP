import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosPolicyService } from './pos-policy.service';
import { PosSalesService } from './pos-sales.service';
import { PosReturnsService } from './pos-returns.service';
import { PosCatalogService } from './pos-catalog.service';
import { PosVoidsService } from './pos-voids.service';
import { RESERVED_SHORTCUTS, SHORTCUT_ACTIONS } from './pos-shortcuts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuthRequest = Request & { user?: { roles?: string[] } };

/** Venta, anulación, ticket y búsquedas del punto de venta (Etapa 2.3). */
@Controller('api/pos')
export class PosSalesController {
  constructor(
    private readonly service: PosSalesService,
    private readonly policy: PosPolicyService,
    private readonly returns: PosReturnsService,
    private readonly catalogService: PosCatalogService,
    private readonly voids: PosVoidsService,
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

  /** La misma venta vista desde el ERP (Cajas y turnos, buscador D66): pide reportes de caja, no acceso a la caja. */
  @Get('sales/:id/detail') @Permissions('pos.reports')
  detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.ticket(this.actor(req), id);
  }

  /** Anulación directa de quien tiene pos.void (queda registrada como solicitud aprobada, D53). */
  @Post('sales/:id/void') @Permissions('pos.void')
  void(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.voids.request(this.actor(req), id, body);
  }

  /** Solicitud de anulación del cajero (D53): con la clave de un supervisor se anula al momento; si no, queda pendiente. */
  @Post('sales/:id/void-request') @Permissions('pos.access')
  voidRequest(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.voids.request(this.actor(req), id, body);
  }

  @Get('void-requests') @Permissions('pos.void')
  voidRequests(@Req() req: AuthRequest, @Query('status') status: string) {
    return this.voids.list(this.actor(req), status);
  }

  @Post('void-requests/:id/approve') @Permissions('pos.void')
  approveVoid(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.voids.approve(this.actor(req), id, body);
  }

  @Post('void-requests/:id/reject') @Permissions('pos.void')
  rejectVoid(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.voids.reject(this.actor(req), id, body);
  }

  @Get('sessions/:id/void-requests') @Permissions('pos.access')
  sessionVoidRequests(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.voids.forSession(this.actor(req), id);
  }

  // ─── Devoluciones de clientes y notas de crédito (D38) ───
  @Get('returns/lookup') @Permissions('pos.access')
  returnLookup(@Req() req: AuthRequest, @Query('number') number: string) { return this.returns.lookup(this.actor(req), number); }

  /** Venta sin ticket (D53): por cliente, número parcial o fechas. */
  @Get('returns/search') @Permissions('pos.access')
  returnSearch(@Req() req: AuthRequest, @Query() query: unknown) { return this.returns.search(this.actor(req), query); }

  @Get('returns/history') @Permissions('pos.reports')
  returnHistory(@Req() req: AuthRequest, @Query('from') from: string, @Query('to') to: string) {
    return this.returns.history(this.actor(req), ...PosSalesController.range(from, to));
  }

  static range(from: unknown, to: unknown): [string, string] {
    const ok = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());
    return [ok(from) ? (from as string) : today, ok(to) ? (to as string) : ok(from) ? (from as string) : today];
  }

  @Post('returns') @Permissions('pos.access')
  createReturn(@Req() req: AuthRequest, @Body() body: unknown) { return this.returns.create(this.actor(req), body); }

  @Get('returns/:id') @Permissions('pos.access')
  returnReceipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.returns.receipt(this.actor(req), id); }

  /** Vale de cambio por su número (D60). */
  @Get('vouchers/:number') @Permissions('pos.access')
  voucher(@Req() req: AuthRequest, @Param('number') number: string) { return this.returns.voucher(this.actor(req), number); }

  @Get('customers/:id/credit-notes') @Permissions('pos.access')
  creditNotes(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.returns.creditNotes(this.actor(req), id); }

  // Crédito (D47): cupo del cliente y cobro de sus deudas en la caja.
  @Get('customers/:id/credit') @Permissions('pos.access')
  customerCredit(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.customerCredit(this.actor(req), id); }

  @Post('receivables/:id/collect') @Permissions('pos.access')
  collect(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.collectReceivable(this.actor(req), id, body); }

  @Get('catalog') @Permissions('pos.access')
  catalog(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.catalogService.catalog(this.actor(req), q);
  }

  @Get('catalog/advanced') @Permissions('pos.access')
  advanced(@Req() req: AuthRequest, @Query() query: Record<string, string | undefined>) {
    return this.catalogService.advanced(this.actor(req), query);
  }

  @Get('catalog/filters') @Permissions('pos.access')
  catalogFilters(@Req() req: AuthRequest) {
    return this.catalogService.filters(this.actor(req));
  }

  @Get('products/:id/variants') @Permissions('pos.access')
  variants(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.catalogService.variants(this.actor(req), id);
  }

  @Get('products/:id') @Permissions('pos.access')
  product(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.catalogService.product(this.actor(req), id);
  }

  @Get('customers') @Permissions('pos.access')
  customers(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.customers(this.actor(req), q);
  }

  @Post('customers') @Permissions('pos.access')
  createCustomer(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createCustomer(this.actor(req), body);
  }

  @Post('prices') @Permissions('pos.access')
  prices(@Req() req: AuthRequest, @Body() body: any) {
    return this.service.prices(this.actor(req), body);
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
  async settings(@Req() req: AuthRequest, @Query('terminal_id') terminalId?: string) {
    const companyId = this.actor(req).companyId;
    // credit_sales (D47): la caja muestra «Crédito» y «Cobrar deuda» solo si la empresa vende a crédito.
    const actor = this.actor(req);
    const base = await this.policy.settings(companyId);
    return {
      ...base,
      credit_sales: await this.service.creditSalesEnabled(companyId),
      repairs: await this.service.repairsEnabled(companyId),
      // D51: el límite de descuento de quien está en la caja y los límites por puesto (para Configuración).
      my_discount_limit: await this.policy.discountLimit(companyId, actor.userId, undefined, base.cashier_max_discount_percent),
      role_limits: await this.policy.roleLimits(companyId),
      // D79: atajos que usa la caja (fábrica ← empresa ← caja).
      shortcuts_effective: (await this.policy.shortcutsFor(companyId, terminalId && UUID_RE.test(terminalId) ? terminalId : null)).effective,
    };
  }

  /** D79: acciones con atajo, teclas reservadas y los atajos de una caja. */
  @Get('shortcuts') @Permissions('pos.access')
  async shortcuts(@Req() req: AuthRequest, @Query('terminal_id') terminalId?: string) {
    return {
      actions: SHORTCUT_ACTIONS,
      reserved: RESERVED_SHORTCUTS,
      ...(await this.policy.shortcutsFor(this.actor(req).companyId, terminalId && UUID_RE.test(terminalId) ? terminalId : null)),
    };
  }

  @Put('terminals/:id/shortcuts') @Permissions('pos.terminals')
  terminalShortcuts(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.policy.saveTerminalShortcuts(this.actor(req), id, body);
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
