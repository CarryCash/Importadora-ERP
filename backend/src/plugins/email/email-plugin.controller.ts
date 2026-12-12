import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../../auth/permissions.decorator';
import { EmailPluginService } from './email-plugin.service';

type AuthRequest = Request & { user?: { sub: string; company_id: string } };

@Controller('api/ext/sri-email')
export class EmailPluginController {
  constructor(private readonly service: EmailPluginService) {}

  @Get('deliveries')
  @Permissions('sri.read')
  listDeliveries(
    @Req() req: AuthRequest,
    @Query('document_id') documentId?: string,
  ) {
    return this.service.listDeliveries(
      req.user!.company_id,
      req.user!.sub,
      documentId,
    );
  }

  @Post('documents/:id/send')
  @Permissions('sri.manage')
  sendDocument(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: { recipient_email?: string },
  ) {
    return this.service.sendDocument(
      req.user!.company_id,
      req.user!.sub,
      id,
      typeof body?.recipient_email === 'string'
        ? body.recipient_email
        : undefined,
    );
  }

  @Post('deliveries/:id/retry')
  @Permissions('sri.manage')
  retryDelivery(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.retryDelivery(req.user!.company_id, req.user!.sub, id);
  }

  @Post('test')
  @Permissions('sri.manage')
  sendTest(@Req() req: AuthRequest, @Body() body: { to?: string }) {
    return this.service.sendTestEmail(
      req.user!.company_id,
      req.user!.sub,
      typeof body?.to === 'string' ? body.to : '',
    );
  }
}
