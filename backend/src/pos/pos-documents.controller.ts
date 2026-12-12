import { Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosDocumentsService } from './pos-documents.service';
import { PosCatalogService } from './pos-catalog.service';

type AuthRequest = Request & { user?: unknown };

/** Cotización a venta, vendedores, garantías, botones rápidos, bodegas y ventas sin stock (D54–D56). */
@Controller('api/pos')
export class PosDocumentsController {
  constructor(
    private readonly service: PosDocumentsService,
    private readonly catalog: PosCatalogService,
  ) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  @Get('quotes/lookup') @Permissions('pos.access')
  async quote(@Req() req: AuthRequest, @Query('number') number: string) {
    const actor = this.actor(req);
    const quote = await this.service.quote(actor, number);
    const products = await this.catalog.byIds(actor, quote.items.map((i: { product_id: string }) => i.product_id));
    return { ...quote, products };
  }

  @Get('sellers') @Permissions('pos.access')
  sellers(@Req() req: AuthRequest) {
    return this.service.sellers(this.actor(req));
  }

  @Get('warranty') @Permissions('pos.access')
  warranty(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.warranty(this.actor(req), q);
  }

  @Get('catalog/quick') @Permissions('pos.access')
  quick(@Req() req: AuthRequest) {
    return this.catalog.quick(this.actor(req));
  }

  @Get('catalog/frequent') @Permissions('pos.access')
  frequent(@Req() req: AuthRequest) {
    return this.catalog.frequent(this.actor(req));
  }

  @Get('products/:id/warehouses') @Permissions('pos.access')
  warehouses(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.warehouses(this.actor(req), id);
  }

  @Get('stock-shortages') @Permissions('inventory.read')
  shortages(@Req() req: AuthRequest, @Query('status') status: string) {
    return this.service.shortages(this.actor(req), status);
  }

  @Post('stock-shortages/:id/regularize') @Permissions('inventory.adjust')
  regularize(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.regularize(this.actor(req), id);
  }
}
