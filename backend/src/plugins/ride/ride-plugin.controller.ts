import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Permissions } from '../../auth/permissions.decorator';
import { RidePluginService } from './ride-plugin.service';

type AuthRequest = Request & { user?: { sub: string; company_id: string } };

@Controller('api/ext/ride-pdf')
export class RidePluginController {
  constructor(private readonly service: RidePluginService) {}

  @Get('documents/:id/pdf')
  @Permissions('sri.read')
  async downloadPdf(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const file = await this.service.getOrBuildPdf(
      req.user!.company_id,
      req.user!.sub,
      id,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="RIDE-${file.documentNumber}.pdf"`,
    );
    res.setHeader('X-Content-SHA256', file.sha256);
    res.send(file.pdfBuffer);
  }

  @Post('documents/:id/generate')
  @Permissions('sri.manage')
  async generateAndStore(@Req() req: AuthRequest, @Param('id') id: string) {
    const res = await this.service.generateAndStore(
      req.user!.company_id,
      req.user!.sub,
      id,
    );
    return {
      document_number: res.documentNumber,
      access_key: res.accessKey,
      pdf_size: res.pdfSize,
      pdf_sha256: res.sha256,
      generated_at: res.generatedAt,
    };
  }

  @Post('preview')
  @Permissions('sri.read')
  async preview(
    @Req() req: AuthRequest,
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const pdf = await this.service.renderPreview(
      req.user!.company_id,
      req.user!.sub,
      body,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="RIDE-preview.pdf"');
    res.send(pdf);
  }
}
