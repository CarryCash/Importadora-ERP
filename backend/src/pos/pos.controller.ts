import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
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

  /** Cajeros de la empresa con su caja asignada y su turno abierto (vista del administrador). */
  @Get('cashiers') @Permissions('pos.reports')
  cashiers(@Req() req: AuthRequest) {
    return this.service.listCashiers(this.actor(req));
  }

  /** Asigna (o quita, con terminal_id null) la caja de un cajero. */
  @Put('cashiers/:userId/assignment') @Permissions('pos.terminals')
  assign(@Req() req: AuthRequest, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    return this.service.setAssignment(this.actor(req), userId, body);
  }

  /** Horas de turno de un cajero; { shift_hours: null } vuelve a las de la empresa. */
  @Put('cashiers/:userId/shift') @Permissions('pos.terminals')
  cashierShift(@Req() req: AuthRequest, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    return this.service.setCashierHours(this.actor(req), userId, body);
  }

  @Get('branches') @Permissions('pos.terminals')
  branches(@Req() req: AuthRequest) {
    return this.service.listBranches(this.actor(req));
  }

  @Delete('terminals/:id') @Permissions('pos.terminals')
  deleteTerminal(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deleteTerminal(this.actor(req), id);
  }

  /** Ventas del POS por rango de fechas, caja y cajero (vista del administrador). */
  @Get('sales') @Permissions('pos.reports')
  salesReport(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.salesReport(this.actor(req), query);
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
