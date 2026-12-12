import * as crypto from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { PluginCoreBridgeService } from '../plugin-core-bridge.service';
import { PluginEventBusService } from '../plugin-event-bus.service';
import { PluginRegistryService } from '../plugin-registry.service';
import {
  normalizeRideTemplate,
  renderRidePdfBuffer,
  RideRenderDocument,
} from './ride-pdf-renderer';
import { RIDE_PLUGIN_KEY, RIDE_PLUGIN_MANIFEST } from './ride.manifest';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface StoredPdfRow {
  document_number: string;
  access_key: string;
  pdf_data: Buffer;
  pdf_size: number;
  pdf_sha256: string;
  generated_at: string;
}

interface SriDocDataRow {
  id: string;
  doc_type: '01' | '04';
  source_type: 'sale' | 'return';
  source_id: string;
  document_number: string;
  access_key: string;
  authorization_number: string | null;
  authorized_at: string | null;
  environment: '1' | '2';
  status: string;
  issue_date: string;
  total_amount: number;
  customer_identification: string | null;
  customer_name: string | null;
  company_ruc: string;
  company_legal_name: string;
  company_trade_name: string | null;
  company_address: string;
  accounting_required: boolean;
  special_taxpayer_resolution: string | null;
  withholding_agent_resolution: string | null;
  sri_regime: string | null;
  branch_name: string | null;
  branch_address: string | null;
  rimpe_legend: string | null;
  logo_data_url: string | null;
}

interface SaleMetaRow {
  customer_address: string | null;
  customer_phone: string | null;
  customer_email: string | null;
}

interface ReturnMetaRow {
  reason: string | null;
  orig_doc_number: string | null;
  orig_issue_date: string | null;
  customer_address: string | null;
  customer_phone: string | null;
  customer_email: string | null;
}

interface ItemRow {
  code: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  discount: number;
  subtotal: number;
  tax_rate: number;
  tax_amount: number;
}

interface PaymentRow {
  label: string;
  sri_code: string;
  amount: number;
}

export interface GeneratedRideResult {
  documentNumber: string;
  accessKey: string;
  pdfBuffer: Buffer;
  pdfSize: number;
  sha256: string;
  generatedAt: string;
}

@Injectable()
export class RidePluginService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly registry: PluginRegistryService,
    private readonly bridgeFactory: PluginCoreBridgeService,
    private readonly eventBus: PluginEventBusService,
  ) {
    this.registry.register(RIDE_PLUGIN_MANIFEST);
  }

  onModuleInit() {
    this.eventBus.on('sri.document.authorized', async (payload) => {
      const runtime = await this.bridgeFactory.tryOpenActiveBridge(
        payload.companyId,
        'system',
        RIDE_PLUGIN_MANIFEST,
      );
      if (!runtime || !runtime.bridge.hasPermission('sri.manage')) return;
      if (runtime.config.auto_generate_on_auth === false) return;

      await this.buildAndStorePdfInternal(
        payload.companyId,
        payload.documentId,
        runtime.config,
      );
    });
  }

  private async loadDocumentData(
    companyId: string,
    documentId: string,
  ): Promise<RideRenderDocument> {
    if (!UUID_RE.test(documentId)) {
      throw new BadRequestException('Identificador de comprobante inválido.');
    }

    const docRes = await this.db.query(
      `SELECT d.id, d.doc_type, d.source_type, d.source_id, d.document_number, d.access_key,
              d.authorization_number, d.authorized_at::text authorized_at, d.environment, d.status,
              d.issue_date::text issue_date, d.total_amount::float total_amount,
              d.customer_identification, d.customer_name,
              c.tax_id company_ruc, c.legal_name company_legal_name, c.trade_name company_trade_name,
              c.main_address company_address, c.accounting_required,
              c.special_taxpayer_resolution, c.withholding_agent_resolution, c.sri_regime,
              b.name branch_name, b.address branch_address,
              sc.rimpe_legend,
              cs.settings->>'logoDataUrl' logo_data_url
       FROM sri_documents d
       JOIN companies c ON c.id = d.company_id
       LEFT JOIN branches b ON b.id = d.branch_id
       LEFT JOIN sri_config sc ON sc.company_id = d.company_id
       LEFT JOIN company_settings cs ON cs.company_id = d.company_id
       WHERE d.id = $1 AND d.company_id = $2`,
      [documentId, companyId],
    );

    const doc = docRes.rows[0] as SriDocDataRow | undefined;
    if (!doc) throw new NotFoundException('Comprobante SRI no encontrado.');

    let customerAddress: string | null = null;
    let customerPhone: string | null = null;
    let customerEmail: string | null = null;
    let origDocNumber: string | null = null;
    let origIssueDate: string | null = null;
    let returnReason: string | null = null;
    let items: RideRenderDocument['items'] = [];
    let payments: RideRenderDocument['payments'] = [];

    if (doc.source_type === 'sale') {
      const [saleRes, itemsRes, payRes] = await Promise.all([
        this.db.query(
          `SELECT cu.address customer_address, cu.phone customer_phone, cu.email customer_email
           FROM sales s
           LEFT JOIN customers cu ON cu.id = s.customer_id
           WHERE s.id = $1`,
          [doc.source_id],
        ),
        this.db.query(
          `SELECT p.sku code, p.name description, si.quantity::float quantity,
                  si.unit_price::float unit_price, si.discount::float discount,
                  si.total_amount::float subtotal, si.tax_rate::float tax_rate,
                  si.tax_amount::float tax_amount
           FROM sales_items si
           JOIN product_batches pb ON pb.id = si.batch_id
           JOIN products p ON p.id = pb.product_id
           WHERE si.sale_id = $1
           ORDER BY si.created_at`,
          [doc.source_id],
        ),
        this.db.query(
          `SELECT COALESCE(pm.name, sp.method) label,
                  COALESCE(pm.sri_code, '01') sri_code,
                  sp.amount::float amount
           FROM sale_payments sp
           LEFT JOIN payment_methods pm ON pm.id = sp.payment_method_id
           WHERE sp.sale_id = $1
           ORDER BY sp.payment_date`,
          [doc.source_id],
        ),
      ]);
      const meta = saleRes.rows[0] as SaleMetaRow | undefined;
      customerAddress = meta?.customer_address ?? null;
      customerPhone = meta?.customer_phone ?? null;
      customerEmail = meta?.customer_email ?? null;
      items = (itemsRes.rows as ItemRow[]).map((it) => ({
        code: it.code || 'ITEM',
        description: it.description,
        quantity: Number(it.quantity),
        unit_price: Number(it.unit_price),
        discount: Number(it.discount),
        subtotal: Number(it.subtotal),
        tax_rate: Number(it.tax_rate),
        tax_amount: Number(it.tax_amount),
      }));
      payments = (payRes.rows as PaymentRow[]).map((p) => ({
        label: p.label,
        sri_code: p.sri_code,
        amount: Number(p.amount),
      }));
    } else {
      const [retRes, itemsRes] = await Promise.all([
        this.db.query(
          `SELECT r.reason, sd.document_number orig_doc_number, sd.issue_date::text orig_issue_date,
                  cu.address customer_address, cu.phone customer_phone, cu.email customer_email
           FROM returns r
           LEFT JOIN customers cu ON cu.id = r.customer_id
           LEFT JOIN sri_documents sd ON sd.company_id = r.company_id AND sd.source_type = 'sale' AND sd.source_id = r.sale_id
           WHERE r.id = $1`,
          [doc.source_id],
        ),
        this.db.query(
          `SELECT p.sku code, p.name description, ri.quantity::float quantity,
                  si.unit_price::float unit_price, 0::float discount,
                  ROUND((ri.refund_amount / (1 + COALESCE(si.tax_rate, 0) / 100.0))::numeric, 2)::float subtotal,
                  COALESCE(si.tax_rate, 0)::float tax_rate,
                  ROUND((ri.refund_amount - ri.refund_amount / (1 + COALESCE(si.tax_rate, 0) / 100.0))::numeric, 2)::float tax_amount
           FROM return_items ri
           JOIN sales_items si ON si.id = ri.sale_item_id
           JOIN products p ON p.id = ri.product_id
           WHERE ri.return_id = $1`,
          [doc.source_id],
        ),
      ]);
      const meta = retRes.rows[0] as ReturnMetaRow | undefined;
      customerAddress = meta?.customer_address ?? null;
      customerPhone = meta?.customer_phone ?? null;
      customerEmail = meta?.customer_email ?? null;
      origDocNumber = meta?.orig_doc_number ?? null;
      origIssueDate = meta?.orig_issue_date ?? null;
      returnReason = meta?.reason ?? null;
      items = (itemsRes.rows as ItemRow[]).map((it) => ({
        code: it.code || 'ITEM',
        description: it.description,
        quantity: Number(it.quantity),
        unit_price: Number(it.unit_price),
        discount: Number(it.discount),
        subtotal: Number(it.subtotal),
        tax_rate: Number(it.tax_rate),
        tax_amount: Number(it.tax_amount),
      }));
    }

    const rimpe =
      doc.rimpe_legend ||
      (doc.sri_regime === 'RIMPE_EMPRENDEDOR'
        ? 'CONTRIBUYENTE RÉGIMEN RIMPE'
        : doc.sri_regime === 'RIMPE_NEGOCIO_POPULAR'
          ? 'CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE'
          : null);

    return {
      doc_type: doc.doc_type,
      document_number: doc.document_number,
      access_key: doc.access_key,
      authorization_number: doc.authorization_number,
      authorized_at: doc.authorized_at,
      environment: doc.environment,
      status: doc.status,
      issue_date: doc.issue_date,
      company_ruc: doc.company_ruc,
      company_legal_name: doc.company_legal_name,
      company_trade_name: doc.company_trade_name,
      company_address: doc.company_address,
      branch_name: doc.branch_name,
      branch_address: doc.branch_address,
      accounting_required: Boolean(doc.accounting_required),
      special_taxpayer_resolution: doc.special_taxpayer_resolution,
      withholding_agent_resolution: doc.withholding_agent_resolution,
      sri_regime: doc.sri_regime,
      rimpe_legend: rimpe,
      customer_name: doc.customer_name || 'CONSUMIDOR FINAL',
      customer_identification: doc.customer_identification || '9999999999999',
      customer_address: customerAddress,
      customer_phone: customerPhone,
      customer_email: customerEmail,
      orig_doc_number: origDocNumber,
      orig_issue_date: origIssueDate,
      return_reason: returnReason,
      total_amount: Number(doc.total_amount),
      logo_data_url: doc.logo_data_url,
      items,
      payments,
    };
  }

  private async buildAndStorePdfInternal(
    companyId: string,
    documentId: string,
    templateConfig: Record<string, unknown>,
  ): Promise<GeneratedRideResult> {
    const docData = await this.loadDocumentData(companyId, documentId);
    const tpl = normalizeRideTemplate(templateConfig);
    const pdfBuffer = await renderRidePdfBuffer(docData, templateConfig);
    const sha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');

    await this.db.query(
      `INSERT INTO sri_ride_pdfs (
         company_id, sri_document_id, document_number, access_key,
         pdf_data, pdf_size, pdf_sha256, template_snapshot, generated_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now(), now())
       ON CONFLICT (company_id, sri_document_id) DO UPDATE SET
         document_number = EXCLUDED.document_number,
         access_key = EXCLUDED.access_key,
         pdf_data = EXCLUDED.pdf_data,
         pdf_size = EXCLUDED.pdf_size,
         pdf_sha256 = EXCLUDED.pdf_sha256,
         template_snapshot = EXCLUDED.template_snapshot,
         updated_at = now()`,
      [
        companyId,
        documentId,
        docData.document_number,
        docData.access_key,
        pdfBuffer,
        pdfBuffer.length,
        sha256,
        JSON.stringify(tpl),
      ],
    );

    return {
      documentNumber: docData.document_number,
      accessKey: docData.access_key,
      pdfBuffer,
      pdfSize: pdfBuffer.length,
      sha256,
      generatedAt: new Date().toISOString(),
    };
  }

  async generateAndStore(
    companyId: string,
    actorId: string,
    documentId: string,
  ): Promise<GeneratedRideResult> {
    const runtime = await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      RIDE_PLUGIN_MANIFEST,
      'sri.manage',
    );
    const res = await this.buildAndStorePdfInternal(
      companyId,
      documentId,
      runtime.config,
    );
    await runtime.bridge.logEvent('ride.generated', {
      document_id: documentId,
      document_number: res.documentNumber,
      pdf_size: res.pdfSize,
      sha256: res.sha256,
    });
    return res;
  }

  async getOrBuildPdf(
    companyId: string,
    actorId: string,
    documentId: string,
  ): Promise<GeneratedRideResult> {
    const runtime = await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      RIDE_PLUGIN_MANIFEST,
      'sri.read',
    );

    if (!UUID_RE.test(documentId)) {
      throw new BadRequestException('Identificador de comprobante inválido.');
    }

    const storedRes = await this.db.query(
      `SELECT document_number, access_key, pdf_data, pdf_size, pdf_sha256, generated_at::text generated_at
       FROM sri_ride_pdfs
       WHERE company_id = $1 AND sri_document_id = $2`,
      [companyId, documentId],
    );
    const stored = storedRes.rows[0] as StoredPdfRow | undefined;
    if (stored) {
      return {
        documentNumber: stored.document_number,
        accessKey: stored.access_key,
        pdfBuffer: stored.pdf_data,
        pdfSize: Number(stored.pdf_size),
        sha256: stored.pdf_sha256,
        generatedAt: stored.generated_at,
      };
    }

    return this.buildAndStorePdfInternal(companyId, documentId, runtime.config);
  }

  async renderPreview(
    companyId: string,
    actorId: string,
    overrides?: Record<string, unknown>,
  ): Promise<Buffer> {
    const runtime = await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      RIDE_PLUGIN_MANIFEST,
      'sri.read',
    );

    const compRes = await this.db.query(
      `SELECT c.tax_id, c.legal_name, c.trade_name, c.main_address, c.accounting_required,
              c.special_taxpayer_resolution, c.withholding_agent_resolution, c.sri_regime,
              cs.settings->>'logoDataUrl' logo_data_url
       FROM companies c
       LEFT JOIN company_settings cs ON cs.company_id = c.id
       WHERE c.id = $1`,
      [companyId],
    );
    const comp = compRes.rows[0] as
      | {
          tax_id: string | null;
          legal_name: string | null;
          trade_name: string | null;
          main_address: string | null;
          accounting_required: boolean | null;
          special_taxpayer_resolution: string | null;
          withholding_agent_resolution: string | null;
          sri_regime: string | null;
          logo_data_url: string | null;
        }
      | undefined;

    const mergedConfig = { ...runtime.config, ...(overrides ?? {}) };
    const sampleDoc: RideRenderDocument = {
      doc_type: '01',
      document_number: '001-001-000000125',
      access_key: '0812202601179001234500110010010000001251234567819',
      authorization_number: '0812202601179001234500110010010000001251234567819',
      authorized_at: new Date().toISOString(),
      environment: '1',
      status: 'authorized',
      issue_date: new Date().toISOString().slice(0, 10),
      company_ruc: comp?.tax_id || '1790012345001',
      company_legal_name: comp?.legal_name || 'IMPORTADORA DEMO S.A.',
      company_trade_name: comp?.trade_name || 'Importadora Demo',
      company_address: comp?.main_address || 'Av. Principal N12-34, Quito',
      branch_name: 'Matriz',
      branch_address: comp?.main_address || 'Av. Principal N12-34, Quito',
      accounting_required: Boolean(comp?.accounting_required ?? true),
      special_taxpayer_resolution: comp?.special_taxpayer_resolution ?? null,
      withholding_agent_resolution: comp?.withholding_agent_resolution ?? null,
      sri_regime: comp?.sri_regime ?? 'GENERAL',
      rimpe_legend: null,
      customer_name: 'CLIENTE DE EJEMPLO S.A.',
      customer_identification: '1799999999001',
      customer_address: 'Av. Amazonas y Naciones Unidas',
      customer_phone: '0999999999',
      customer_email: 'cliente@ejemplo.com',
      orig_doc_number: null,
      orig_issue_date: null,
      return_reason: null,
      total_amount: 115.0,
      logo_data_url: comp?.logo_data_url ?? null,
      items: [
        {
          code: 'SKU-001',
          description: 'Producto con IVA 15% de ejemplo',
          quantity: 1,
          unit_price: 100.0,
          discount: 0,
          subtotal: 100.0,
          tax_rate: 15,
          tax_amount: 15.0,
        },
      ],
      payments: [
        {
          label: 'Sin utilización del sistema financiero',
          sri_code: '01',
          amount: 115.0,
        },
      ],
    };

    return renderRidePdfBuffer(sampleDoc, mergedConfig);
  }

  getPluginKey(): string {
    return RIDE_PLUGIN_KEY;
  }
}
