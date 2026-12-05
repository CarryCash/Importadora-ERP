import { Controller, Get, Post, Body, Param, ParseUUIDPipe, Patch, Put, Query, Req } from '@nestjs/common';
import { ImportsService } from './imports.service';
import { Permissions } from '../auth/permissions.decorator';

@Controller('api/imports')
export class ImportsController {
  constructor(private readonly importsService: ImportsService) {}

  @Post()
  @Permissions('imports.write')
  create(@Body() dto: any,@Req() req:any) {
    return this.importsService.create(dto,req.user.company_id,req.user.sub);
  }

  /** Calcula la liquidación (costo por línea) sin guardar nada. */
  @Post('liquidation/preview')
  @Permissions('imports.write')
  previewLiquidation(@Body() dto: any, @Req() req: any) {
    return this.importsService.previewLiquidation(req.user.company_id, dto);
  }

  /** Tasas tributarias vigentes (FODINFA, ISD, IVA de importación) a una fecha. */
  @Get('tax-parameters')
  @Permissions('imports.read')
  taxParameters(@Req() req: any, @Query('date') date?: string) {
    return this.importsService.taxParameters(req.user.company_id, date);
  }

  @Put(':id/liquidation')
  @Permissions('imports.write')
  updateLiquidation(@Param('id', ParseUUIDPipe) id: string, @Body() dto: any, @Req() req: any) {
    return this.importsService.updateLiquidation(req.user.company_id, id, dto);
  }

  @Get()
  @Permissions('imports.read')
  findAll(@Req() req: any) {
    return this.importsService.findAll(req.user.company_id);
  }

  @Get(':id')
  @Permissions('imports.read')
  findOne(@Param('id') id: string, @Req() req: any) {
    return this.importsService.findOne(req.user.company_id, id);
  }
}
