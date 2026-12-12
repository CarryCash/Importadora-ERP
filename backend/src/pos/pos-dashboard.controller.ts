import { Controller, Get, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosDashboardService } from './pos-dashboard.service';
import { PosService } from './pos.service';

type AuthRequest = Request & { user?: unknown };

/** Tablero del POS (D63). */
@Controller('api/pos/dashboard')
export class PosDashboardController {
  constructor(private readonly service: PosDashboardService) {}

  @Get() @Permissions('pos.reports')
  dashboard(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.dashboard(PosService.actor(req.user), query);
  }
}
