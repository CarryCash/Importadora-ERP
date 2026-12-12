import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { FinanceService } from './finance.service';

/** Finanzas (D44): acceso por los permisos del rol (finance.read / finance.write), no por roles fijos. */
@Controller('api/finance')
export class FinanceController {
  constructor(private readonly service: FinanceService) {}

  @Get('summary') @Permissions('finance.read')
  summary(@Req() req: any, @Query() q: unknown) { return this.service.summary(req.user.company_id, q); }

  @Get('payables') @Permissions('finance.read')
  payables(@Req() req: any, @Query() q: unknown) { return this.service.payables(req.user.company_id, q); }

  @Get('payables/:id') @Permissions('finance.read')
  payable(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.payable(req.user.company_id, id); }

  @Post('payables/:id/payments') @Permissions('finance.write')
  pay(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.pay(req.user.company_id, req.user.sub, id, body); }

  @Post('payments/:id/void') @Permissions('finance.write')
  voidPayment(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.voidPayment(req.user.company_id, req.user.sub, id, body); }

  // Por cobrar (D47)
  @Get('receivables') @Permissions('finance.read')
  receivables(@Req() req: any, @Query() q: unknown) { return this.service.receivables(req.user.company_id, q); }

  @Get('receivables/:id') @Permissions('finance.read')
  receivable(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.receivable(req.user.company_id, id); }

  @Post('receivables/:id/payments') @Permissions('finance.write')
  collect(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.collectReceivable(req.user.company_id, req.user.sub, id, body); }

  @Post('collections/:id/void') @Permissions('finance.write')
  voidCollection(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.voidCollection(req.user.company_id, req.user.sub, id, body); }

  @Get('expenses') @Permissions('finance.read')
  expenses(@Req() req: any, @Query() q: unknown) { return this.service.expenses(req.user.company_id, q); }

  @Post('expenses') @Permissions('finance.write')
  createExpense(@Req() req: any, @Body() body: unknown) { return this.service.createExpense(req.user.company_id, req.user.sub, body); }

  @Post('expenses/:id/void') @Permissions('finance.write')
  voidExpense(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.voidExpense(req.user.company_id, req.user.sub, id, body); }

  @Get('cost-centers') @Permissions('finance.read')
  costCenters(@Req() req: any) { return this.service.costCenters(req.user.company_id); }

  @Post('cost-centers') @Permissions('finance.write')
  createCostCenter(@Req() req: any, @Body() body: unknown) { return this.service.saveCostCenter(req.user.company_id, null, body); }

  @Patch('cost-centers/:id') @Permissions('finance.write')
  updateCostCenter(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.saveCostCenter(req.user.company_id, id, body); }
}
