import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosHeldService } from './pos-held.service';
import { PosSalesController } from './pos-sales.controller';

type AuthRequest = Request & { user?: unknown };

/** Ventas en espera y motivos de devolución y anulación (D53). */
@Controller('api/pos')
export class PosHeldController {
  constructor(private readonly service: PosHeldService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  @Get('held-sales') @Permissions('pos.access')
  list(@Req() req: AuthRequest) {
    return this.service.list(this.actor(req));
  }

  @Get('held-sales/history') @Permissions('pos.reports')
  history(@Req() req: AuthRequest, @Query('from') from: string, @Query('to') to: string) {
    return this.service.history(this.actor(req), ...PosSalesController.range(from, to));
  }

  @Post('held-sales') @Permissions('pos.access')
  hold(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.hold(this.actor(req), body);
  }

  @Post('held-sales/:id/resume') @Permissions('pos.access')
  resume(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.resume(this.actor(req), id, body);
  }

  @Post('held-sales/:id/discard') @Permissions('pos.access')
  discard(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.discard(this.actor(req), id, body);
  }

  @Get('reasons') @Permissions('pos.access')
  reasons(@Req() req: AuthRequest, @Query('kind') kind: string, @Query('all') all?: string) {
    return this.service.reasons(this.actor(req).companyId, kind === 'void' ? 'void' : 'return', all === 'true');
  }

  @Post('reasons') @Permissions('pos.terminals')
  createReason(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveReason(this.actor(req), null, body);
  }

  @Patch('reasons/:id') @Permissions('pos.terminals')
  updateReason(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.saveReason(this.actor(req), id, body);
  }
}
