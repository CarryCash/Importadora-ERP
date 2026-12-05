import { Injectable } from '@nestjs/common';
import { ImportsRepository } from './imports.repository';

@Injectable()
export class ImportsService {
  constructor(private readonly repository: ImportsRepository) {}
  
  async create(dto: any,companyId:string,userId:string) {
    return this.repository.createTransaction(dto,companyId,userId);
  }

  async previewLiquidation(companyId: string, dto: any) {
    return this.repository.previewLiquidation(companyId, dto);
  }

  async updateLiquidation(companyId: string, id: string, dto: any) {
    return this.repository.updateLiquidation(companyId, id, dto);
  }

  async taxParameters(companyId: string, date?: string) {
    return this.repository.taxParameters(companyId, date || null);
  }

  async findAll(companyId: string) {
    return this.repository.findAll(companyId);
  }




  async findOne(companyId: string, id: string) {
    return this.repository.getImportDetail(companyId, id);
  }


}
