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

  /** Reportes de caja del ERP (D52): internos, no tributarios. */
  @Get('cash-reports') @Permissions('pos.reports')
  cashReports(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.cashReports(this.actor(req), query);
  }

  @Get('sessions/current') @Permissions('pos.access')
  currentSession(@Req() req: AuthRequest) {
    return this.service.currentSession(this.actor(req));
  }

  /** Relevo pendiente (D52): caja que otro cajero me entregó al cerrar y que aún no abro. */
  @Get('sessions/handover-candidates') @Permissions('pos.session')
  handoverCandidates(@Req() req: AuthRequest) {
    return this.service.handoverCandidates(this.actor(req));
  }

  @Get('sessions/handover') @Permissions('pos.access')
  pendingHandover(@Req() req: AuthRequest) {
    return this.service.pendingHandover(this.actor(req));
  }

  @Post('sessions/:id/counts') @Permissions('pos.session')
  partialCount(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.partialCount(this.actor(req), id, body);
  }

  @Post('sessions/:id/incidents') @Permissions('pos.session')
  addIncident(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.addIncident(this.actor(req), id, body);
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
