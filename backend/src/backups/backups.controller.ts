import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { BackupsService } from './backups.service';

/** Configuración → Copias y nube (D86). Copia toda la base: solo el administrador. */
@Controller('api/backups')
@UseGuards(RolesGuard)
@Roles('admin', 'erp_admin')
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  @Get() @Permissions('settings.manage')
  status() {
    return this.backups.status();
  }

  @Put('config') @Permissions('settings.manage')
  saveConfig(@Body() body: any) {
    return this.backups.saveConfig({ enabled: body?.enabled, time: body?.time, keep: body?.keep });
  }

  @Post() @HttpCode(200) @Permissions('settings.manage')
  create() {
    return this.backups.create('manual');
  }

  @Get(':name/download') @Permissions('settings.manage')
  async download(@Param('name') name: string, @Res() res: Response) {
    const stream = await this.backups.openForDownload(name);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    stream.pipe(res);
  }

  @Post(':name/restore') @HttpCode(200) @Permissions('settings.manage')
  restore(@Param('name') name: string, @Body() body: any) {
    return this.backups.restore(name, body?.confirm);
  }

  @Delete(':name') @Permissions('settings.manage')
  remove(@Param('name') name: string) {
    return this.backups.remove(name);
  }
}
