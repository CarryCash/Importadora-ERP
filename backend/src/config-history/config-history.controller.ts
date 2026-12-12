import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { ConfigHistoryService } from './config-history.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string } };

/** Configuración → Historial de cambios (D79). */
@Controller('api/config-history')
export class ConfigHistoryController {
  constructor(private readonly service: ConfigHistoryService) {}

  @Get() @Permissions('settings.history')
  list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.list(req.user!.company_id, query);
  }
}
