import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from './public.decorator';
import { FirstAdminService } from './first-admin.service';

/** D85: alta del primer administrador desde la pantalla de login (solo con el sistema vacío). */
@Controller('api/setup/first-admin')
export class FirstAdminController {
  constructor(private readonly service: FirstAdminService) {}

  @Public()
  @Get()
  status() {
    return this.service.needed();
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post()
  create(@Body() body: any, @Req() request: Request) {
    return this.service.create(body, { ip: request.ip, userAgent: request.headers['user-agent'] });
  }
}
