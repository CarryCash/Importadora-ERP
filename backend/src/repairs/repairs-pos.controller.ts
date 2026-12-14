import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { type Actor } from './repairs.service';
import { RepairsPosService } from './repairs-pos.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string; branch_id?: string | null } };

/**
 * Servicio técnico desde la Caja (D89). Bajo /api/pos/ para que la aplicación «Caja» lo alcance por el
 * puerto de cajas; solo con la función «Servicio técnico» encendida (FeaturesGuard).
 */
@Controller('api/pos/repairs')
export class RepairsPosController {
  constructor(private readonly service: RepairsPosService) {}

  private actor(req: AuthRequest): Actor {
    return { companyId: req.user!.company_id, userId: req.user!.sub, branchId: req.user!.branch_id ?? null };
  }

  @Get('meta') @Permissions('pos.access')
  meta(@Req() req: AuthRequest) {
    return this.service.meta(this.actor(req));
  }

  @Get() @Permissions('pos.access')
  search(@Req() req: AuthRequest, @Query('q') q: string, @Query('customer_id') customerId?: string) {
    return customerId ? this.service.openForCustomer(this.actor(req), customerId) : this.service.search(this.actor(req), q);
  }

  @Get(':id') @Permissions('pos.access')
  detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(this.actor(req), id);
  }

  @Post() @Permissions('pos.access')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(this.actor(req), body);
  }

  @Post(':id/deliver') @Permissions('pos.access')
  deliver(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.deliver(this.actor(req), id, body);
  }
}
