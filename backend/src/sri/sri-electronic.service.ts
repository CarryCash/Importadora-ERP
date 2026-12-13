import { queueWebhook } from '../webhooks/webhook-outbox';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PluginEventBusService } from '../plugins/plugin-event-bus.service';
import {
  buildAccessKey,
  buildCreditNoteXml,
  buildInvoiceXml,
  buyerIdType,
  type SriDocType,
  type SriLineInput,
} from './xml-builder';
import { iceTariffAt } from '../tax/tax-catalogs.controller';
import { decryptData, encryptData, inspectP12, signSriXml } from './p12-signer';
import { queryAuthorization, transmitToSri, type SriWsResult } from './sri-soap.client';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;

/** Origen de un comprobante: venta (01), devolución (04), retención (07), liquidación (03), nota de débito (05), guía (06). */
export type SriSourceType = 'sale' | 'return' | 'withholding' | 'purchase_settlement' | 'debit_note' | 'delivery_guide';

/** Datos de un documento del ERP listos para armar su comprobante electrónico. */
export interface SourceContext {
  docType: SriDocType;
  branchId: string;
  establishment: string;
  emissionPoint: string;
  environment: '1' | '2';
  issueDate: string;
  companyRuc: string;
  invoiceId: string | null;
  customerIdentification: string;
  customerName: string;
  total: number;
  buildXml: (n: { establishment: string; emissionPoint: string; sequential: string; accessKey: string }) => string;
}

export type SourcePreparer = (client: any, companyId: string, sourceId: string) => Promise<SourceContext>;

/**
 * Resolución NAC-DGERCGC26-00000027: agrega el RUC del proveedor del sistema en «información adicional».
 * Se inserta en todos los comprobantes al armar el XML (antes de firmar).
 */
export function withProviderRuc(xml: string, ruc?: string | null) {
  if (!ruc || !/^\d{13}$/.test(ruc) || xml.includes('nombre="RUC Proveedor"')) return xml;
  const field = `    <campoAdicional nombre="RUC Proveedor">${ruc}</campoAdicional>`;
  if (xml.includes('</infoAdicional>')) return xml.replace('</infoAdicional>', `${field}\n  </infoAdicional>`);
  const close = xml.lastIndexOf('</');
  return `${xml.slice(0, close)}  <infoAdicional>\n${field}\n  </infoAdicional>\n${xml.slice(close)}`;
}

/** Reintento escalonado en contingencia: 5 min, 15 min, 1 h y luego cada 3 h. */
export function nextRetryDelayMinutes(retryCount: number) {
  return [5, 15, 60][retryCount] ?? 180;
}

@Injectable()
export class SriElectronicService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SriContingencia');
  private readonly preparers = new Map<SriSourceType, SourcePreparer>();
  private timer: NodeJS.Timeout | null = null;
  private retrying = false;

  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly pluginEvents?: PluginEventBusService,
  ) {
    this.preparers.set('sale', (c, co, id) => this.prepareSale(c, co, id));
    this.preparers.set('return', (c, co, id) => this.prepareReturn(c, co, id));
  }

  /** Otros módulos (retenciones, liquidaciones, notas de débito, guías) registran cómo armar su XML. */
  registerSource(type: SriSourceType, preparer: SourcePreparer) {
    this.preparers.set(type, preparer);
  }

  private async prepareSource(client: any, companyId: string, type: SriSourceType, id: string): Promise<SourceContext> {
    const preparer = this.preparers.get(type);
    if (!preparer) throw new BadRequestException('Tipo de comprobante no disponible.');
    const ctx = await preparer(client, companyId, id);
    const ruc = (await client.query(`SELECT system_provider_ruc FROM sri_config WHERE company_id = $1`, [companyId])).rows[0]?.system_provider_ruc;
    const build = ctx.buildXml;
    return { ...ctx, buildXml: (n) => withProviderRuc(build(n), ruc) };
  }

  // ─── Contingencia (D76) ────────────────────────────────────────────────────
  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) return;
    this.timer = setInterval(() => void this.retryDue(), 5 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Reenvía los comprobantes que quedaron sin respuesta del SRI y cuyo turno de reintento llegó. */
  async retryDue(limit = 20) {
    if (this.retrying) return { processed: 0 };
    this.retrying = true;
    let processed = 0;
    try {
      const due = (
        await this.db.query(
          `SELECT d.id, d.company_id FROM sri_documents d JOIN sri_config c ON c.company_id = d.company_id
           WHERE d.status IN ('error', 'sent', 'signed') AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= now()
             AND c.auto_retry AND c.certificate_p12_enc IS NOT NULL
           ORDER BY d.next_retry_at LIMIT $1`,
          [limit],
        )
      ).rows;
      for (const d of due) {
        try {
          await this.processDocument(d.company_id, d.id, true);
          processed++;
        } catch (e) {
          this.logger.warn(`Reintento ${d.id}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.retrying = false;
    }
    return { processed };
  }

  /** Resumen de contingencia: qué quedó sin autorizar y cuánto falta para el plazo de envío. */
  async contingency(companyId: string) {
    await this.ensureConfig(companyId);
    const cfg = (await this.db.query(`SELECT auto_retry, send_deadline_hours FROM sri_config WHERE company_id = $1`, [companyId])).rows[0];
    const deadline = Number(cfg?.send_deadline_hours ?? 72);
    const rows = (
      await this.db.query(
        `SELECT d.id, d.doc_type, d.document_number, d.customer_name, d.total_amount::float total_amount, d.status,
                d.issue_date::text issue_date, d.retry_count, d.next_retry_at, d.first_failed_at, d.sri_messages,
                ROUND(EXTRACT(EPOCH FROM (COALESCE(d.first_failed_at, d.created_at) + make_interval(hours => $2::int) - now())) / 3600.0, 1)::float hours_left
         FROM sri_documents d
         WHERE d.company_id = $1 AND d.status IN ('error', 'sent', 'signed', 'draft_xml')
         ORDER BY COALESCE(d.first_failed_at, d.created_at)`,
        [companyId, deadline],
      )
    ).rows;
    return {
      auto_retry: cfg?.auto_retry !== false,
      send_deadline_hours: deadline,
      pending: rows,
      overdue: rows.filter((r) => r.hours_left !== null && r.hours_left < 0).length,
      at_risk: rows.filter((r) => r.hours_left !== null && r.hours_left >= 0 && r.hours_left < 24).length,
    };
  }

  private async ensureConfig(companyId: string) {
    await this.db.query(
      `INSERT INTO sri_config (company_id) VALUES ($1) ON CONFLICT (company_id) DO NOTHING`,
      [companyId],
    );
  }

  async getConfig(companyId: string) {
    await this.ensureConfig(companyId);
    const [cfgRes, compRes, branchRes] = await Promise.all([
      this.db.query(
        `SELECT environment, emission_type, auto_issue_on_sale,
                (certificate_p12_enc IS NOT NULL) AS has_certificate,
                certificate_subject, certificate_issuer, certificate_serial,
                certificate_valid_from, certificate_valid_to, certificate_uploaded_at,
                rimpe_legend, additional_info_default, auto_retry, send_deadline_hours, system_provider_ruc
         FROM sri_config WHERE company_id = $1`,
        [companyId],
      ),
      this.db.query(
        `SELECT tax_id, legal_name, trade_name, main_address, sri_regime, accounting_required,
                special_taxpayer_resolution, withholding_agent_resolution
         FROM companies WHERE id = $1`,
        [companyId],
      ),
      this.db.query(
        `SELECT id, code, name, establishment_code, address FROM branches WHERE company_id = $1 AND is_active ORDER BY (code = 'MATRIZ') DESC, created_at`,
        [companyId],
      ),
    ]);
    const c = compRes.rows[0] ?? {};
    const rucValid = /^\d{13}$/.test(String(c.tax_id ?? '').trim());
    return {
      ...cfgRes.rows[0],
      readiness: {
        ruc_ok: rucValid,
        legal_name_ok: Boolean(String(c.legal_name ?? '').trim()),
        address_ok: Boolean(String(c.main_address ?? '').trim()),
        branches_ok: branchRes.rows.some((b) =>
          /^\d{3}$/.test(String(b.establishment_code ?? '')),
        ),
      },
      company: c,
      branches: branchRes.rows,
    };
  }

  async updateConfig(companyId: string, body: any) {
    await this.ensureConfig(companyId);
    const env = body?.environment === 'production' ? 'production' : 'test';
    const auto = body?.auto_issue_on_sale === true;
    const rimpe =
      typeof body?.rimpe_legend === 'string'
        ? body.rimpe_legend.trim().slice(0, 120) || null
        : null;
    const addInfo =
      typeof body?.additional_info_default === 'string'
        ? body.additional_info_default.trim().slice(0, 240) || null
        : null;

    const autoRetry = body?.auto_retry !== false;
    const providerRuc = body?.system_provider_ruc === undefined ? undefined : String(body.system_provider_ruc ?? '').trim();
    if (providerRuc && !/^\d{13}$/.test(providerRuc)) throw new BadRequestException('El RUC del proveedor del sistema tiene 13 dígitos.');
    const deadline = body?.send_deadline_hours === undefined ? null : Number(body.send_deadline_hours);
    if (deadline !== null && (!Number.isInteger(deadline) || deadline < 1 || deadline > 720)) {
      throw new BadRequestException('El plazo de envío debe estar entre 1 y 720 horas.');
    }
    await this.db.query(
      `UPDATE sri_config
       SET environment = $2, auto_issue_on_sale = $3, rimpe_legend = $4, additional_info_default = $5,
           auto_retry = $6, send_deadline_hours = COALESCE($7, send_deadline_hours),
           system_provider_ruc = CASE WHEN $8::boolean THEN NULLIF($9, '') ELSE system_provider_ruc END, updated_at = now()
       WHERE company_id = $1`,
      [companyId, env, auto, rimpe, addInfo, autoRetry, deadline, providerRuc !== undefined, providerRuc ?? null],
    );
    return this.getConfig(companyId);
  }

  async uploadCertificate(companyId: string, body: any) {
    await this.ensureConfig(companyId);
    const b64 = String(body?.p12_base64 ?? '')
      .replace(/^data:[^;]+;base64,/, '')
      .trim();
    const password = String(body?.password ?? '');
    if (!b64 || !password) {
      throw new BadRequestException(
        'Adjunta el archivo .p12 y escribe su contraseña.',
      );
    }
    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length < 100 || buffer.length > 2 * 1024 * 1024) {
      throw new BadRequestException(
        'El archivo .p12 no tiene un tamaño válido.',
      );
    }
    const meta = inspectP12(buffer, password);
    const encP12 = encryptData(buffer);
    const encPass = encryptData(password);

    await this.db.query(
      `UPDATE sri_config
       SET certificate_p12_enc = $2, certificate_password_enc = $3,
           certificate_subject = $4, certificate_issuer = $5, certificate_serial = $6,
           certificate_valid_from = $7, certificate_valid_to = $8, certificate_uploaded_at = now(), updated_at = now()
       WHERE company_id = $1`,
      [
        companyId,
        encP12,
        encPass,
        meta.subject,
        meta.issuer,
        meta.serial,
        meta.validFrom,
        meta.validTo,
      ],
    );
    return this.getConfig(companyId);
  }

  async removeCertificate(companyId: string) {
    await this.db.query(
      `UPDATE sri_config
       SET certificate_p12_enc = NULL, certificate_password_enc = NULL,
           certificate_subject = NULL, certificate_issuer = NULL, certificate_serial = NULL,
           certificate_valid_from = NULL, certificate_valid_to = NULL, certificate_uploaded_at = NULL, updated_at = now()
       WHERE company_id = $1`,
      [companyId],
    );
    return this.getConfig(companyId);
  }

  // ─── Secuenciales ──────────────────────────────────────────────────────────

  async sequences(companyId: string) {
    const [seqs, branches] = await Promise.all([
      this.db.query(
        `SELECT s.id, s.branch_id, b.name branch_name, s.establishment, s.emission_point, s.doc_type, s.next_sequence, s.updated_at
         FROM sri_sequences s LEFT JOIN branches b ON b.id = s.branch_id
         WHERE s.company_id = $1
         ORDER BY s.establishment, s.emission_point, s.doc_type`,
        [companyId],
      ),
      this.db.query(
        `SELECT id, code, name, establishment_code FROM branches WHERE company_id = $1 AND is_active ORDER BY (code = 'MATRIZ') DESC, created_at`,
        [companyId],
      ),
    ]);
    return { sequences: seqs.rows, branches: branches.rows };
  }

  async saveSequence(companyId: string, body: any) {
    const establishment = String(body?.establishment ?? '')
      .trim()
      .padStart(3, '0');
    const emissionPoint = String(body?.emission_point ?? '')
      .trim()
      .padStart(3, '0');
    const docType = String(body?.doc_type ?? '01').trim();
    const nextSequence = Number(body?.next_sequence);
    const branchId =
      body?.branch_id && UUID.test(String(body.branch_id))
        ? String(body.branch_id)
        : null;

    if (!/^\d{3}$/.test(establishment))
      throw new BadRequestException(
        'El establecimiento debe tener 3 dígitos (ej. 001).',
      );
    if (!/^\d{3}$/.test(emissionPoint))
      throw new BadRequestException(
        'El punto de emisión debe tener 3 dígitos (ej. 001).',
      );
    if (!['01', '03', '04', '05', '06', '07'].includes(docType))
      throw new BadRequestException(
        'Tipo de comprobante no válido (01 factura, 03 liquidación, 04 nota de crédito, 05 nota de débito, 06 guía, 07 retención).',
      );
    if (
      !Number.isInteger(nextSequence) ||
      nextSequence < 1 ||
      nextSequence > 999999999
    ) {
      throw new BadRequestException(
        'El secuencial debe ser un entero entre 1 y 999999999.',
      );
    }

    const res = await this.db.query(
      `INSERT INTO sri_sequences (company_id, branch_id, establishment, emission_point, doc_type, next_sequence, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (company_id, establishment, emission_point, doc_type)
       DO UPDATE SET next_sequence = EXCLUDED.next_sequence, branch_id = COALESCE(EXCLUDED.branch_id, sri_sequences.branch_id), updated_at = now()
       RETURNING id`,
      [
        companyId,
        branchId,
        establishment,
        emissionPoint,
        docType,
        nextSequence,
      ],
    );
    return res.rows[0];
  }

  // ─── Documentos ────────────────────────────────────────────────────────────

  async listDocuments(companyId: string, q: any) {
    const params: unknown[] = [companyId];
    const where = ['d.company_id = $1'];
    if (q?.status) {
      params.push(String(q.status));
      where.push(`d.status = $${params.length}`);
    }
    if (q?.doc_type) {
      params.push(String(q.doc_type));
      where.push(`d.doc_type = $${params.length}`);
    }

    const [docs, pendingSales, pendingReturns] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.doc_type, d.source_type, d.source_id, d.document_number, d.access_key, d.environment,
                d.issue_date::text issue_date, d.status, d.authorization_number, d.authorized_at,
                d.sri_messages, d.customer_identification, d.customer_name, d.total_amount::float total_amount,
                d.created_at, (d.xml_signed IS NOT NULL) has_signed_xml
         FROM sri_documents d
         WHERE ${where.join(' AND ')}
         ORDER BY d.created_at DESC LIMIT 150`,
        params,
      ),
      this.db.query(
        `SELECT s.id, s.sale_number, s.sale_date::text sale_date, s.total_amount::float total_amount,
                COALESCE(NULLIF(c.business_name, ''), c.name, 'Consumidor final') customer_name,
                COALESCE(c.identification_number, '9999999999999') customer_identification
         FROM sales s
         LEFT JOIN customers c ON c.id = s.customer_id
         WHERE s.company_id = $1 AND s.status = 'completed'
           AND NOT EXISTS (SELECT 1 FROM sri_documents d WHERE d.company_id = $1 AND d.source_type = 'sale' AND d.source_id = s.id)
         ORDER BY s.created_at DESC LIMIT 50`,
        [companyId],
      ),
      this.db.query(
        `SELECT r.id, r.return_number, (r.created_at AT TIME ZONE 'America/Guayaquil')::date::text return_date,
                r.refund_amount::float total_amount, s.sale_number,
                COALESCE(NULLIF(c.business_name, ''), c.name, 'Consumidor final') customer_name
         FROM returns r
         JOIN sales s ON s.id = r.sale_id
         LEFT JOIN customers c ON c.id = r.customer_id
         WHERE r.company_id = $1 AND r.direction = 'customer'
           AND NOT EXISTS (SELECT 1 FROM sri_documents d WHERE d.company_id = $1 AND d.source_type = 'return' AND d.source_id = r.id)
         ORDER BY r.created_at DESC LIMIT 50`,
        [companyId],
      ),
    ]);

    return {
      documents: docs.rows,
      pending_sales: pendingSales.rows,
      pending_returns: pendingReturns.rows,
    };
  }

  private async allocateNextNumber(
    client: any,
    companyId: string,
    branchId: string,
    establishment: string,
    emissionPoint: string,
    docType: SriDocType,
  ) {
    await client.query(
      `INSERT INTO sri_sequences (company_id, branch_id, establishment, emission_point, doc_type, next_sequence)
       VALUES ($1, $2, $3, $4, $5, 1)
       ON CONFLICT (company_id, establishment, emission_point, doc_type) DO NOTHING`,
      [companyId, branchId, establishment, emissionPoint, docType],
    );
    const seqRow = (
      await client.query(
        `SELECT id, next_sequence FROM sri_sequences
         WHERE company_id = $1 AND establishment = $2 AND emission_point = $3 AND doc_type = $4
         FOR UPDATE`,
        [companyId, establishment, emissionPoint, docType],
      )
    ).rows[0];
    const seqNum = Number(seqRow.next_sequence);
    await client.query(
      `UPDATE sri_sequences SET next_sequence = $2, updated_at = now() WHERE id = $1`,
      [seqRow.id, seqNum + 1],
    );
    const sequential = String(seqNum).padStart(9, '0');
    return {
      sequential,
      documentNumber: `${establishment}-${emissionPoint}-${sequential}`,
    };
  }

  async companyTaxData(
    client: any,
    companyId: string,
    branchId: string,
  ) {
    const c = (
      await client.query(
        `SELECT tax_id, legal_name, trade_name, main_address, sri_regime, accounting_required,
                special_taxpayer_resolution, withholding_agent_resolution
         FROM companies WHERE id = $1`,
        [companyId],
      )
    ).rows[0];
    if (!c || !/^\d{13}$/.test(String(c.tax_id ?? '').trim())) {
      throw new BadRequestException(
        'Configura un RUC válido de 13 dígitos en Empresa antes de emitir al SRI.',
      );
    }
    if (
      !String(c.legal_name ?? '').trim() ||
      !String(c.main_address ?? '').trim()
    ) {
      throw new BadRequestException(
        'Completa la razón social y dirección matriz en Empresa antes de emitir.',
      );
    }
    const b = (
      await client.query(
        `SELECT id, establishment_code, address FROM branches WHERE id = $1 AND company_id = $2`,
        [branchId, companyId],
      )
    ).rows[0];
    const establishment = /^\d{3}$/.test(String(b?.establishment_code ?? ''))
      ? String(b.establishment_code)
      : '001';
    const cfg =
      (
        await client.query(`SELECT * FROM sri_config WHERE company_id = $1`, [
          companyId,
        ])
      ).rows[0] ?? {};
    const rimpe =
      cfg.rimpe_legend ||
      (c.sri_regime === 'RIMPE_EMPRENDEDOR'
        ? 'CONTRIBUYENTE RÉGIMEN RIMPE'
        : c.sri_regime === 'RIMPE_NEGOCIO_POPULAR'
          ? 'CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE'
          : null);
    return {
      cfg,
      establishment,
      company: {
        ruc: String(c.tax_id).trim(),
        legalName: String(c.legal_name).trim(),
        tradeName: c.trade_name ? String(c.trade_name).trim() : null,
        mainAddress: String(c.main_address).trim(),
        branchAddress: b?.address ? String(b.address).trim() : null,
        accountingRequired: Boolean(c.accounting_required),
        specialTaxpayerResolution: c.special_taxpayer_resolution
          ? String(c.special_taxpayer_resolution).trim()
          : null,
        withholdingAgentResolution: c.withholding_agent_resolution
          ? String(c.withholding_agent_resolution).trim()
          : null,
        rimpeLegend: rimpe,
      },
    };
  }

  /** Límite de venta a consumidor final: el mismo parámetro que aplica el POS (Cajas → Configuración). */
  private async finalConsumerLimit(client: any, companyId: string): Promise<number> {
    const row = (
      await client.query(
        `SELECT final_consumer_max_amount FROM pos_settings WHERE company_id = $1`,
        [companyId],
      )
    ).rows[0];
    const limit = Number(row?.final_consumer_max_amount);
    return row && Number.isFinite(limit) ? limit : 50;
  }

  /**
   * Lee la venta con los datos actuales (cliente, empresa, pagos) y devuelve cómo armar su XML.
   * Se usa al emitir y al corregir un comprobante devuelto o no autorizado.
   */
  private async prepareSale(client: any, companyId: string, saleId: string): Promise<SourceContext> {
    const sale = (
      await client.query(
        `SELECT s.id, s.branch_id, s.sale_number, s.sale_date::text sale_date, s.status, s.total_amount, s.discount,
                s.pos_terminal_id, pt.emission_point terminal_pto,
                c.identification_type, c.identification_number, COALESCE(NULLIF(c.business_name, ''), c.name, 'CONSUMIDOR FINAL') buyer_name,
                COALESCE(customer_address_text(ca), c.address) buyer_address, c.email buyer_email, c.phone buyer_phone,
                inv.id invoice_id
         FROM sales s
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN customer_addresses ca ON ca.id = s.customer_address_id
         LEFT JOIN pos_terminals pt ON pt.id = s.pos_terminal_id
         LEFT JOIN invoices inv ON inv.sale_id = s.id AND inv.company_id = s.company_id
         WHERE s.id = $1 AND s.company_id = $2
         FOR UPDATE OF s`,
        [saleId, companyId],
      )
    ).rows[0];
    if (!sale) throw new NotFoundException('Venta no encontrada.');
    if (sale.status === 'cancelled')
      throw new ConflictException(
        'No se puede emitir comprobante de una venta anulada.',
      );

    const total = r2(num(sale.total_amount));
    if (buyerIdType(sale.identification_type, sale.identification_number).code === '07') {
      const limit = await this.finalConsumerLimit(client, companyId);
      if (total > limit) {
        throw new BadRequestException(
          `La venta ${sale.sale_number} es a consumidor final por $${total.toFixed(2)}: el SRI no permite facturar a consumidor final más de $${limit.toFixed(2)}. La venta debe estar a nombre del cliente (cédula o RUC).`,
        );
      }
    }

    const { cfg, establishment, company } = await this.companyTaxData(
      client,
      companyId,
      sale.branch_id,
    );
    const emissionPoint = /^\d{3}$/.test(String(sale.terminal_pto ?? ''))
      ? String(sale.terminal_pto)
      : '001';
    const environment: '1' | '2' =
      cfg.environment === 'production' ? '2' : '1';

    const items = (
      await client.query(
        `SELECT p.sku, p.name, si.quantity::float quantity, si.unit_price::float unit_price,
                si.discount::float line_discount, si.total_amount::float line_net, si.tax_rate::float tax_rate, si.tax_amount::float tax_amount,
                si.ice_code, COALESCE(si.ice_amount, 0)::float ice_amount
         FROM sales_items si JOIN product_batches b ON b.id = si.batch_id JOIN products p ON p.id = b.product_id
         WHERE si.sale_id = $1 ORDER BY si.created_at`,
        [saleId],
      )
    ).rows;
    const iceRates = new Map<string, number>();
    for (const it of items) {
      if (it.ice_code && !iceRates.has(it.ice_code)) {
        iceRates.set(it.ice_code, (await iceTariffAt(client, companyId, it.ice_code, sale.sale_date))?.ad_valorem_rate ?? 0);
      }
    }
    const generalDiscount = num(sale.discount);
    const lines: SriLineInput[] = items.map((it) => {
      const gross = r2(it.quantity * it.unit_price);
      const netAfterGeneral = r2(it.line_net * (1 - generalDiscount / 100));
      const disc = Math.max(0, r2(gross - netAfterGeneral));
      return {
        code: it.sku || 'ITEM',
        description: it.name,
        quantity: it.quantity,
        unitPrice: it.unit_price,
        discount: disc,
        subtotal: netAfterGeneral,
        taxRate: it.tax_rate,
        taxAmount: it.tax_amount,
        iceCode: it.ice_code,
        iceRate: it.ice_code ? iceRates.get(it.ice_code) : 0,
        iceAmount: it.ice_amount,
      };
    });

    const payRows = (
      await client.query(
        `SELECT COALESCE(pm.sri_code, CASE sp.method WHEN 'cash' THEN '01' WHEN 'card' THEN '19' ELSE '20' END) sri_code,
                SUM(sp.amount)::float amount
         FROM sale_payments sp LEFT JOIN payment_methods pm ON pm.id = sp.payment_method_id
         WHERE sp.sale_id = $1 GROUP BY 1`,
        [saleId],
      )
    ).rows;

    return {
      docType: '01',
      branchId: sale.branch_id,
      establishment,
      emissionPoint,
      environment,
      issueDate: sale.sale_date,
      companyRuc: company.ruc,
      invoiceId: sale.invoice_id ?? null,
      customerIdentification: sale.identification_number || '9999999999999',
      customerName: sale.buyer_name,
      total,
      buildXml: (n) =>
        buildInvoiceXml({
          environment,
          accessKey: n.accessKey,
          establishment: n.establishment,
          emissionPoint: n.emissionPoint,
          sequential: n.sequential,
          issueDate: sale.sale_date,
          company,
          buyer: {
            idType: sale.identification_type,
            idNumber: sale.identification_number,
            name: sale.buyer_name,
            address: sale.buyer_address,
            email: sale.buyer_email,
            phone: sale.buyer_phone,
          },
          lines,
          payments: payRows.map((p) => ({
            sriCode: p.sri_code,
            amount: p.amount,
          })),
          additionalInfo: [
            { name: 'Venta', value: sale.sale_number },
            ...(cfg.additional_info_default
              ? [{ name: 'Nota', value: String(cfg.additional_info_default) }]
              : []),
          ],
        }),
    };
  }

  /**
   * Lee la devolución y la factura que modifica. La nota de crédito solo se emite sobre una factura
   * electrónica AUTORIZADA: el SRI exige el número y la fecha reales del documento modificado.
   */
  private async prepareReturn(client: any, companyId: string, returnId: string): Promise<SourceContext> {
    const ret = (
      await client.query(
        `SELECT r.id, r.return_number, r.reason, r.refund_amount::float refund_amount,
                (r.created_at AT TIME ZONE 'America/Guayaquil')::date::text ret_date,
                s.id sale_id, s.sale_number, s.branch_id,
                pt.emission_point terminal_pto,
                c.identification_type, c.identification_number, COALESCE(NULLIF(c.business_name, ''), c.name, 'CONSUMIDOR FINAL') buyer_name, c.email buyer_email,
                sd.document_number orig_doc_number, sd.status orig_status, sd.issue_date::text orig_issue_date
         FROM returns r
         JOIN sales s ON s.id = r.sale_id
         LEFT JOIN customers c ON c.id = r.customer_id
         LEFT JOIN pos_terminals pt ON pt.id = s.pos_terminal_id
         LEFT JOIN sri_documents sd ON sd.company_id = r.company_id AND sd.source_type = 'sale' AND sd.source_id = s.id
         WHERE r.id = $1 AND r.company_id = $2 AND r.direction = 'customer'
         FOR UPDATE OF r`,
        [returnId, companyId],
      )
    ).rows[0];
    if (!ret) throw new NotFoundException('Devolución no encontrada.');
    if (!ret.orig_doc_number) {
      throw new BadRequestException(
        `La venta ${ret.sale_number} no tiene factura electrónica. Emite primero su factura en SRI y, cuando esté autorizada, emite la nota de crédito.`,
      );
    }
    if (ret.orig_status !== 'authorized') {
      throw new BadRequestException(
        `La factura ${ret.orig_doc_number} de la venta ${ret.sale_number} aún no está autorizada por el SRI. La nota de crédito se emite cuando la factura esté autorizada.`,
      );
    }

    const { cfg, establishment, company } = await this.companyTaxData(
      client,
      companyId,
      ret.branch_id,
    );
    const emissionPoint = /^\d{3}$/.test(String(ret.terminal_pto ?? ''))
      ? String(ret.terminal_pto)
      : '001';
    const environment: '1' | '2' =
      cfg.environment === 'production' ? '2' : '1';

    const items = (
      await client.query(
        `SELECT p.sku, p.name, ri.quantity::float quantity, ri.refund_amount::float refund_amount, si.tax_rate::float tax_rate
         FROM return_items ri
         JOIN sales_items si ON si.id = ri.sale_item_id
         JOIN products p ON p.id = ri.product_id
         WHERE ri.return_id = $1`,
        [returnId],
      )
    ).rows;

    const lines: SriLineInput[] = items.map((it) => {
      const rate = num(it.tax_rate);
      const net = r2(it.refund_amount / (1 + rate / 100));
      const tax = r2(it.refund_amount - net);
      return {
        code: it.sku || 'ITEM',
        description: it.name,
        quantity: it.quantity,
        // 6 decimales (como el XML): cantidad × precio debe dar el subtotal de la línea.
        unitPrice: Math.round((net / Math.max(it.quantity, 0.001)) * 1e6) / 1e6,
        discount: 0,
        subtotal: net,
        taxRate: rate,
        taxAmount: tax,
      };
    });

    return {
      docType: '04',
      branchId: ret.branch_id,
      establishment,
      emissionPoint,
      environment,
      issueDate: ret.ret_date,
      companyRuc: company.ruc,
      invoiceId: null,
      customerIdentification: ret.identification_number || '9999999999999',
      customerName: ret.buyer_name,
      total: r2(ret.refund_amount),
      buildXml: (n) =>
        buildCreditNoteXml({
          environment,
          accessKey: n.accessKey,
          establishment: n.establishment,
          emissionPoint: n.emissionPoint,
          sequential: n.sequential,
          issueDate: ret.ret_date,
          company,
          buyer: {
            idType: ret.identification_type,
            idNumber: ret.identification_number,
            name: ret.buyer_name,
            email: ret.buyer_email,
          },
          modifiedDocNumber: ret.orig_doc_number,
          modifiedDocDate: ret.orig_issue_date,
          reason: ret.reason || `Devolución ${ret.return_number}`,
          lines,
        }),
    };
  }

  /** Crea el comprobante (número + clave + XML) de un documento del ERP, y lo procesa. */
  async emitSource(
    companyId: string,
    sourceType: SriSourceType,
    sourceId: string,
    sendToSri: boolean,
  ) {
    if (!UUID.test(sourceId)) throw new BadRequestException('Documento no válido.');
    await this.ensureConfig(companyId);
    const existing = (
      await this.db.query(
        `SELECT id FROM sri_documents WHERE company_id = $1 AND source_type = $2 AND source_id = $3`,
        [companyId, sourceType, sourceId],
      )
    ).rows[0];
    if (existing) return this.processDocument(companyId, existing.id, sendToSri);

    const client = await this.db.getPool().connect();
    let docId: string;
    try {
      await client.query('BEGIN');
      const ctx = await this.prepareSource(client, companyId, sourceType, sourceId);
      const { sequential, documentNumber } = await this.allocateNextNumber(
        client,
        companyId,
        ctx.branchId,
        ctx.establishment,
        ctx.emissionPoint,
        ctx.docType,
      );
      const accessKey = buildAccessKey({
        issueDate: ctx.issueDate,
        docType: ctx.docType,
        ruc: ctx.companyRuc,
        environment: ctx.environment,
        establishment: ctx.establishment,
        emissionPoint: ctx.emissionPoint,
        sequential,
      });
      const xmlUnsigned = ctx.buildXml({
        establishment: ctx.establishment,
        emissionPoint: ctx.emissionPoint,
        sequential,
        accessKey,
      });

      const row = (
        await client.query(
          `INSERT INTO sri_documents (
             company_id, branch_id, doc_type, source_type, source_id, invoice_id,
             establishment, emission_point, sequential, document_number, access_key, environment, issue_date,
             status, xml_unsigned, customer_identification, customer_name, total_amount
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::date, 'draft_xml', $14, $15, $16, $17)
           RETURNING id`,
          [
            companyId,
            ctx.branchId,
            ctx.docType,
            sourceType,
            sourceId,
            ctx.invoiceId,
            ctx.establishment,
            ctx.emissionPoint,
            sequential,
            documentNumber,
            accessKey,
            ctx.environment,
            ctx.issueDate,
            xmlUnsigned,
            ctx.customerIdentification,
            ctx.customerName,
            ctx.total,
          ],
        )
      ).rows[0];
      docId = row.id;

      if (ctx.invoiceId) {
        await client.query(
          `UPDATE invoices SET invoice_number = $2, xml_data = $3 WHERE id = $1`,
          [ctx.invoiceId, documentNumber, xmlUnsigned],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    return this.processDocument(companyId, docId, sendToSri);
  }

  /** Genera XML + clave de acceso para una venta, y si hay .p12 firma y transmite al SRI. */
  async emitSale(companyId: string, saleId: string, sendToSri = true) {
    if (!UUID.test(saleId)) throw new BadRequestException('Venta no válida.');
    return this.emitSource(companyId, 'sale', saleId, sendToSri);
  }

  /** Genera Nota de Crédito electrónica (04) para una devolución de cliente. */
  async emitReturn(companyId: string, returnId: string, sendToSri = true) {
    if (!UUID.test(returnId))
      throw new BadRequestException('Devolución no válida.');
    return this.emitSource(companyId, 'return', returnId, sendToSri);
  }

  /**
   * Corrige un comprobante DEVUELTO o NO AUTORIZADO: vuelve a armar el XML con los datos actuales
   * (por ejemplo, después de corregir el cliente o la empresa) manteniendo el mismo número.
   * - Devuelto: el SRI no registró la clave, se reenvía con la misma clave.
   * - No autorizado: la clave quedó usada, se genera una nueva (se guarda la anterior en el historial).
   */
  private async regenerate(companyId: string, documentId: string, sendToSri: boolean) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const doc = (
        await client.query(
          `SELECT id, doc_type, source_type, source_id, status, establishment, emission_point, sequential,
                  access_key, environment, issue_date::text issue_date, invoice_id
           FROM sri_documents WHERE id = $1 AND company_id = $2 FOR UPDATE`,
          [documentId, companyId],
        )
      ).rows[0];
      if (!doc) throw new NotFoundException('Comprobante electrónico no encontrado.');
      if (doc.status !== 'returned' && doc.status !== 'rejected') {
        throw new ConflictException('Solo se corrigen comprobantes devueltos o no autorizados por el SRI.');
      }

      const ctx = await this.prepareSource(client, companyId, doc.source_type, doc.source_id);
      const numbering = {
        establishment: String(doc.establishment),
        emissionPoint: String(doc.emission_point),
        sequential: String(doc.sequential),
      };
      const reuseKey =
        doc.status === 'returned' &&
        doc.environment === ctx.environment &&
        doc.issue_date === ctx.issueDate;
      const accessKey = reuseKey
        ? String(doc.access_key)
        : buildAccessKey({
            issueDate: ctx.issueDate,
            docType: ctx.docType,
            ruc: ctx.companyRuc,
            environment: ctx.environment,
            ...numbering,
          });
      const xmlUnsigned = ctx.buildXml({ ...numbering, accessKey });

      await client.query(
        `UPDATE sri_documents
         SET xml_unsigned = $2, xml_signed = NULL, access_key = $3, environment = $4, issue_date = $5::date,
             status = 'draft_xml', authorization_number = NULL, authorized_at = NULL,
             customer_identification = $6, customer_name = $7, total_amount = $8,
             previous_access_keys = CASE WHEN $9::boolean THEN previous_access_keys ELSE previous_access_keys || to_jsonb($10::text) END,
             regenerated_count = regenerated_count + 1, sri_messages = '[]'::jsonb, updated_at = now()
         WHERE id = $1`,
        [
          documentId,
          xmlUnsigned,
          accessKey,
          ctx.environment,
          ctx.issueDate,
          ctx.customerIdentification,
          ctx.customerName,
          ctx.total,
          reuseKey,
          doc.access_key,
        ],
      );
      if (doc.invoice_id) {
        await client.query(
          `UPDATE invoices SET xml_data = $2, status = 'pending' WHERE id = $1`,
          [doc.invoice_id, xmlUnsigned],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.processDocument(companyId, documentId, sendToSri);
  }

  private async applySriResult(companyId: string, doc: any, result: SriWsResult) {
    const state = result.state === 'not_found' ? 'sent' : result.state;
    // Recibido pero sin autorización aún ('sent'): se vuelve a consultar en el próximo turno de contingencia.
    await this.db.query(
      `UPDATE sri_documents
       SET status = $2, authorization_number = $3, authorized_at = COALESCE($4::timestamptz, authorized_at),
           sri_messages = $5::jsonb, updated_at = now(),
           next_retry_at = CASE WHEN $2 = 'sent' THEN now() + make_interval(mins => 5) ELSE NULL END,
           retry_count = CASE WHEN $2 = 'sent' THEN retry_count ELSE 0 END
       WHERE id = $1`,
      [
        doc.id,
        state,
        result.authorizationNumber ?? null,
        result.authorizedAt ?? null,
        JSON.stringify(result.messages),
      ],
    );
    if (doc.invoice_id) {
      const invStatus =
        state === 'authorized'
          ? 'authorized'
          : state === 'rejected' || state === 'returned'
            ? 'rejected'
            : 'pending';
      await this.db.query(
        `UPDATE invoices SET status = $2, authorization_code = COALESCE($3, authorization_code), issued_at = CASE WHEN $2 = 'authorized' THEN now() ELSE issued_at END WHERE id = $1`,
        [doc.invoice_id, invStatus, result.authorizationNumber ?? null],
      );
    }
    if (state === 'authorized') {
      await this.pluginEvents?.emit('sri.document.authorized', {
        companyId,
        documentId: doc.id,
        docType: doc.doc_type,
        documentNumber: doc.document_number,
        accessKey: doc.access_key,
      });
      await queueWebhook(this.db, companyId, 'sri.document.authorized', doc.id, {
        data: {
          id: doc.id, doc_type: doc.doc_type, document_number: doc.document_number, access_key: doc.access_key,
          authorization_number: result.authorizationNumber ?? doc.access_key, sale_id: doc.sale_id ?? null, invoice_id: doc.invoice_id ?? null,
        },
      });
    }
  }

  /**
   * Firma (si hay .p12 cargado) y envía al SRI si corresponde.
   * - Devuelto / no autorizado: se corrige y regenera (ver `regenerate`).
   * - Ya firmado o enviado antes: primero se CONSULTA la clave en el SRI; solo se reenvía si el SRI no la tiene.
   *   Así un reintento tras un corte de conexión no termina como «clave ya registrada».
   */
  async processDocument(
    companyId: string,
    documentId: string,
    sendToSri = true,
  ) {
    if (!UUID.test(documentId))
      throw new BadRequestException('Comprobante no válido.');
    const doc = (
      await this.db.query(
        `SELECT * FROM sri_documents WHERE id = $1 AND company_id = $2`,
        [documentId, companyId],
      )
    ).rows[0];
    if (!doc)
      throw new NotFoundException('Comprobante electrónico no encontrado.');
    if (doc.status === 'authorized') return doc;
    if (doc.status === 'returned' || doc.status === 'rejected') {
      return this.regenerate(companyId, documentId, sendToSri);
    }

    const cfg = (
      await this.db.query(`SELECT * FROM sri_config WHERE company_id = $1`, [
        companyId,
      ])
    ).rows[0];
    if (!cfg?.certificate_p12_enc || !cfg?.certificate_password_enc) {
      await this.db.query(
        `UPDATE sri_documents SET status = 'draft_xml', sri_messages = $2::jsonb, updated_at = now() WHERE id = $1`,
        [
          documentId,
          JSON.stringify([
            {
              type: 'INFO',
              message:
                'XML y clave de acceso listos. Sube tu certificado .p12 en «Firma electrónica» para firmar y enviar al SRI.',
            },
          ]),
        ],
      );
      return this.findDocument(documentId);
    }

    // Firmado en un intento anterior: pudo haber llegado al SRI aunque no recibimos la respuesta.
    const previouslySigned = Boolean(doc.xml_signed);
    let xmlSigned = doc.xml_signed as string | null;
    if (!xmlSigned) {
      const p12Buffer = decryptData(cfg.certificate_p12_enc);
      const password = decryptData(cfg.certificate_password_enc).toString(
        'utf8',
      );
      xmlSigned = signSriXml(doc.xml_unsigned, p12Buffer, password);
      await this.db.query(
        `UPDATE sri_documents SET xml_signed = $2, status = 'signed', updated_at = now() WHERE id = $1`,
        [documentId, xmlSigned],
      );
      if (doc.invoice_id) {
        await this.db.query(
          `UPDATE invoices SET xml_data = $2, status = 'pending' WHERE id = $1`,
          [doc.invoice_id, xmlSigned],
        );
      }
    }

    if (!sendToSri) return this.findDocument(documentId);

    try {
      const env = doc.environment === '2' ? 'production' : 'test';
      let result: SriWsResult | null = null;
      if (previouslySigned) {
        const known = await queryAuthorization(env, doc.access_key);
        if (known.state !== 'not_found') result = known;
      }
      result ??= await transmitToSri(env, doc.access_key, xmlSigned);
      await this.applySriResult(companyId, doc, result);
    } catch (error) {
      // Contingencia: el SRI no respondió. El comprobante queda firmado y se reintenta solo con espera creciente.
      const retries = Number(doc.retry_count ?? 0);
      await this.db.query(
        `UPDATE sri_documents SET status = 'error', sri_messages = $2::jsonb, updated_at = now(),
                retry_count = retry_count + 1, first_failed_at = COALESCE(first_failed_at, now()),
                next_retry_at = now() + make_interval(mins => $3::int)
         WHERE id = $1`,
        [
          documentId,
          JSON.stringify([
            { type: 'ERROR', message: `${(error as Error).message} · Se reintentará automáticamente.` },
          ]),
          nextRetryDelayMinutes(retries),
        ],
      );
    }

    return this.findDocument(documentId);
  }

  private async findDocument(documentId: string) {
    return (
      await this.db.query(`SELECT * FROM sri_documents WHERE id = $1`, [
        documentId,
      ])
    ).rows[0];
  }

  /** Llamado seguro desde el POS si auto_issue_on_sale está encendido (nunca falla una venta). */
  async tryAutoIssueSale(companyId: string, saleId: string) {
    try {
      const cfg = (
        await this.db.query(
          `SELECT auto_issue_on_sale FROM sri_config WHERE company_id = $1`,
          [companyId],
        )
      ).rows[0];
      if (!cfg?.auto_issue_on_sale) return;
      await this.emitSale(companyId, saleId, true);
    } catch {
      // El fallo tributario no revierte la venta; queda disponible para emitir/reintentar en /sri.
    }
  }

  async getXml(companyId: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('ID no válido.');
    const doc = (
      await this.db.query(
        `SELECT document_number, access_key, COALESCE(xml_signed, xml_unsigned) xml FROM sri_documents WHERE id = $1 AND company_id = $2`,
        [id, companyId],
      )
    ).rows[0];
    if (!doc) throw new NotFoundException('Comprobante no encontrado.');
    return doc;
  }

  async getRide(companyId: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('ID no válido.');
    const doc = (
      await this.db.query(
        `SELECT d.*, c.tax_id company_ruc, c.legal_name company_legal_name, c.trade_name company_trade_name,
                c.main_address company_address, c.accounting_required, c.special_taxpayer_resolution,
                c.withholding_agent_resolution, c.sri_regime, b.name branch_name, b.address branch_address
         FROM sri_documents d
         JOIN companies c ON c.id = d.company_id
         LEFT JOIN branches b ON b.id = d.branch_id
         WHERE d.id = $1 AND d.company_id = $2`,
        [id, companyId],
      )
    ).rows[0];
    if (!doc) throw new NotFoundException('Comprobante no encontrado.');

    let items: any[] = [];
    if (doc.source_type === 'sale') {
      items = (
        await this.db.query(
          `SELECT p.sku code, p.name description, si.quantity::float quantity, si.unit_price::float unit_price,
                  si.discount::float discount, si.total_amount::float subtotal, si.tax_rate::float tax_rate, si.tax_amount::float tax_amount
           FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
           WHERE si.sale_id = $1 ORDER BY si.created_at`,
          [doc.source_id],
        )
      ).rows;
    } else if (doc.source_type === 'return') {
      items = (
        await this.db.query(
          `SELECT p.sku code, p.name description, ri.quantity::float quantity, ri.refund_amount::float subtotal, si.tax_rate::float tax_rate
           FROM return_items ri JOIN sales_items si ON si.id = ri.sale_item_id JOIN products p ON p.id = ri.product_id
           WHERE ri.return_id = $1`,
          [doc.source_id],
        )
      ).rows;
    } else {
      const table: Record<string, string> = {
        withholding: `SELECT COALESCE(json_agg(json_build_object('code', l.code, 'description', l.name, 'quantity', 1, 'subtotal', l.base, 'tax_rate', l.rate, 'tax_amount', l.amount)), '[]') items FROM withholding_lines l WHERE l.withholding_id = $1`,
        purchase_settlement: `SELECT lines items FROM purchase_settlements WHERE id = $1`,
        debit_note: `SELECT reasons items FROM debit_notes WHERE id = $1`,
        delivery_guide: `SELECT items FROM delivery_guides WHERE id = $1`,
      };
      const sql = table[doc.source_type];
      if (sql) items = (await this.db.query(sql, [doc.source_id])).rows[0]?.items ?? [];
    }
    return { document: doc, items };
  }
}
