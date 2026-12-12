import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { SriElectronicService } from './sri-electronic.service';
import { SriDocumentsService } from './sri-documents.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string } };

@Controller('api/sri')
export class SriElectronicController {
  constructor(private readonly service: SriElectronicService) {}

  @Get('config')
  @Permissions('sri.read')
  getConfig(@Req() req: AuthRequest) {
    return this.service.getConfig(req.user!.company_id);
  }

  @Patch('config')
  @Permissions('sri.manage')
  updateConfig(@Req() req: AuthRequest, @Body() body: any) {
    return this.service.updateConfig(req.user!.company_id, body);
  }

  @Post('certificate')
  @Permissions('sri.manage')
  uploadCertificate(@Req() req: AuthRequest, @Body() body: any) {
    return this.service.uploadCertificate(req.user!.company_id, body);
  }

  @Delete('certificate')
  @Permissions('sri.manage')
  removeCertificate(@Req() req: AuthRequest) {
    return this.service.removeCertificate(req.user!.company_id);
  }

  @Get('sequences')
  @Permissions('sri.read')
  sequences(@Req() req: AuthRequest) {
    return this.service.sequences(req.user!.company_id);
  }

  @Post('sequences')
  @Permissions('sri.manage')
  saveSequence(@Req() req: AuthRequest, @Body() body: any) {
    return this.service.saveSequence(req.user!.company_id, body);
  }

  @Get('documents')
  @Permissions('sri.read')
  documents(@Req() req: AuthRequest, @Query() query: any) {
    return this.service.listDocuments(req.user!.company_id, query);
  }

  @Post('sales/:saleId/emit')
  @Permissions('sri.manage')
  emitSale(@Req() req: AuthRequest, @Param('saleId') saleId: string, @Body() body: any) {
    return this.service.emitSale(req.user!.company_id, saleId, body?.send !== false);
  }

  @Post('returns/:returnId/emit')
  @Permissions('sri.manage')
  emitReturn(@Req() req: AuthRequest, @Param('returnId') returnId: string, @Body() body: any) {
    return this.service.emitReturn(req.user!.company_id, returnId, body?.send !== false);
  }

  @Post('documents/:id/retry')
  @Permissions('sri.manage')
  retry(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.processDocument(req.user!.company_id, id, true);
  }

  @Get('documents/:id/xml')
  @Permissions('sri.read')
  getXml(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.getXml(req.user!.company_id, id);
  }

  @Get('documents/:id/ride')
  @Permissions('sri.read')
  getRide(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.getRide(req.user!.company_id, id);
  }

  // ─── Contingencia (D76) ───
  @Get('contingency')
  @Permissions('sri.read')
  contingency(@Req() req: AuthRequest) {
    return this.service.contingency(req.user!.company_id);
  }
}

/** Retenciones, liquidaciones de compra, notas de débito y guías de remisión (D76). */
@Controller('api/sri')
export class SriDocumentsController {
  constructor(private readonly docs: SriDocumentsService) {}

  @Get('withholdings') @Permissions('sri.read')
  withholdings(@Req() req: AuthRequest) {
    return this.docs.listWithholdings(req.user!.company_id);
  }

  @Get('withholdings/options') @Permissions('sri.read')
  withholdingOptions(@Req() req: AuthRequest) {
    return this.docs.withholdingOptions(req.user!.company_id);
  }

  @Post('withholdings') @Permissions('sri.manage')
  createWithholding(@Req() req: AuthRequest, @Body() body: any) {
    return this.docs.createWithholding(req.user!.company_id, req.user!.sub, body);
  }

  @Post('withholdings/:id/void') @Permissions('sri.manage')
  voidWithholding(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.docs.voidWithholding(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('customer-withholdings') @Permissions('sri.read')
  customerWithholdings(@Req() req: AuthRequest) {
    return this.docs.listCustomerWithholdings(req.user!.company_id);
  }

  @Get('customer-withholdings/options') @Permissions('sri.read')
  customerWithholdingOptions(@Req() req: AuthRequest) {
    return this.docs.customerWithholdingOptions(req.user!.company_id);
  }

  @Post('customer-withholdings') @Permissions('sri.manage')
  createCustomerWithholding(@Req() req: AuthRequest, @Body() body: any) {
    return this.docs.createCustomerWithholding(req.user!.company_id, req.user!.sub, body);
  }

  @Post('customer-withholdings/:id/void') @Permissions('sri.manage')
  voidCustomerWithholding(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.docs.voidCustomerWithholding(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('settlements') @Permissions('sri.read')
  settlements(@Req() req: AuthRequest) {
    return this.docs.listSettlements(req.user!.company_id);
  }

  @Post('settlements') @Permissions('sri.manage')
  createSettlement(@Req() req: AuthRequest, @Body() body: any) {
    return this.docs.createSettlement(req.user!.company_id, req.user!.sub, body);
  }

  @Post('settlements/:id/void') @Permissions('sri.manage')
  voidSettlement(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.docs.voidSettlement(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('debit-notes') @Permissions('sri.read')
  debitNotes(@Req() req: AuthRequest) {
    return this.docs.listDebitNotes(req.user!.company_id);
  }

  @Get('debit-notes/options') @Permissions('sri.read')
  debitNoteOptions(@Req() req: AuthRequest) {
    return this.docs.debitNoteOptions(req.user!.company_id);
  }

  @Post('debit-notes') @Permissions('sri.manage')
  createDebitNote(@Req() req: AuthRequest, @Body() body: any) {
    return this.docs.createDebitNote(req.user!.company_id, req.user!.sub, body);
  }

  @Post('debit-notes/:id/void') @Permissions('sri.manage')
  voidDebitNote(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.docs.voidDebitNote(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('guides') @Permissions('sri.read')
  guides(@Req() req: AuthRequest) {
    return this.docs.listGuides(req.user!.company_id);
  }

  @Get('guides/from-sale/:saleId') @Permissions('sri.read')
  guideFromSale(@Req() req: AuthRequest, @Param('saleId', ParseUUIDPipe) saleId: string) {
    return this.docs.guideFromSale(req.user!.company_id, saleId);
  }

  @Post('guides') @Permissions('sri.manage')
  createGuide(@Req() req: AuthRequest, @Body() body: any) {
    return this.docs.createGuide(req.user!.company_id, req.user!.sub, body);
  }

  @Post('guides/:id/void') @Permissions('sri.manage')
  voidGuide(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.docs.voidGuide(req.user!.company_id, req.user!.sub, id);
  }
}
