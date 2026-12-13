import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PrivacyService } from './privacy.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string } };

/** Protección de datos personales (LOPDP, D80). */
@Controller('api/privacy')
export class PrivacyController {
  constructor(private readonly service: PrivacyService) {}

  // El aviso lo leen también Clientes y la caja para mostrarlo al registrar a alguien.
  @Get('settings') @Permissions('customers.read')
  settings(@Req() req: AuthRequest) {
    return this.service.settings(req.user!.company_id);
  }

  @Put('settings') @Permissions('privacy.manage')
  saveSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveSettings(req.user!.company_id, req.user!.sub, body);
  }

  @Get('customers/:id') @Permissions('customers.read')
  customer(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.customerPrivacy(req.user!.company_id, id);
  }

  @Put('customers/:id/consent') @Permissions('customers.write')
  consent(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.saveConsent(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('customers/:id/export') @Permissions('privacy.manage')
  export(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.exportCustomer(req.user!.company_id, req.user!.sub, id);
  }

  @Post('customers/:id/anonymize') @Permissions('privacy.manage')
  anonymize(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.anonymize(req.user!.company_id, req.user!.sub, id, body);
  }

  @Get('requests') @Permissions('privacy.manage')
  requests(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.requests(req.user!.company_id, query);
  }

  @Post('requests') @Permissions('privacy.manage')
  createRequest(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createRequest(req.user!.company_id, req.user!.sub, body);
  }

  @Patch('requests/:id') @Permissions('privacy.manage')
  resolve(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.resolveRequest(req.user!.company_id, req.user!.sub, id, body);
  }
}
