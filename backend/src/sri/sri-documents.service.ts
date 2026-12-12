import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database/database.service';
import { refreshPayable, upsertPayable, voidPayable } from '../finance/payables';
import { nextPaymentNumber, refreshReceivable } from '../finance/receivables';
import { ivaRateAt, todayEcuador, withholdingCodesAt } from '../tax/tax-catalogs.controller';
import { SriElectronicService, type SourceContext } from './sri-electronic.service';
import {
  buildDebitNoteXml,
  buildDeliveryGuideXml,
  buildPurchaseSettlementXml,
  buildWithholdingXml,
  type SriLineInput,
} from './xml-builder';

/*
 * Comprobantes electrónicos adicionales (D76):
 *   07 Retención emitida a un proveedor   → baja la deuda (abono «retención») y queda como impuesto por pagar.
 *      Retención recibida de un cliente   → baja su deuda y queda como crédito tributario (no se emite: se registra).
 *   03 Liquidación de compra              → a quien no da factura; crea la cuenta por pagar.
 *   05 Nota de débito                     → cargo adicional sobre una factura autorizada; crea una cuenta por cobrar.
 *   06 Guía de remisión                   → traslado de mercadería (venta, transferencia o manual).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

function dateOr(v: unknown, fallback: string, label: string) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'string' || !DATE.test(v)) throw new BadRequestException(`${label}: fecha no válida (AAAA-MM-DD).`);
  return v;
}

/** Identificación de un proveedor, cliente o transportista: cédula (10), RUC (13) o pasaporte. */
function idType(identification: string, declared?: unknown) {
  const d = String(declared ?? '').toUpperCase();
  if (d === 'PASAPORTE' || d === 'FOREIGN' || d === 'PASSPORT') return 'PASAPORTE';
  if (/^\d{13}$/.test(identification)) return 'RUC';
  if (/^\d{10}$/.test(identification)) return 'CEDULA';
  if (/^[A-Z0-9-]{5,20}$/i.test(identification)) return 'PASAPORTE';
  throw new BadRequestException('La identificación debe ser cédula (10 dígitos), RUC (13) o pasaporte.');
}

/** Tarifa de IVA más cercana a la proporción impuesto / base (para el documento sustento de la retención). */
function nearestIvaRate(base: number, tax: number) {
  if (base <= 0 || tax <= 0) return 0;
  const ratio = (tax / base) * 100;
  return [5, 8, 12, 13, 14, 15].reduce((best, r) => (Math.abs(r - ratio) < Math.abs(best - ratio) ? r : best), 15);
}

@Injectable()
export class SriDocumentsService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly sri: SriElectronicService,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  onModuleInit() {
    this.sri.registerSource('withholding', (c, co, id) => this.prepareWithholding(c, co, id));
    this.sri.registerSource('purchase_settlement', (c, co, id) => this.prepareSettlement(c, co, id));
    this.sri.registerSource('debit_note', (c, co, id) => this.prepareDebitNote(c, co, id));
    this.sri.registerSource('delivery_guide', (c, co, id) => this.prepareGuide(c, co, id));
  }

  private async tx<T>(fn: (client: any) => Promise<T>): Promise<T> {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  private async audit(companyId: string, userId: string, action: string, resource: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)`,
      [companyId, userId, action, resource, id, JSON.stringify(changes ?? {})],
    );
  }

  /** Emite al SRI sin deshacer el documento si el SRI falla (queda en contingencia y se reintenta). */
  private async emit(companyId: string, type: 'withholding' | 'purchase_settlement' | 'debit_note' | 'delivery_guide', id: string, send: boolean) {
    try {
      return { sri_document: await this.sri.emitSource(companyId, type, id, send), sri_error: null };
    } catch (e) {
      return { sri_document: null, sri_error: (e as Error).message };
    }
  }

  private async branchId(client: any, companyId: string, branchId?: unknown) {
    const row = (
      await client.query(
        `SELECT id, address FROM branches WHERE company_id = $1 AND is_active AND ($2::uuid IS NULL OR id = $2)
         ORDER BY (code = 'MATRIZ') DESC, created_at LIMIT 1`,
        [companyId, typeof branchId === 'string' && UUID.test(branchId) ? branchId : null],
      )
    ).rows[0];
    if (!row) throw new BadRequestException('No hay una sucursal activa.');
    return row as { id: string; address: string | null };
  }

  /** Proveedor elegido o escrito a mano. */
  private async party(client: any, companyId: string, body: any) {
    if (body?.supplier_id) {
      if (!UUID.test(String(body.supplier_id))) throw new BadRequestException('Proveedor no válido.');
      const s = (
        await client.query(
          `SELECT id, COALESCE(NULLIF(legal_name, ''), name) name, tax_id, tax_id_type, email, national_profile->>'address' address
           FROM suppliers WHERE id = $1 AND company_id = $2`,
          [body.supplier_id, companyId],
        )
      ).rows[0];
      if (!s) throw new NotFoundException('Proveedor no encontrado.');
      const identification = text(body?.supplier_identification || s.tax_id, 20);
      if (!identification) throw new BadRequestException(`El proveedor ${s.name} no tiene RUC o cédula: complétalo en Proveedores.`);
      return { supplierId: s.id as string, name: s.name as string, identification, idType: idType(identification, s.tax_id_type), address: s.address as string | null, email: s.email as string | null };
    }
    const name = text(body?.supplier_name, 200);
    const identification = text(body?.supplier_identification, 20);
    if (!name || !identification) throw new BadRequestException('Elige el proveedor o escribe su nombre e identificación.');
    return {
      supplierId: null,
      name,
      identification,
      idType: idType(identification, body?.supplier_id_type),
      address: text(body?.supplier_address, 300) || null,
      email: text(body?.supplier_email, 150) || null,
    };
  }

  private async docStatus(type: string, ids: string[]) {
    if (!ids.length) return new Map<string, any>();
    const rows = (
      await this.db.query(
        `SELECT id, source_id, document_number, access_key, status, sri_messages FROM sri_documents WHERE source_type = $1 AND source_id = ANY($2::uuid[])`,
        [type, ids],
      )
    ).rows;
    return new Map(rows.map((r) => [r.source_id, r]));
  }

  // ═══ Retenciones emitidas (07) ═════════════════════════════════════════════

  async withholdingOptions(companyId: string) {
    const [payables, codes] = await Promise.all([
      this.db.query(
        `SELECT p.id, p.supplier_id, COALESCE(p.supplier_name, s.name) supplier_name, s.tax_id supplier_identification,
                p.document_number, p.document_date::text document_date, p.subtotal::float subtotal, p.tax::float tax, p.total::float total,
                (p.total - p.paid_amount)::float balance, p.source_type,
                EXISTS (SELECT 1 FROM withholdings w WHERE w.payable_id = p.id AND w.status = 'issued') withheld
         FROM payables p LEFT JOIN suppliers s ON s.id = p.supplier_id
         WHERE p.company_id = $1 AND p.status IN ('open', 'partial') AND p.source_type IN ('purchase', 'expense', 'import_cost', 'purchase_settlement')
         ORDER BY p.document_date DESC LIMIT 200`,
        [companyId],
      ),
      withholdingCodesAt(this.db, companyId, todayEcuador()),
    ]);
    return { payables: payables.rows, codes };
  }

  async listWithholdings(companyId: string) {
    const rows = (
      await this.db.query(
        `SELECT w.id, w.supplier_name, w.supplier_identification, w.support_doc_number, w.support_issue_date::text support_issue_date,
                w.issue_date::text issue_date, w.fiscal_period, w.total_withheld::float total_withheld, w.status, w.void_reason,
                w.payable_id, (SELECT json_agg(json_build_object('tax_kind', l.tax_kind, 'code', l.code, 'name', l.name, 'base', l.base::float, 'rate', l.rate::float, 'amount', l.amount::float))
                               FROM withholding_lines l WHERE l.withholding_id = w.id) lines
         FROM withholdings w WHERE w.company_id = $1 ORDER BY w.created_at DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
    const docs = await this.docStatus('withholding', rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, sri: docs.get(r.id) ?? null }));
  }

  async createWithholding(companyId: string, userId: string, body: any) {
    const issueDate = dateOr(body?.issue_date, todayEcuador(), 'Fecha de emisión');
    const warnings: string[] = [];
    const id = await this.tx(async (client) => {
      let payable: any = null;
      if (body?.payable_id) {
        if (!UUID.test(String(body.payable_id))) throw new BadRequestException('Cuenta por pagar no válida.');
        payable = (
          await client.query(
            `SELECT id, supplier_id, supplier_name, document_number, document_date::text document_date, subtotal::float subtotal, tax::float tax,
                    total::float total, (total - paid_amount)::float balance, status
             FROM payables WHERE id = $1 AND company_id = $2 FOR UPDATE`,
            [body.payable_id, companyId],
          )
        ).rows[0];
        if (!payable) throw new NotFoundException('Cuenta por pagar no encontrada.');
        if (!['open', 'partial'].includes(payable.status)) throw new ConflictException('Esa deuda ya está pagada o anulada.');
        const dup = (await client.query(`SELECT 1 FROM withholdings WHERE payable_id = $1 AND status = 'issued'`, [payable.id])).rowCount;
        if (dup) throw new ConflictException('Esa factura ya tiene una retención emitida. Anúlala si necesitas rehacerla.');
      }
      const party = await this.party(client, companyId, { ...body, supplier_id: body?.supplier_id || payable?.supplier_id, supplier_name: body?.supplier_name || payable?.supplier_name });
      const supportNumber = String(body?.support_doc_number || payable?.document_number || '').replace(/\D/g, '');
      if (!/^\d{15}$/.test(supportNumber)) throw new BadRequestException('Escribe el número de la factura del proveedor (001-001-000000123).');
      const supportDate = dateOr(body?.support_issue_date, payable?.document_date ?? issueDate, 'Fecha de la factura');
      if (supportDate > issueDate) throw new BadRequestException('La retención no puede ser anterior a la factura.');
      const subtotal = r2(body?.support_subtotal !== undefined ? num(body.support_subtotal) : num(payable?.subtotal));
      const tax = r2(body?.support_tax !== undefined ? num(body.support_tax) : num(payable?.tax));
      const total = r2(body?.support_total !== undefined ? num(body.support_total) : payable ? num(payable.total) : subtotal + tax);
      if (subtotal <= 0) throw new BadRequestException('La base de la factura debe ser mayor a cero.');
      const days = (Date.parse(issueDate) - Date.parse(supportDate)) / 86_400_000;
      if (days > 5) warnings.push('La retención se entrega dentro de los 5 días de recibida la factura (Reglamento LRTI): esta va fuera de plazo.');

      const codes = await withholdingCodesAt(client, companyId, issueDate);
      const reqLines: any[] = Array.isArray(body?.lines) ? body.lines : [];
      if (!reqLines.length) throw new BadRequestException('Agrega al menos un concepto de retención.');
      const lines = reqLines.map((l) => {
        const code = codes.find((c) => c.id === l?.code_id || (c.tax_kind === l?.tax_kind && c.code === String(l?.code ?? '')));
        if (!code) throw new BadRequestException('Un código de retención no existe o no está vigente en esa fecha.');
        const base = r2(l?.base !== undefined ? num(l.base) : code.tax_kind === 'iva' ? tax : subtotal);
        if (base < 0) throw new BadRequestException('La base de retención no puede ser negativa.');
        if (code.tax_kind === 'iva' && base > tax + 0.01) throw new BadRequestException(`La base de la retención de IVA (${base.toFixed(2)}) supera el IVA de la factura (${tax.toFixed(2)}).`);
        if (code.tax_kind === 'renta' && base > subtotal + 0.01) throw new BadRequestException(`La base de la retención en la fuente supera la base de la factura (${subtotal.toFixed(2)}).`);
        return { ...code, base, amount: r2((base * code.rate) / 100) };
      });
      const withheld = r2(lines.reduce((s, l) => s + l.amount, 0));
      if (payable && withheld > num(payable.balance) + 0.005) throw new ConflictException(`La retención ($${withheld.toFixed(2)}) supera el saldo de la deuda ($${num(payable.balance).toFixed(2)}).`);

      const branch = await this.branchId(client, companyId, body?.branch_id);
      const row = (
        await client.query(
          `INSERT INTO withholdings (company_id, branch_id, payable_id, supplier_id, supplier_name, supplier_id_type, supplier_identification, supplier_is_related,
             support_doc_type, support_doc_number, support_authorization, support_issue_date, support_subtotal, support_tax, support_total,
             fiscal_period, issue_date, total_withheld, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
          [companyId, branch.id, payable?.id ?? null, party.supplierId, party.name, party.idType, party.identification, body?.related === true,
           ['01', '02', '03', '04', '05', '41'].includes(String(body?.support_doc_type)) ? body.support_doc_type : '01', supportNumber,
           text(body?.support_authorization, 49) || null, supportDate, subtotal, tax, total,
           `${issueDate.slice(5, 7)}/${issueDate.slice(0, 4)}`, issueDate, withheld, userId],
        )
      ).rows[0];
      for (const l of lines) {
        await client.query(
          `INSERT INTO withholding_lines (withholding_id, tax_kind, code, name, base, rate, amount) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [row.id, l.tax_kind, l.code, l.name, l.base, l.rate, l.amount],
        );
      }
      if (payable && withheld > 0) {
        const pay = (
          await client.query(
            `INSERT INTO payable_payments (company_id, payable_id, payment_date, amount, method, reference, notes, created_by, withholding_id)
             VALUES ($1, $2, $3, $4, 'withholding', 'Retención', $5, $6, $7) RETURNING id`,
            [companyId, payable.id, issueDate, withheld, `Comprobante de retención ${party.name}`, userId, row.id],
          )
        ).rows[0];
        await refreshPayable(client, payable.id);
        await this.accounting?.recordPayablePayment(client, companyId, pay.id, userId);
      }
      return row.id as string;
    });
    await this.audit(companyId, userId, 'sri.withholding.create', 'withholdings', id, { payable_id: body?.payable_id ?? null });
    return { id, warnings, ...(await this.emit(companyId, 'withholding', id, body?.send !== false)) };
  }

  async voidWithholding(companyId: string, userId: string, id: string, body: any) {
    const reason = text(body?.reason, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula la retención.');
    const out = await this.tx(async (client) => {
      const w = (await client.query(`SELECT id, status FROM withholdings WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!w) throw new NotFoundException('Retención no encontrada.');
      if (w.status === 'void') throw new ConflictException('La retención ya está anulada.');
      await client.query(`UPDATE withholdings SET status = 'void', void_reason = $2 WHERE id = $1`, [id, reason]);
      const pays = (await client.query(`UPDATE payable_payments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE withholding_id = $1 AND voided_at IS NULL RETURNING id, payable_id`, [id, userId, reason])).rows;
      for (const p of pays) {
        await refreshPayable(client, p.payable_id);
        await this.accounting?.reverseSource(client, companyId, 'payable_payment', p.id, userId, reason);
      }
      const doc = (await client.query(`SELECT status FROM sri_documents WHERE source_type = 'withholding' AND source_id = $1`, [id])).rows[0];
      return { authorized: doc?.status === 'authorized' };
    });
    await this.audit(companyId, userId, 'sri.withholding.void', 'withholdings', id, { reason });
    return {
      success: true,
      note: out.authorized ? 'El comprobante ya estaba autorizado: solicita también su anulación en el portal del SRI (SRI en línea → Anulación de comprobantes).' : null,
    };
  }

  private async prepareWithholding(client: any, companyId: string, id: string): Promise<SourceContext> {
    const w = (await client.query(`SELECT * , issue_date::text issue_d, support_issue_date::text support_d FROM withholdings WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
    if (!w) throw new NotFoundException('Retención no encontrada.');
    if (w.status === 'void') throw new ConflictException('La retención está anulada.');
    const lines = (await client.query(`SELECT tax_kind, code, base::float base, rate::float rate, amount::float amount FROM withholding_lines WHERE withholding_id = $1`, [id])).rows;
    const { cfg, establishment, company } = await this.sri.companyTaxData(client, companyId, w.branch_id);
    const environment: '1' | '2' = cfg.environment === 'production' ? '2' : '1';
    return {
      docType: '07',
      branchId: w.branch_id,
      establishment,
      emissionPoint: '001',
      environment,
      issueDate: w.issue_d,
      companyRuc: company.ruc,
      invoiceId: null,
      customerIdentification: w.supplier_identification,
      customerName: w.supplier_name,
      total: r2(num(w.total_withheld)),
      buildXml: (n) =>
        buildWithholdingXml({
          environment,
          ...n,
          issueDate: w.issue_d,
          company,
          subject: { idType: w.supplier_id_type, idNumber: w.supplier_identification, name: w.supplier_name, related: w.supplier_is_related },
          fiscalPeriod: w.fiscal_period,
          support: {
            sustentoCode: '01',
            docType: w.support_doc_type,
            docNumber: w.support_doc_number,
            issueDate: w.support_d,
            authorization: w.support_authorization,
            subtotal: num(w.support_subtotal),
            total: num(w.support_total),
            taxRate: nearestIvaRate(num(w.support_subtotal), num(w.support_tax)),
            tax: num(w.support_tax),
            paymentCode: '20',
          },
          lines: lines.map((l: any) => ({ taxKind: l.tax_kind, code: l.code, base: l.base, rate: l.rate, amount: l.amount })),
        }),
    };
  }

  // ═══ Retenciones recibidas de clientes ═════════════════════════════════════

  async customerWithholdingOptions(companyId: string) {
    return (
      await this.db.query(
        `SELECT r.id, r.customer_id, COALESCE(NULLIF(c.business_name, ''), c.name) customer, c.identification_number,
                r.document_number, r.document_date::text document_date, r.total::float total, (r.total - r.paid_amount)::float balance,
                COALESCE(s.subtotal, 0)::float sale_subtotal, COALESCE(s.tax, 0)::float sale_tax
         FROM receivables r JOIN customers c ON c.id = r.customer_id LEFT JOIN sales s ON s.id = r.sale_id
         WHERE r.company_id = $1 AND r.status IN ('open', 'partial')
         ORDER BY r.document_date DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
  }

  async listCustomerWithholdings(companyId: string) {
    return (
      await this.db.query(
        `SELECT w.id, COALESCE(NULLIF(c.business_name, ''), c.name) customer, w.document_number, w.authorization_number,
                w.issue_date::text issue_date, w.renta_amount::float renta_amount, w.iva_amount::float iva_amount, w.total::float total,
                w.status, w.void_reason, w.lines, r.document_number receivable_document
         FROM customer_withholdings w JOIN customers c ON c.id = w.customer_id LEFT JOIN receivables r ON r.id = w.receivable_id
         WHERE w.company_id = $1 ORDER BY w.created_at DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
  }

  async createCustomerWithholding(companyId: string, userId: string, body: any) {
    const number = text(body?.document_number, 17);
    if (!/^\d{3}-\d{3}-\d{9}$/.test(number)) throw new BadRequestException('El número de la retención va como 001-001-000000123.');
    const authorization = String(body?.authorization_number ?? '').replace(/\D/g, '');
    if (authorization && ![10, 37, 49].includes(authorization.length)) throw new BadRequestException('La autorización tiene 10, 37 o 49 dígitos.');
    const issueDate = dateOr(body?.issue_date, todayEcuador(), 'Fecha de la retención');
    const reqLines: any[] = Array.isArray(body?.lines) ? body.lines : [];
    if (!reqLines.length) throw new BadRequestException('Agrega lo que te retuvieron (renta y/o IVA).');
    const lines = reqLines.map((l) => {
      const kind = l?.tax_kind === 'iva' ? 'iva' : 'renta';
      const base = r2(num(l?.base));
      const rate = num(l?.rate);
      const amount = l?.amount !== undefined ? r2(num(l.amount)) : r2((base * rate) / 100);
      if (base < 0 || rate < 0 || rate > 100 || amount <= 0) throw new BadRequestException('Revisa la base, el porcentaje y el valor retenido.');
      return { tax_kind: kind, code: text(l?.code, 6), base, rate, amount };
    });
    const renta = r2(lines.filter((l) => l.tax_kind === 'renta').reduce((s, l) => s + l.amount, 0));
    const iva = r2(lines.filter((l) => l.tax_kind === 'iva').reduce((s, l) => s + l.amount, 0));
    const total = r2(renta + iva);
    if (!UUID.test(String(body?.receivable_id ?? ''))) throw new BadRequestException('Elige la factura (cuenta por cobrar) a la que corresponde la retención.');

    const id = await this.tx(async (client) => {
      const rec = (
        await client.query(
          `SELECT id, customer_id, sale_id, document_number, (total - paid_amount)::float balance, status FROM receivables WHERE id = $1 AND company_id = $2 FOR UPDATE`,
          [body.receivable_id, companyId],
        )
      ).rows[0];
      if (!rec) throw new NotFoundException('Cuenta por cobrar no encontrada.');
      if (!['open', 'partial'].includes(rec.status)) throw new ConflictException('Esa deuda ya está cobrada o anulada.');
      if (total > rec.balance + 0.005) throw new ConflictException(`La retención ($${total.toFixed(2)}) supera el saldo de ${rec.document_number} ($${rec.balance.toFixed(2)}).`);
      let row: any;
      try {
        row = (
          await client.query(
            `INSERT INTO customer_withholdings (company_id, customer_id, receivable_id, sale_id, document_number, authorization_number, issue_date,
               renta_amount, iva_amount, total, lines, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12) RETURNING id`,
            [companyId, rec.customer_id, rec.id, rec.sale_id, number, authorization || null, issueDate, renta, iva, total, JSON.stringify(lines), userId],
          )
        ).rows[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ConflictException('Esa retención de este cliente ya está registrada.');
        throw e;
      }
      const paymentNumber = await nextPaymentNumber(client, companyId);
      const pay = (
        await client.query(
          `INSERT INTO receivable_payments (company_id, receivable_id, payment_number, payment_date, amount, method, reference, notes, created_by, customer_withholding_id)
           VALUES ($1, $2, $3, $4, $5, 'withholding', $6, 'Retención del cliente', $7, $8) RETURNING id`,
          [companyId, rec.id, paymentNumber, issueDate, total, number, userId, row.id],
        )
      ).rows[0];
      await refreshReceivable(client, rec.id);
      await this.accounting?.recordReceivablePayment(client, companyId, pay.id, userId);
      return row.id as string;
    });
    await this.audit(companyId, userId, 'sri.customer_withholding.create', 'customer_withholdings', id, { number, total });
    return { id, total };
  }

  async voidCustomerWithholding(companyId: string, userId: string, id: string, body: any) {
    const reason = text(body?.reason, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula.');
    await this.tx(async (client) => {
      const w = (await client.query(`SELECT id, status FROM customer_withholdings WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!w) throw new NotFoundException('Retención no encontrada.');
      if (w.status === 'void') throw new ConflictException('Ya está anulada.');
      await client.query(`UPDATE customer_withholdings SET status = 'void', void_reason = $2 WHERE id = $1`, [id, reason]);
      const pays = (await client.query(`UPDATE receivable_payments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE customer_withholding_id = $1 AND voided_at IS NULL RETURNING id, receivable_id`, [id, userId, reason])).rows;
      for (const p of pays) {
        await refreshReceivable(client, p.receivable_id);
        await this.accounting?.reverseSource(client, companyId, 'receivable_payment', p.id, userId, reason);
      }
    });
    await this.audit(companyId, userId, 'sri.customer_withholding.void', 'customer_withholdings', id, { reason });
    return { success: true };
  }

  // ═══ Liquidación de compra (03) ════════════════════════════════════════════

  async listSettlements(companyId: string) {
    const rows = (
      await this.db.query(
        `SELECT ps.id, ps.supplier_name, ps.supplier_identification, ps.issue_date::text issue_date, ps.kind, ps.lines,
                ps.subtotal::float subtotal, ps.tax::float tax, ps.total::float total, ps.status, ps.void_reason,
                p.status payable_status, (p.total - p.paid_amount)::float balance
         FROM purchase_settlements ps LEFT JOIN payables p ON p.source_type = 'purchase_settlement' AND p.source_id = ps.id
         WHERE ps.company_id = $1 ORDER BY ps.created_at DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
    const docs = await this.docStatus('purchase_settlement', rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, sri: docs.get(r.id) ?? null }));
  }

  private async pricedLines(client: any, reqLines: any[], date: string) {
    if (!Array.isArray(reqLines) || !reqLines.length) throw new BadRequestException('Agrega al menos una línea.');
    const out: Array<{ code: string; description: string; quantity: number; unit_price: number; discount: number; iva_code: string; iva_rate: number; subtotal: number; tax: number }> = [];
    for (const l of reqLines) {
      const description = text(l?.description, 300);
      const quantity = num(l?.quantity);
      const unitPrice = num(l?.unit_price);
      const discount = r2(num(l?.discount));
      const ivaCode = String(l?.iva_code ?? '0');
      if (!description) throw new BadRequestException('Cada línea necesita una descripción.');
      if (quantity <= 0 || unitPrice < 0 || discount < 0) throw new BadRequestException(`Revisa cantidad, precio y descuento de «${description}».`);
      const rate = await ivaRateAt(client, ivaCode, date);
      if (rate === null) throw new BadRequestException('Tarifa de IVA no válida.');
      const subtotal = r2(quantity * unitPrice - discount);
      if (subtotal < 0) throw new BadRequestException(`El descuento de «${description}» supera el valor.`);
      out.push({ code: text(l?.code, 25) || 'ITEM', description, quantity, unit_price: unitPrice, discount, iva_code: ivaCode, iva_rate: rate, subtotal, tax: r2((subtotal * rate) / 100) });
    }
    return out;
  }

  async createSettlement(companyId: string, userId: string, body: any) {
    const issueDate = dateOr(body?.issue_date, todayEcuador(), 'Fecha de emisión');
    const kind = body?.kind === 'inventory' ? 'inventory' : 'expense';
    const creditDays = Math.max(0, Math.min(365, Math.trunc(num(body?.credit_days))));
    const id = await this.tx(async (client) => {
      const party = await this.party(client, companyId, body);
      const lines = await this.pricedLines(client, body?.lines, issueDate);
      const subtotal = r2(lines.reduce((s, l) => s + l.subtotal, 0));
      const tax = r2(lines.reduce((s, l) => s + l.tax, 0));
      const total = r2(subtotal + tax);
      if (total <= 0) throw new BadRequestException('El total debe ser mayor a cero.');
      const branch = await this.branchId(client, companyId, body?.branch_id);
      const row = (
        await client.query(
          `INSERT INTO purchase_settlements (company_id, branch_id, supplier_id, supplier_name, supplier_id_type, supplier_identification, supplier_address,
             supplier_email, issue_date, kind, lines, subtotal, tax, total, payment_code, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16) RETURNING id`,
          [companyId, branch.id, party.supplierId, party.name, party.idType, party.identification, party.address, party.email, issueDate, kind,
           JSON.stringify(lines), subtotal, tax, total, /^\d{2}$/.test(String(body?.payment_code)) ? body.payment_code : '20', userId],
        )
      ).rows[0];
      const payableId = await upsertPayable(client, {
        companyId,
        supplierId: party.supplierId,
        supplierName: party.name,
        sourceType: 'purchase_settlement',
        sourceId: row.id,
        documentNumber: null,
        documentDate: issueDate,
        dueDate: creditDays ? new Date(Date.parse(issueDate) + creditDays * 86_400_000).toISOString().slice(0, 10) : issueDate,
        description: `Liquidación de compra · ${lines.map((l) => l.description).join(', ').slice(0, 200)}`,
        subtotal,
        tax,
        total,
        userId,
      });
      await this.accounting?.syncPayable(client, companyId, payableId, userId);
      return row.id as string;
    });
    await this.audit(companyId, userId, 'sri.settlement.create', 'purchase_settlements', id, {});
    const out = await this.emit(companyId, 'purchase_settlement', id, body?.send !== false);
    if (out.sri_document?.document_number) {
      await this.db.query(`UPDATE payables SET document_number = $2 WHERE source_type = 'purchase_settlement' AND source_id = $1`, [id, out.sri_document.document_number]);
    }
    return { id, ...out };
  }

  async voidSettlement(companyId: string, userId: string, id: string, body: any) {
    const reason = text(body?.reason, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula.');
    const authorized = await this.tx(async (client) => {
      const s = (await client.query(`SELECT id, status FROM purchase_settlements WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!s) throw new NotFoundException('Liquidación no encontrada.');
      if (s.status === 'void') throw new ConflictException('Ya está anulada.');
      await voidPayable(client, 'purchase_settlement', id, reason);
      await client.query(`UPDATE purchase_settlements SET status = 'void', void_reason = $2 WHERE id = $1`, [id, reason]);
      const p = (await client.query(`SELECT id FROM payables WHERE source_type = 'purchase_settlement' AND source_id = $1`, [id])).rows[0];
      if (p) await this.accounting?.syncPayable(client, companyId, p.id, userId);
      return (await client.query(`SELECT 1 FROM sri_documents WHERE source_type = 'purchase_settlement' AND source_id = $1 AND status = 'authorized'`, [id])).rowCount;
    });
    await this.audit(companyId, userId, 'sri.settlement.void', 'purchase_settlements', id, { reason });
    return { success: true, note: authorized ? 'Ya estaba autorizada: solicita también su anulación en el portal del SRI.' : null };
  }

  private async prepareSettlement(client: any, companyId: string, id: string): Promise<SourceContext> {
    const s = (await client.query(`SELECT *, issue_date::text issue_d FROM purchase_settlements WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
    if (!s) throw new NotFoundException('Liquidación no encontrada.');
    if (s.status === 'void') throw new ConflictException('La liquidación está anulada.');
    const { cfg, establishment, company } = await this.sri.companyTaxData(client, companyId, s.branch_id);
    const environment: '1' | '2' = cfg.environment === 'production' ? '2' : '1';
    const lines: SriLineInput[] = (s.lines as any[]).map((l) => ({
      code: l.code,
      description: l.description,
      quantity: num(l.quantity),
      unitPrice: num(l.unit_price),
      discount: num(l.discount),
      subtotal: num(l.subtotal),
      taxRate: num(l.iva_rate),
      taxAmount: num(l.tax),
    }));
    return {
      docType: '03',
      branchId: s.branch_id,
      establishment,
      emissionPoint: '001',
      environment,
      issueDate: s.issue_d,
      companyRuc: company.ruc,
      invoiceId: null,
      customerIdentification: s.supplier_identification,
      customerName: s.supplier_name,
      total: r2(num(s.total)),
      buildXml: (n) =>
        buildPurchaseSettlementXml({
          environment,
          ...n,
          issueDate: s.issue_d,
          company,
          supplier: { idType: s.supplier_id_type, idNumber: s.supplier_identification, name: s.supplier_name, address: s.supplier_address, email: s.supplier_email },
          lines,
          paymentCode: s.payment_code,
        }),
    };
  }

  // ═══ Nota de débito (05) ═══════════════════════════════════════════════════

  async debitNoteOptions(companyId: string) {
    return (
      await this.db.query(
        `SELECT s.id sale_id, s.sale_number, d.document_number, d.issue_date::text issue_date, d.total_amount::float total,
                COALESCE(NULLIF(c.business_name, ''), c.name) customer, c.identification_number
         FROM sri_documents d JOIN sales s ON s.id = d.source_id JOIN customers c ON c.id = s.customer_id
         WHERE d.company_id = $1 AND d.source_type = 'sale' AND d.status = 'authorized' AND s.status <> 'cancelled'
         ORDER BY d.issue_date DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
  }

  async listDebitNotes(companyId: string) {
    const rows = (
      await this.db.query(
        `SELECT dn.id, s.sale_number, COALESCE(NULLIF(c.business_name, ''), c.name) customer, dn.issue_date::text issue_date, dn.reasons,
                dn.subtotal::float subtotal, dn.tax::float tax, dn.total::float total, dn.status, dn.void_reason,
                r.status receivable_status, (r.total - r.paid_amount)::float balance
         FROM debit_notes dn JOIN sales s ON s.id = dn.sale_id JOIN customers c ON c.id = dn.customer_id
         LEFT JOIN receivables r ON r.debit_note_id = dn.id
         WHERE dn.company_id = $1 ORDER BY dn.created_at DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
    const docs = await this.docStatus('debit_note', rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, sri: docs.get(r.id) ?? null }));
  }

  async createDebitNote(companyId: string, userId: string, body: any) {
    if (!UUID.test(String(body?.sale_id ?? ''))) throw new BadRequestException('Elige la factura autorizada a la que se aplica el cargo.');
    const issueDate = dateOr(body?.issue_date, todayEcuador(), 'Fecha de emisión');
    const reqReasons: any[] = Array.isArray(body?.reasons) ? body.reasons : [];
    const reasons = reqReasons.map((r) => ({ reason: text(r?.reason, 300), amount: r2(num(r?.amount)) }));
    if (!reasons.length || reasons.some((r) => !r.reason || r.amount <= 0)) throw new BadRequestException('Escribe cada motivo (interés por mora, flete, recargo…) con su valor.');
    const ivaCode = String(body?.iva_code ?? '4');
    const dueDays = Math.max(0, Math.min(365, Math.trunc(num(body?.due_days))));
    const id = await this.tx(async (client) => {
      const sale = (
        await client.query(
          `SELECT s.id, s.branch_id, s.customer_id, s.sale_number, d.status doc_status
           FROM sales s LEFT JOIN sri_documents d ON d.source_type = 'sale' AND d.source_id = s.id
           WHERE s.id = $1 AND s.company_id = $2`,
          [body.sale_id, companyId],
        )
      ).rows[0];
      if (!sale) throw new NotFoundException('Venta no encontrada.');
      if (!sale.customer_id) throw new BadRequestException('La nota de débito se emite a un cliente identificado, no a consumidor final.');
      if (sale.doc_status !== 'authorized') throw new BadRequestException(`La factura de ${sale.sale_number} aún no está autorizada por el SRI.`);
      const rate = await ivaRateAt(client, ivaCode, issueDate);
      if (rate === null) throw new BadRequestException('Tarifa de IVA no válida.');
      const subtotal = r2(reasons.reduce((s, r) => s + r.amount, 0));
      const tax = r2((subtotal * rate) / 100);
      const total = r2(subtotal + tax);
      const row = (
        await client.query(
          `INSERT INTO debit_notes (company_id, branch_id, customer_id, sale_id, issue_date, iva_code, iva_rate, reasons, subtotal, tax, total, due_days, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13) RETURNING id`,
          [companyId, sale.branch_id, sale.customer_id, sale.id, issueDate, ivaCode, rate, JSON.stringify(reasons), subtotal, tax, total, dueDays, userId],
        )
      ).rows[0];
      await client.query(
        `INSERT INTO receivables (company_id, customer_id, sale_id, debit_note_id, document_number, document_date, due_date, total, created_by)
         VALUES ($1, $2, NULL, $3, $4, $5::date, $5::date + $6::int, $7, $8)`,
        [companyId, sale.customer_id, row.id, `ND ${sale.sale_number}`, issueDate, dueDays, total, userId],
      );
      await this.accounting?.recordDebitNote(client, companyId, row.id, userId);
      return row.id as string;
    });
    await this.audit(companyId, userId, 'sri.debit_note.create', 'debit_notes', id, { sale_id: body.sale_id });
    const out = await this.emit(companyId, 'debit_note', id, body?.send !== false);
    if (out.sri_document?.document_number) {
      await this.db.query(`UPDATE receivables SET document_number = $2 WHERE debit_note_id = $1`, [id, `ND ${out.sri_document.document_number}`]);
    }
    return { id, ...out };
  }

  async voidDebitNote(companyId: string, userId: string, id: string, body: any) {
    const reason = text(body?.reason, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula.');
    const authorized = await this.tx(async (client) => {
      const d = (await client.query(`SELECT id, status FROM debit_notes WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (!d) throw new NotFoundException('Nota de débito no encontrada.');
      if (d.status === 'void') throw new ConflictException('Ya está anulada.');
      const rec = (await client.query(`SELECT id, paid_amount FROM receivables WHERE debit_note_id = $1 FOR UPDATE`, [id])).rows[0];
      if (rec && num(rec.paid_amount) > 0) throw new ConflictException('El cliente ya abonó a esta nota de débito: anula primero los cobros en Finanzas.');
      if (rec) await client.query(`UPDATE receivables SET status = 'void', voided_at = now(), void_reason = $2, updated_at = now() WHERE id = $1`, [rec.id, reason]);
      await client.query(`UPDATE debit_notes SET status = 'void', void_reason = $2 WHERE id = $1`, [id, reason]);
      await this.accounting?.reverseSource(client, companyId, 'debit_note', id, userId, reason);
      return (await client.query(`SELECT 1 FROM sri_documents WHERE source_type = 'debit_note' AND source_id = $1 AND status = 'authorized'`, [id])).rowCount;
    });
    await this.audit(companyId, userId, 'sri.debit_note.void', 'debit_notes', id, { reason });
    return { success: true, note: authorized ? 'Ya estaba autorizada: solicita también su anulación en el portal del SRI.' : null };
  }

  private async prepareDebitNote(client: any, companyId: string, id: string): Promise<SourceContext> {
    const d = (
      await client.query(
        `SELECT dn.*, dn.issue_date::text issue_d, sd.document_number orig_number, sd.issue_date::text orig_date, sd.status orig_status,
                c.identification_type, c.identification_number, COALESCE(NULLIF(c.business_name, ''), c.name) buyer_name, c.email
         FROM debit_notes dn JOIN customers c ON c.id = dn.customer_id
         LEFT JOIN sri_documents sd ON sd.source_type = 'sale' AND sd.source_id = dn.sale_id
         WHERE dn.id = $1 AND dn.company_id = $2`,
        [id, companyId],
      )
    ).rows[0];
    if (!d) throw new NotFoundException('Nota de débito no encontrada.');
    if (d.status === 'void') throw new ConflictException('La nota de débito está anulada.');
    if (d.orig_status !== 'authorized') throw new BadRequestException('La factura modificada debe estar autorizada por el SRI.');
    const { cfg, establishment, company } = await this.sri.companyTaxData(client, companyId, d.branch_id);
    const environment: '1' | '2' = cfg.environment === 'production' ? '2' : '1';
    return {
      docType: '05',
      branchId: d.branch_id,
      establishment,
      emissionPoint: '001',
      environment,
      issueDate: d.issue_d,
      companyRuc: company.ruc,
      invoiceId: null,
      customerIdentification: d.identification_number,
      customerName: d.buyer_name,
      total: r2(num(d.total)),
      buildXml: (n) =>
        buildDebitNoteXml({
          environment,
          ...n,
          issueDate: d.issue_d,
          company,
          buyer: { idType: d.identification_type, idNumber: d.identification_number, name: d.buyer_name, email: d.email },
          modifiedDocNumber: d.orig_number,
          modifiedDocDate: d.orig_date,
          taxRate: num(d.iva_rate),
          reasons: (d.reasons as any[]).map((r) => ({ reason: r.reason, amount: num(r.amount) })),
          paymentCode: '20',
        }),
    };
  }

  // ═══ Guía de remisión (06) ═════════════════════════════════════════════════

  async listGuides(companyId: string) {
    const rows = (
      await this.db.query(
        `SELECT g.id, g.source_type, g.source_id, g.issue_date::text issue_date, g.carrier_name, g.plate, g.start_date::text start_date,
                g.end_date::text end_date, g.recipient_name, g.recipient_address, g.reason, g.items, g.status
         FROM delivery_guides g WHERE g.company_id = $1 ORDER BY g.created_at DESC LIMIT 200`,
        [companyId],
      )
    ).rows;
    const docs = await this.docStatus('delivery_guide', rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, sri: docs.get(r.id) ?? null }));
  }

  /** Datos para prellenar la guía desde una venta (cliente, productos y factura sustento). */
  async guideFromSale(companyId: string, saleId: string) {
    if (!UUID.test(saleId)) throw new BadRequestException('Venta no válida.');
    const sale = (
      await this.db.query(
        `SELECT s.id, s.sale_number, s.branch_id, b.address branch_address, c.identification_number, COALESCE(NULLIF(c.business_name, ''), c.name) customer,
                COALESCE(customer_address_text(ca), c.address) customer_address, d.document_number, d.authorization_number, d.issue_date::text doc_date, d.status doc_status
         FROM sales s JOIN branches b ON b.id = s.branch_id LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN customer_addresses ca ON ca.id = s.customer_address_id
         LEFT JOIN sri_documents d ON d.source_type = 'sale' AND d.source_id = s.id
         WHERE s.id = $1 AND s.company_id = $2`,
        [saleId, companyId],
      )
    ).rows[0];
    if (!sale) throw new NotFoundException('Venta no encontrada.');
    const items = (
      await this.db.query(
        `SELECT p.sku code, p.name description, SUM(si.quantity)::float quantity
         FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
         WHERE si.sale_id = $1 GROUP BY p.sku, p.name ORDER BY p.name`,
        [saleId],
      )
    ).rows;
    return {
      source_type: 'sale',
      source_id: sale.id,
      branch_id: sale.branch_id,
      departure_address: sale.branch_address,
      recipient_identification: sale.identification_number,
      recipient_name: sale.customer,
      recipient_address: sale.customer_address,
      reason: 'Venta',
      support_doc_type: sale.doc_status === 'authorized' ? '01' : null,
      support_doc_number: sale.doc_status === 'authorized' ? sale.document_number : null,
      support_authorization: sale.doc_status === 'authorized' ? sale.authorization_number : null,
      support_issue_date: sale.doc_status === 'authorized' ? sale.doc_date : null,
      items,
    };
  }

  async createGuide(companyId: string, userId: string, body: any) {
    const issueDate = dateOr(body?.issue_date, todayEcuador(), 'Fecha de emisión');
    const startDate = dateOr(body?.start_date, issueDate, 'Inicio del traslado');
    const endDate = dateOr(body?.end_date, startDate, 'Fin del traslado');
    if (endDate < startDate) throw new BadRequestException('El fin del traslado no puede ser antes del inicio.');
    const carrierId = text(body?.carrier_identification, 20);
    const required: Array<[string, string]> = [
      [text(body?.carrier_name, 200), 'el transportista'],
      [carrierId, 'la identificación del transportista'],
      [text(body?.plate, 20), 'la placa'],
      [text(body?.recipient_identification, 20), 'la identificación del destinatario'],
      [text(body?.recipient_name, 200), 'el destinatario'],
      [text(body?.recipient_address, 300), 'la dirección de llegada'],
      [text(body?.reason, 300), 'el motivo del traslado'],
    ];
    const missing = required.find(([v]) => !v);
    if (missing) throw new BadRequestException(`Falta ${missing[1]}.`);
    const items = (Array.isArray(body?.items) ? body.items : [])
      .map((i: any) => ({ code: text(i?.code, 25) || 'ITEM', description: text(i?.description, 300), quantity: num(i?.quantity) }))
      .filter((i: any) => i.description && i.quantity > 0);
    if (!items.length) throw new BadRequestException('Agrega los productos que se trasladan.');
    const sourceType = ['sale', 'transfer', 'dispatch'].includes(String(body?.source_type)) ? String(body.source_type) : 'manual';
    const supportNumber = String(body?.support_doc_number ?? '').replace(/\D/g, '');
    if (supportNumber && supportNumber.length !== 15) throw new BadRequestException('El documento sustento va como 001-001-000000123.');
    const id = await this.tx(async (client) => {
      const branch = await this.branchId(client, companyId, body?.branch_id);
      const departure = text(body?.departure_address, 300) || branch.address;
      if (!departure) throw new BadRequestException('Escribe la dirección de partida.');
      const row = (
        await client.query(
          `INSERT INTO delivery_guides (company_id, branch_id, source_type, source_id, issue_date, departure_address, carrier_name, carrier_id_type,
             carrier_identification, plate, start_date, end_date, recipient_identification, recipient_name, recipient_address, reason, route,
             support_doc_type, support_doc_number, support_authorization, support_issue_date, items, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22::jsonb, $23) RETURNING id`,
          [companyId, branch.id, sourceType, UUID.test(String(body?.source_id ?? '')) ? body.source_id : null, issueDate, departure,
           text(body.carrier_name, 200), idType(carrierId, body?.carrier_id_type), carrierId, text(body.plate, 20).toUpperCase(), startDate, endDate,
           text(body.recipient_identification, 20), text(body.recipient_name, 200), text(body.recipient_address, 300), text(body.reason, 300),
           text(body?.route, 300) || null, supportNumber ? String(body?.support_doc_type || '01').slice(0, 2) : null, supportNumber || null,
           text(body?.support_authorization, 49) || null, supportNumber ? dateOr(body?.support_issue_date, issueDate, 'Fecha del sustento') : null,
           JSON.stringify(items), userId],
        )
      ).rows[0];
      return row.id as string;
    });
    await this.audit(companyId, userId, 'sri.guide.create', 'delivery_guides', id, { source_type: sourceType });
    return { id, ...(await this.emit(companyId, 'delivery_guide', id, body?.send !== false)) };
  }

  async voidGuide(companyId: string, userId: string, id: string) {
    const r = await this.db.query(`UPDATE delivery_guides SET status = 'void' WHERE id = $1 AND company_id = $2 AND status = 'issued' RETURNING id`, [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Guía no encontrada o ya anulada.');
    const authorized = (await this.db.query(`SELECT 1 FROM sri_documents WHERE source_type = 'delivery_guide' AND source_id = $1 AND status = 'authorized'`, [id])).rowCount;
    await this.audit(companyId, userId, 'sri.guide.void', 'delivery_guides', id, {});
    return { success: true, note: authorized ? 'Ya estaba autorizada: solicita también su anulación en el portal del SRI.' : null };
  }

  private async prepareGuide(client: any, companyId: string, id: string): Promise<SourceContext> {
    const g = (
      await client.query(
        `SELECT *, issue_date::text issue_d, start_date::text start_d, end_date::text end_d, support_issue_date::text support_d
         FROM delivery_guides WHERE id = $1 AND company_id = $2`,
        [id, companyId],
      )
    ).rows[0];
    if (!g) throw new NotFoundException('Guía no encontrada.');
    if (g.status === 'void') throw new ConflictException('La guía está anulada.');
    const { cfg, establishment, company } = await this.sri.companyTaxData(client, companyId, g.branch_id);
    const environment: '1' | '2' = cfg.environment === 'production' ? '2' : '1';
    return {
      docType: '06',
      branchId: g.branch_id,
      establishment,
      emissionPoint: '001',
      environment,
      issueDate: g.issue_d,
      companyRuc: company.ruc,
      invoiceId: null,
      customerIdentification: g.recipient_identification,
      customerName: g.recipient_name,
      total: 0,
      buildXml: (n) =>
        buildDeliveryGuideXml({
          environment,
          ...n,
          company,
          departureAddress: g.departure_address,
          carrier: { idType: g.carrier_id_type, idNumber: g.carrier_identification, name: g.carrier_name },
          plate: g.plate,
          startDate: g.start_d,
          endDate: g.end_d,
          recipient: {
            idNumber: g.recipient_identification,
            name: g.recipient_name,
            address: g.recipient_address,
            reason: g.reason,
            route: g.route,
            supportDocType: g.support_doc_type,
            supportDocNumber: g.support_doc_number,
            supportAuthorization: g.support_authorization,
            supportIssueDate: g.support_d,
          },
          items: (g.items as any[]).map((i) => ({ code: i.code, description: i.description, quantity: num(i.quantity) })),
        }),
    };
  }
}
