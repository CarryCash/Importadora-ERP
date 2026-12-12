import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { AccountingService } from './accounting.service';
import { AccountingCloseService } from './accounting-close.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string } };

@Controller('api/accounting')
export class AccountingController {
  constructor(
    private readonly service: AccountingService,
    private readonly close: AccountingCloseService,
  ) {}

  @Get('accounts')
  @Permissions('accounting.read')
  accounts(@Req() req: AuthRequest) {
    return this.service.accounts(req.user!.company_id);
  }

  @Post('accounts')
  @Permissions('accounting.write')
  createAccount(@Req() req: AuthRequest, @Body() body: any) {
    return this.service.saveAccount(req.user!.company_id, null, body);
  }

  @Patch('accounts/:id')
  @Permissions('accounting.write')
  updateAccount(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) {
    return this.service.saveAccount(req.user!.company_id, id, body);
  }

  @Get('journal')
  @Permissions('accounting.read')
  journal(@Req() req: AuthRequest, @Query() query: any) {
    return this.service.journal(req.user!.company_id, query);
  }

  @Post('journal')
  @Permissions('accounting.write')
  createEntry(@Req() req: AuthRequest, @Body() body: any) {
    return this.service.createManualEntry(req.user!.company_id, req.user!.sub, body);
  }

  @Post('journal/:id/reverse')
  @Permissions('accounting.write')
  reverseEntry(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) {
    return this.service.reverseEntry(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('ledger')
  @Permissions('accounting.read')
  ledger(@Req() req: AuthRequest, @Query() query: any) {
    return this.service.ledger(req.user!.company_id, query);
  }

  @Get('trial-balance')
  @Permissions('accounting.read')
  trialBalance(@Req() req: AuthRequest, @Query() query: any) {
    return this.service.trialBalance(req.user!.company_id, query);
  }

  @Post('backfill')
  @Permissions('accounting.write')
  backfill(@Req() req: AuthRequest) {
    return this.service.backfill(req.user!.company_id, req.user!.sub);
  }

  // ─── D77: estados financieros, períodos, formas de pago, tránsito ─────────

  @Get('income-statement')
  @Permissions('accounting.read')
  incomeStatement(@Req() req: AuthRequest, @Query() q: any) {
    return this.close.incomeStatement(req.user!.company_id, q);
  }

  @Get('balance-sheet')
  @Permissions('accounting.read')
  balanceSheet(@Req() req: AuthRequest, @Query() q: any) {
    return this.close.balanceSheet(req.user!.company_id, q);
  }

  @Get('periods')
  @Permissions('accounting.read')
  periods(@Req() req: AuthRequest, @Query() q: any) {
    return this.close.periods(req.user!.company_id, q);
  }

  @Patch('periods/policy')
  @Permissions('accounting.close')
  setPolicy(@Req() req: AuthRequest, @Body() body: any) {
    return this.close.setPolicy(req.user!.company_id, req.user!.sub, body);
  }

  @Post('periods/:period/close')
  @Permissions('accounting.close')
  closeMonth(@Req() req: AuthRequest, @Param('period') period: string) {
    return this.close.closeMonth(req.user!.company_id, req.user!.sub, period);
  }

  @Post('periods/:period/reopen')
  @Permissions('accounting.close')
  reopenMonth(@Req() req: AuthRequest, @Param('period') period: string, @Body() body: any) {
    return this.close.reopenMonth(req.user!.company_id, req.user!.sub, period, body);
  }

  @Post('years/:year/close')
  @Permissions('accounting.close')
  closeYear(@Req() req: AuthRequest, @Param('year') year: string) {
    return this.close.closeYear(req.user!.company_id, req.user!.sub, Number(year));
  }

  @Post('years/:year/revert')
  @Permissions('accounting.close')
  revertYear(@Req() req: AuthRequest, @Param('year') year: string, @Body() body: any) {
    return this.close.revertYear(req.user!.company_id, req.user!.sub, Number(year), body);
  }

  @Get('cost-centers')
  @Permissions('accounting.read')
  costCenters(@Req() req: AuthRequest) {
    return this.close.costCenters(req.user!.company_id);
  }

  @Get('payment-method-accounts')
  @Permissions('accounting.read')
  paymentMethodAccounts(@Req() req: AuthRequest) {
    return this.close.paymentMethodAccounts(req.user!.company_id);
  }

  @Patch('money-accounts/:id/ledger')
  @Permissions('accounting.write')
  setMoneyAccountLedger(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: any) {
    return this.close.setMoneyAccountLedger(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('transit-review')
  @Permissions('accounting.read')
  transitReview(@Req() req: AuthRequest) {
    return this.close.transitReview(req.user!.company_id);
  }

  @Post('transit-review/adjust')
  @Permissions('accounting.write')
  transitAdjust(@Req() req: AuthRequest, @Body() body: any) {
    return this.close.postTransitAdjustment(req.user!.company_id, req.user!.sub, body);
  }
}
