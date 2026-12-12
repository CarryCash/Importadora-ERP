import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { PluginsService } from './plugins.service';

type AuthRequest = Request & { user?: { sub: string; company_id: string } };

@Controller('api/plugins')
export class PluginsController {
  constructor(private readonly service: PluginsService) {}

  @Get()
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.read')
  overview(@Req() req: AuthRequest) {
    return this.service.overview(req.user!.company_id);
  }

  @Get('submissions')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.read')
  submissions(@Req() req: AuthRequest) {
    return this.service.listSubmissions(req.user!.company_id);
  }

  @Post('submit')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  submitPackage(
    @Req() req: AuthRequest,
    @Body()
    body: {
      file_name?: unknown;
      content_base64?: unknown;
      content_text?: unknown;
    },
  ) {
    return this.service.submitPackage(
      req.user!.company_id,
      req.user!.sub,
      body,
    );
  }

  @Delete('submissions/:id')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  deleteSubmission(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.deleteSubmission(req.user!.company_id, id);
  }

  @Get(':key')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.read')
  detail(@Req() req: AuthRequest, @Param('key') key: string) {
    return this.service.detail(req.user!.company_id, key);
  }

  @Post(':key/install')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  install(
    @Req() req: AuthRequest,
    @Param('key') key: string,
    @Body() body: { accepted_permissions?: unknown },
  ) {
    return this.service.install(
      req.user!.company_id,
      req.user!.sub,
      key,
      body?.accepted_permissions,
    );
  }

  @Post(':key/activate')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  activate(@Req() req: AuthRequest, @Param('key') key: string) {
    return this.service.activate(req.user!.company_id, req.user!.sub, key);
  }

  @Post(':key/deactivate')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  deactivate(@Req() req: AuthRequest, @Param('key') key: string) {
    return this.service.deactivate(req.user!.company_id, req.user!.sub, key);
  }

  @Patch(':key/config')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  updateConfig(
    @Req() req: AuthRequest,
    @Param('key') key: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.service.updateConfig(
      req.user!.company_id,
      req.user!.sub,
      key,
      body,
    );
  }

  @Delete(':key')
  @UseGuards(RolesGuard)
  @Roles('admin', 'erp_admin')
  @Permissions('plugins.manage')
  uninstall(
    @Req() req: AuthRequest,
    @Param('key') key: string,
    @Query('confirm') confirm?: string,
    @Body() body?: { confirm?: unknown },
  ) {
    const confirmed = confirm === 'true' || body?.confirm === true;
    return this.service.uninstall(
      req.user!.company_id,
      req.user!.sub,
      key,
      confirmed,
    );
  }
}
