import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { TreasuryService } from './treasury.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string } };

@Controller('api/treasury')
export class TreasuryController {
  constructor(private readonly service: TreasuryService) {}

  @Get('accounts') @Permissions('treasury.read')
  accounts(@Req() req: AuthRequest) { return this.service.accounts(req.user!.company_id); }

  // ─── Estado de cuenta ─────────────────────────────────────────────────────
  @Post('statements/preview') @Permissions('treasury.manage')
  preview(@Req() req: AuthRequest, @Body() body: any) { return this.service.previewImport(req.user!.company_id, body); }

  @Post('statements/import') @Permissions('treasury.manage')
  import(@Req() req: AuthRequest, @Body() body: any) { return this.service.importStatement(req.user!.company_id, req.user!.sub, body); }

  @Post('lines') @Permissions('treasury.manage')
  addLine(@Req() req: AuthRequest, @Body() body: any) { return this.service.addManualLine(req.user!.company_id, req.user!.sub, body); }

  @Delete('lines/:id') @Permissions('treasury.manage')
  deleteLine(@Req() req: AuthRequest, @Param('id') id: string) { return this.service.deleteLine(req.user!.company_id, req.user!.sub, id); }

  @Get('workspace') @Permissions('treasury.read')
  workspace(@Req() req: AuthRequest, @Query() q: any) { return this.service.workspace(req.user!.company_id, q); }

  @Get('lines/:id/candidates') @Permissions('treasury.read')
  candidates(@Req() req: AuthRequest, @Param('id') id: string) { return this.service.candidates(req.user!.company_id, id); }

  @Post('auto-match') @Permissions('treasury.manage')
  autoMatch(@Req() req: AuthRequest, @Body() body: any) { return this.service.autoMatch(req.user!.company_id, req.user!.sub, String(body?.money_account_id ?? '')); }

  @Post('lines/:id/match') @Permissions('treasury.manage')
  match(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.matchLine(req.user!.company_id, req.user!.sub, id, body); }

  @Post('lines/:id/post') @Permissions('treasury.manage')
  post(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.postLine(req.user!.company_id, req.user!.sub, id, body); }

  @Post('lines/:id/ignore') @Permissions('treasury.manage')
  ignore(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.ignoreLine(req.user!.company_id, req.user!.sub, id, body); }

  @Post('lines/:id/undo') @Permissions('treasury.manage')
  undo(@Req() req: AuthRequest, @Param('id') id: string) { return this.service.undoLine(req.user!.company_id, req.user!.sub, id); }

  // ─── Depósitos ────────────────────────────────────────────────────────────
  @Get('deposits') @Permissions('treasury.read')
  deposits(@Req() req: AuthRequest, @Query() q: any) { return this.service.deposits(req.user!.company_id, q); }

  @Post('deposits') @Permissions('treasury.manage')
  createDeposit(@Req() req: AuthRequest, @Body() body: any) { return this.service.createDeposit(req.user!.company_id, req.user!.sub, body); }

  @Post('deposits/:id/void') @Permissions('treasury.manage')
  voidDeposit(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.voidDeposit(req.user!.company_id, req.user!.sub, id, body); }

  // ─── Conciliación ─────────────────────────────────────────────────────────
  @Get('reconciliation') @Permissions('treasury.read')
  reconciliation(@Req() req: AuthRequest, @Query() q: any) { return this.service.reconciliation(req.user!.company_id, q); }

  @Post('reconciliation/close') @Permissions('treasury.manage')
  close(@Req() req: AuthRequest, @Body() body: any) { return this.service.closeReconciliation(req.user!.company_id, req.user!.sub, body); }

  @Post('reconciliation/:id/reopen') @Permissions('treasury.manage')
  reopen(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.reopenReconciliation(req.user!.company_id, req.user!.sub, id, body); }

  // ─── Flujo de caja ────────────────────────────────────────────────────────
  @Get('cashflow') @Permissions('treasury.read')
  cashflow(@Req() req: AuthRequest, @Query() q: any) { return this.service.cashflow(req.user!.company_id, q); }

  @Get('cashflow/settings') @Permissions('treasury.read')
  settings(@Req() req: AuthRequest) { return this.service.settings(req.user!.company_id); }

  @Patch('cashflow/settings') @Permissions('treasury.manage')
  saveSettings(@Req() req: AuthRequest, @Body() body: any) { return this.service.saveSettings(req.user!.company_id, req.user!.sub, body); }

  @Get('cashflow/recurring') @Permissions('treasury.read')
  recurring(@Req() req: AuthRequest) { return this.service.recurring(req.user!.company_id); }

  @Post('cashflow/recurring') @Permissions('treasury.manage')
  createRecurring(@Req() req: AuthRequest, @Body() body: any) { return this.service.saveRecurring(req.user!.company_id, req.user!.sub, null, body); }

  @Patch('cashflow/recurring/:id') @Permissions('treasury.manage')
  updateRecurring(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.saveRecurring(req.user!.company_id, req.user!.sub, id, body); }

  @Get('cashflow/adjustments') @Permissions('treasury.read')
  adjustments(@Req() req: AuthRequest) { return this.service.adjustments(req.user!.company_id); }

  @Post('cashflow/adjustments') @Permissions('treasury.manage')
  createAdjustment(@Req() req: AuthRequest, @Body() body: any) { return this.service.saveAdjustment(req.user!.company_id, req.user!.sub, null, body); }

  @Patch('cashflow/adjustments/:id') @Permissions('treasury.manage')
  updateAdjustment(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) { return this.service.saveAdjustment(req.user!.company_id, req.user!.sub, id, body); }

  @Delete('cashflow/adjustments/:id') @Permissions('treasury.manage')
  deleteAdjustment(@Req() req: AuthRequest, @Param('id') id: string) { return this.service.deleteAdjustment(req.user!.company_id, id); }
}
