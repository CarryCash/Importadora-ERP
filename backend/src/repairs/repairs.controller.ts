import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { BadRequestException } from '@nestjs/common';
import { renderRepairPdf, type RepairDoc } from './repair-pdf';
import { type Actor, RepairsService } from './repairs.service';

type AuthRequest = Request & { user?: { company_id: string; sub: string; branch_id?: string | null } };

/** Servicio técnico (D87, evidencia D88). */
@Controller('api/repairs')
export class RepairsController {
  constructor(private readonly service: RepairsService) {}

  private actor(req: AuthRequest): Actor {
    return { companyId: req.user!.company_id, userId: req.user!.sub, branchId: req.user!.branch_id ?? null };
  }

  @Get() @Permissions('repairs.read')
  list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.list(req.user!.company_id, query);
  }

  @Get('meta') @Permissions('repairs.read')
  meta(@Req() req: AuthRequest) {
    return this.service.meta(req.user!.company_id);
  }

  @Put('settings') @Permissions('repairs.manage')
  saveSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.saveSettings(this.actor(req), body);
  }

  @Get('customers') @Permissions('repairs.read')
  customers(@Req() req: AuthRequest, @Query('q') q: string) {
    return this.service.findCustomers(req.user!.company_id, q);
  }

  @Get('photos/:photoId') @Permissions('repairs.read')
  async photo(@Req() req: AuthRequest, @Param('photoId', ParseUUIDPipe) photoId: string, @Res() res: Response) {
    const p = await this.service.photo(req.user!.company_id, photoId);
    res.setHeader('Content-Type', p.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(p.data);
  }

  /** El PDF exacto que se envió al cliente. */
  @Get('documents/:documentId') @Permissions('repairs.read')
  async sentDocument(@Req() req: AuthRequest, @Param('documentId', ParseUUIDPipe) documentId: string, @Res() res: Response) {
    const d = await this.service.document(req.user!.company_id, documentId);
    const names: Record<string, string> = { intake: 'recepcion', report: 'informe', delivery: 'entrega' };
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${d.number}-${names[d.kind]}-v${d.version}.pdf"`);
    res.end(d.data);
  }

  @Post() @Permissions('repairs.manage')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(this.actor(req), body);
  }

  @Get(':id') @Permissions('repairs.read')
  detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(req.user!.company_id, id);
  }

  @Get(':id/pdf/:doc') @Permissions('repairs.read')
  async pdf(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('doc') kind: string, @Res() res: Response) {
    if (!['intake', 'report', 'delivery'].includes(kind)) throw new BadRequestException('Documento no válido.');
    const data = await this.service.forPdf(req.user!.company_id, id);
    if (kind === 'delivery' && !['delivered', 'returned'].includes(data.order.status)) throw new BadRequestException('El acta de entrega se genera al entregar el equipo.');
    const pdf = await renderRepairPdf(kind as RepairDoc, data);
    const names: Record<string, string> = { intake: 'recepcion', report: 'informe', delivery: 'entrega' };
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${data.order.number}-${names[kind]}.pdf"`);
    res.end(pdf);
  }

  @Patch(':id') @Permissions('repairs.manage')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.update(this.actor(req), id, body);
  }

  @Post(':id/findings') @Permissions('repairs.manage')
  addFinding(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.addFinding(this.actor(req), id, body);
  }

  @Post(':id/findings/:findingId/photos') @Permissions('repairs.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 6 * 1024 * 1024 } }))
  addPhoto(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('findingId', ParseUUIDPipe) findingId: string, @UploadedFile() file: any) {
    return this.service.addPhoto(this.actor(req), id, findingId, file);
  }

  /** Aviso al cliente: guarda el documento enviado (versión y huella) y quién, cuándo y a qué número. */
  @Post(':id/notices') @Permissions('repairs.manage')
  notify(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.notify(this.actor(req), id, body);
  }

  @Post(':id/notices/:noticeId/confirm') @Permissions('repairs.manage')
  confirmNotice(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('noticeId', ParseUUIDPipe) noticeId: string, @Body() body: unknown) {
    return this.service.confirmNotice(this.actor(req), id, noticeId, body);
  }

  /** Captura del chat o de la llamada como evidencia del aviso. */
  @Post(':id/notices/:noticeId/photos') @Permissions('repairs.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 6 * 1024 * 1024 } }))
  noticePhoto(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('noticeId', ParseUUIDPipe) noticeId: string, @UploadedFile() file: any) {
    return this.service.addPhoto(this.actor(req), id, noticeId, file, 'notice');
  }

  @Post(':id/status') @Permissions('repairs.manage')
  status(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.setStatus(this.actor(req), id, body);
  }

  @Post(':id/approval') @Permissions('repairs.manage')
  approval(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.approval(this.actor(req), id, body);
  }

  @Post(':id/intake-review') @Permissions('repairs.manage')
  reviewIntake(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.reviewIntake(this.actor(req), id, body);
  }

  @Post(':id/deliver') @Permissions('repairs.manage')
  deliver(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.deliver(this.actor(req), id, body);
  }
}
