import { Injectable } from '@nestjs/common';
import { ReturnsRepository } from './returns.repository';

@Injectable()
export class ReturnsService {
  constructor(private readonly repository: ReturnsRepository) {}

  async findAll(companyId:string) {
    return this.repository.findAll(companyId);
  }
}
