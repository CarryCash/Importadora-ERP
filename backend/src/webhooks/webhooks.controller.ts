import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { WebhooksService } from './webhooks.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string } };

/** Configuración → Integraciones (D81): webhooks hacia otros sistemas. */
@Controller('api/webhooks')
export class WebhooksController {
  constructor(private readonly service: WebhooksService) {}

  @Get() @Permissions('integrations.manage')
  list(@Req() req: AuthRequest) {
    return this.service.list(req.user!.company_id);
  }

  @Post() @Permissions('integrations.manage')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(req.user!.company_id, req.user!.sub, body);
  }

  @Get('deliveries') @Permissions('integrations.manage')
  deliveries(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.deliveries(req.user!.company_id, query);
  }

  @Get('deliveries/:id') @Permissions('integrations.manage')
  delivery(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.delivery(req.user!.company_id, id);
  }

  @Post('deliveries/:id/retry') @Permissions('integrations.manage')
  retry(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.retry(req.user!.company_id, req.user!.sub, id);
  }

  @Patch(':id') @Permissions('integrations.manage')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.update(req.user!.company_id, req.user!.sub, id, body);
  }

  @Delete(':id') @Permissions('integrations.manage')
  remove(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(req.user!.company_id, req.user!.sub, id);
  }

  @Post(':id/secret') @Permissions('integrations.manage')
  rotate(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.rotateSecret(req.user!.company_id, req.user!.sub, id);
  }

  @Post(':id/test') @Permissions('integrations.manage')
  test(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.test(req.user!.company_id, req.user!.sub, id);
  }
}
