import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PosService } from './pos.service';
import { PosTreasuryService } from './pos-treasury.service';

type AuthRequest = Request & { user?: unknown };

/** Comprobantes adjuntos y anticipos de clientes en la caja (D52). */
@Controller('api/pos')
export class PosTreasuryController {
  constructor(private readonly service: PosTreasuryService) {}

  private actor(req: AuthRequest) {
    return PosService.actor(req.user);
  }

  @Post('attachments') @Permissions('pos.access')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  upload(@Req() req: AuthRequest, @UploadedFile() file: any) {
    return this.service.upload(this.actor(req), file);
  }

  @Get('attachments/:id') @Permissions('pos.access')
  async attachment(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const file = await this.service.attachment(this.actor(req), id);
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.file_name)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.data);
  }

  @Post('advances') @Permissions('pos.access')
  createAdvance(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createAdvance(this.actor(req), body);
  }

  @Get('advances/:id') @Permissions('pos.access')
  advance(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.advanceReceipt(this.actor(req), id);
  }
}
