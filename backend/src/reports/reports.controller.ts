import { Controller, Get, Query, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { ReportsService } from './reports.service';

/** Reportes (D46): «Ver reportes» y, en cada sección, el permiso del área. Sin roles fijos. */
@Controller('api/reports')
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Get('access') @Permissions('reports.read')
  async access(@Req() req: any) {
    return { sections: await this.service.access(req.user.company_id, req.user.sub), filters: await this.service.filters(req.user.company_id) };
  }

  @Get('sales') @Permissions('reports.read')
  async sales(@Req() req: any, @Query() q: unknown) {
    await this.service.assertSection(req.user.company_id, req.user.sub, 'sales');
    return this.service.sales(req.user.company_id, q);
  }

  @Get('inventory') @Permissions('reports.read')
  async inventory(@Req() req: any, @Query() q: unknown) {
    await this.service.assertSection(req.user.company_id, req.user.sub, 'inventory');
    return this.service.inventory(req.user.company_id, q);
  }

  @Get('purchases') @Permissions('reports.read')
  async purchases(@Req() req: any, @Query() q: unknown) {
    await this.service.assertSection(req.user.company_id, req.user.sub, 'purchases');
    return this.service.purchases(req.user.company_id, q);
  }

  @Get('accounts') @Permissions('reports.read')
  async accounts(@Req() req: any) {
    await this.service.assertSection(req.user.company_id, req.user.sub, 'accounts');
    return this.service.accounts(req.user.company_id);
  }
}
