import { Injectable, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { SalesRepository } from './sales.repository';
import { SriElectronicService } from '../sri/sri-electronic.service';

@Injectable()
export class SalesService {
  constructor(
    private readonly repository: SalesRepository,
    @Optional() private readonly sri?: SriElectronicService,
  ) {}

  /** Pedido / cotización → venta y, si se pide, su factura electrónica (D76). */
  async createFromQuote(ctx: { company_id: string; branch_id: string | null; user_id: string; user_roles: string[] }, quoteId: string, body: any) {
    if (!/^[0-9a-f-]{36}$/i.test(quoteId)) throw new BadRequestException('Cotización no válida.');
    const sale = await this.repository.createFromQuote(ctx, quoteId, body);
    let invoice: any = null;
    let invoice_error: string | null = null;
    if (body?.emit_invoice !== false && this.sri) {
      try {
        invoice = await this.sri.emitSale(ctx.company_id, sale.sale_id, body?.send !== false);
      } catch (e) {
        invoice_error = (e as Error).message;
      }
    }
    return { ...sale, invoice, invoice_error };
  }

  async create(dto: any) {
    return this.repository.createTransaction(dto);
  }

  async findAll(companyId:string,branchId?:string|null) {
    return this.repository.findAll(companyId,branchId);
  }

  async findOne(companyId:string,id: string,branchId?:string|null) {
    return this.repository.findById(companyId,id,branchId);
  }

  async addPayment(companyId:string,saleId: string, dto: any,branchId?:string|null) {
    if (!dto.method || !dto.amount) {
      throw new BadRequestException('Se requiere método y monto de pago.');
    }
    return this.repository.addPayment(companyId,saleId, dto,branchId);
  }

  async cancel(companyId:string,id: string,branchId?:string|null) {
    return this.repository.cancel(companyId,id,branchId);
  }

  async getSummary(companyId:string,branchId?:string|null) {
    return this.repository.getSummary(companyId,branchId);
  }
}
