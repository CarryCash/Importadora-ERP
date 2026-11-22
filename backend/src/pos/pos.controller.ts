import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';

type AuthRequest = Request & { user?: unknown };

/** Punto de venta: cajas, sesiones de caja y movimientos de efectivo (D12). */
@Controller('api/pos')
export class PosController {
  constructor(private readonly service: PosService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  @Get('terminals') @Permissions('pos.access')
  terminals(@Req() req: AuthRequest) {
    return this.service.listTerminals(this.actor(req));
  }

  @Post('terminals') @Permissions('pos.terminals')
  createTerminal(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createTerminal(this.actor(req), body);
  }

  @Patch('terminals/:id') @Permissions('pos.terminals')
  updateTerminal(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.updateTerminal(this.actor(req), id, body);
  }

  @Get('sessions/current') @Permissions('pos.access')
  currentSession(@Req() req: AuthRequest) {
    return this.service.currentSession(this.actor(req));
  }

  @Get('sessions') @Permissions('pos.reports')
  sessions(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.listSessions(this.actor(req), query);
  }

  @Post('sessions') @Permissions('pos.session')
  openSession(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.openSession(this.actor(req), body);
  }

  @Get('sessions/:id/report') @Permissions('pos.access')
  report(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.report(this.actor(req), id);
  }

  @Post('sessions/:id/movements') @Permissions('pos.cash_movement')
  addMovement(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.addMovement(this.actor(req), id, body);
  }

  @Post('sessions/:id/close') @Permissions('pos.session')
  close(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.closeSession(this.actor(req), id, body);
  }

  @Post('sessions/:id/force-close') @Permissions('pos.supervise')
  forceClose(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.forceClose(this.actor(req), id, body);
  }
}
