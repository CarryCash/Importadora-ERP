import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { Public } from '../auth/public.decorator';
import { PosService } from './pos.service';
import { PosCardService } from './pos-card.service';

type AuthRequest = Request & { user?: unknown; rawBody?: string };

/** Datáfono integrado (D67): cobros, anulaciones y la respuesta firmada del agente de la caja. */
@Controller('api/pos/card')
export class PosCardController {
  constructor(private readonly service: PosCardService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  // Agente local: se autentica con la firma del dispositivo, no con una sesión.
  @Public() @Get('agent/intents/:id')
  agentGet(@Headers('x-device-signature') signature: string, @Param('id') id: string) {
    return this.service.agentGet(signature, id);
  }

  @Public() @Post('agent/intents/:id/result') @HttpCode(200)
  agentResult(@Req() req: AuthRequest, @Headers('x-device-signature') signature: string, @Param('id') id: string, @Body() body: unknown) {
    return this.service.agentResult(signature, req.rawBody, id, body);
  }

  // Caja
  /** D79: qué datáfono y plazos le tocan a una tarjeta (marca, tipo y plazo). */
  @Get('route') @Permissions('pos.access')
  route(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.route(this.actor(req), query);
  }

  @Post('intents') @Permissions('pos.access')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(this.actor(req), body);
  }

  @Get('intents/:id') @Permissions('pos.access')
  get(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(this.actor(req), id);
  }

  @Post('intents/:id/void') @Permissions('pos.access')
  createVoid(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.createVoid(this.actor(req), id, body);
  }

  @Get('sales/:id') @Permissions('pos.access')
  forSale(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.forSale(this.actor(req), id);
  }

  // ERP → Cajas → Reportes
  @Get('report') @Permissions('pos.reports')
  report(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    return this.service.report(this.actor(req), query);
  }
}
