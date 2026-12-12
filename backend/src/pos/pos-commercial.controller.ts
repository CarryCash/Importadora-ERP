import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosCommercialService } from './pos-commercial.service';

type AuthRequest = Request & { user?: unknown };

/** Cupones, combos e historial del cliente (D60). */
@Controller('api/pos')
export class PosCommercialController {
  constructor(private readonly service: PosCommercialService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  // Administración (ERP → Productos → Cupones y combos)
  @Get('coupons') @Permissions('products.read')
  coupons(@Req() req: AuthRequest) {
    return this.service.coupons(this.actor(req).companyId);
  }

  @Post('coupons') @Permissions('products.write')
  createCoupon(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveCoupon(this.actor(req), null, body);
  }

  @Patch('coupons/:id') @Permissions('products.write')
  updateCoupon(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.saveCoupon(this.actor(req), id, body);
  }

  @Get('combos/all') @Permissions('products.read')
  allCombos(@Req() req: AuthRequest) {
    return this.service.combos(this.actor(req).companyId, false);
  }

  @Post('combos') @Permissions('products.write')
  createCombo(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveCombo(this.actor(req), null, body);
  }

  @Patch('combos/:id') @Permissions('products.write')
  updateCombo(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.saveCombo(this.actor(req), id, body);
  }

  // Caja
  /** Combos vigentes: la caja avisa cuando el carrito arma uno. */
  @Get('combos') @Permissions('pos.access')
  combos(@Req() req: AuthRequest) {
    return this.service.combos(this.actor(req).companyId, true);
  }

  @Get('customers/:id/history') @Permissions('pos.access')
  history(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.history(this.actor(req), id);
  }
}
