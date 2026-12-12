import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { DatabaseService } from '../../database/database.service';
import { PluginCoreBridgeService } from '../plugin-core-bridge.service';
import { PluginEventBusService } from '../plugin-event-bus.service';
import { PluginRegistryService } from '../plugin-registry.service';
import { RidePluginService } from '../ride/ride-plugin.service';
import { EMAIL_PLUGIN_KEY, EMAIL_PLUGIN_MANIFEST } from './email.manifest';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface SriDocEmailRow {
  id: string;
  company_id: string;
  doc_type: '01' | '04';
  source_type: 'sale' | 'return';
  source_id: string;
  document_number: string;
  access_key: string;
  environment: '1' | '2';
  status: string;
  xml_signed: string | null;
  xml_unsigned: string | null;
  authorization_number: string | null;
  authorized_at: string | null;
  customer_name: string | null;
  total_amount: number;
  company_name: string;
  buyer_email: string | null;
}

export interface EmailDeliveryRow {
  id: string;
  sri_document_id: string;
  document_number?: string;
  recipient_email: string;
  subject: string;
  status: 'pending' | 'sent' | 'retrying' | 'failed';
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  last_error: string | null;
  provider_message_id: string | null;
  attachments: Array<{ filename: string; size: number }>;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PendingRetryRow {
  id: string;
  company_id: string;
  sri_document_id: string;
  recipient_email: string;
}

@Injectable()
export class EmailPluginService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailPluginService.name);
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly registry: PluginRegistryService,
    private readonly bridgeFactory: PluginCoreBridgeService,
    private readonly eventBus: PluginEventBusService,
    private readonly ridePlugin: RidePluginService,
  ) {
    this.registry.register(EMAIL_PLUGIN_MANIFEST);
  }

  onModuleInit() {
    this.eventBus.on('sri.document.authorized', async (payload) => {
      const runtime = await this.bridgeFactory.tryOpenActiveBridge(
        payload.companyId,
        'system',
        EMAIL_PLUGIN_MANIFEST,
      );
      if (!runtime || !runtime.bridge.hasPermission('sri.manage')) return;
      if (runtime.config.auto_send_on_auth === false) return;

      try {
        await this.deliverDocument(
          payload.companyId,
          'system',
          payload.documentId,
          undefined,
          runtime.config,
          false,
        );
      } catch (err) {
        this.logger.warn(
          `No se pudo enviar comprobante ${payload.documentNumber}: ${(err as Error).message}`,
        );
      }
    });

    if (process.env.NODE_ENV !== 'test') {
      this.retryTimer = setInterval(
        () => {
          void this.processPendingRetries();
        },
        5 * 60 * 1000,
      );
      this.retryTimer.unref();
    }
  }

  onModuleDestroy() {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private wrapAuthorizedXml(doc: SriDocEmailRow): string {
    const rawXml = (doc.xml_signed || doc.xml_unsigned || '').trim();
    if (!doc.authorization_number) return rawXml;
    const cleanBody = rawXml.replace(/^<\?xml[^?]*\?>\s*/i, '');
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<autorizacion>',
      '  <estado>AUTORIZADO</estado>',
      `  <numeroAutorizacion>${doc.authorization_number}</numeroAutorizacion>`,
      `  <fechaAutorizacion>${doc.authorized_at || new Date().toISOString()}</fechaAutorizacion>`,
      `  <ambiente>${doc.environment === '2' ? 'PRODUCCION' : 'PRUEBAS'}</ambiente>`,
      `  <comprobante><![CDATA[${cleanBody}]]></comprobante>`,
      '</autorizacion>',
    ].join('\n');
  }

  private renderTemplate(tpl: string, vars: Record<string, string>): string {
    return Object.entries(vars).reduce(
      (acc, [k, v]) => acc.replaceAll(`{${k}}`, v),
      tpl,
    );
  }

  private buildTransporter(config: Record<string, unknown>) {
    const host =
      typeof config.smtp_host === 'string' ? config.smtp_host.trim() : '';
    const port = Number(config.smtp_port || 587);
    const secure = Boolean(config.smtp_secure);
    const user =
      typeof config.smtp_user === 'string' ? config.smtp_user.trim() : '';
    const pass =
      typeof config.smtp_password === 'string' ? config.smtp_password : '';

    if (!host || !Number.isFinite(port) || !user || !pass) {
      throw new BadRequestException(
        'Completa host, puerto, usuario y contraseña SMTP en Configuración → Plugins → Plugin Email → Configurar.',
      );
    }

    return nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  private async loadSriDocumentForEmail(
    companyId: string,
    documentId: string,
  ): Promise<SriDocEmailRow> {
    if (!UUID_RE.test(documentId)) {
      throw new BadRequestException('Identificador de comprobante inválido.');
    }

    const res = await this.db.query(
      `SELECT d.id, d.company_id, d.doc_type, d.source_type, d.source_id, d.document_number,
              d.access_key, d.environment, d.status, d.xml_signed, d.xml_unsigned,
              d.authorization_number, d.authorized_at::text authorized_at,
              d.customer_name, d.total_amount::float total_amount,
              COALESCE(NULLIF(c.trade_name, ''), c.legal_name) company_name,
              CASE
                WHEN d.source_type = 'sale' THEN (
                  SELECT cu.email FROM sales s LEFT JOIN customers cu ON cu.id = s.customer_id WHERE s.id = d.source_id
                )
                ELSE (
                  SELECT cu.email FROM returns r LEFT JOIN customers cu ON cu.id = r.customer_id WHERE r.id = d.source_id
                )
              END buyer_email
       FROM sri_documents d
       JOIN companies c ON c.id = d.company_id
       WHERE d.id = $1 AND d.company_id = $2`,
      [documentId, companyId],
    );
    const row = res.rows[0] as SriDocEmailRow | undefined;
    if (!row) throw new NotFoundException('Comprobante SRI no encontrado.');
    return row;
  }

  private nextRetryDate(attempt: number): Date {
    const minutes = attempt <= 1 ? 2 : attempt === 2 ? 10 : 30;
    return new Date(Date.now() + minutes * 60 * 1000);
  }

  private async deliverDocument(
    companyId: string,
    actorId: string,
    documentId: string,
    recipientOverride: string | undefined,
    config: Record<string, unknown>,
    throwOnDeliveryError: boolean,
    existingDeliveryId?: string,
  ): Promise<EmailDeliveryRow> {
    const doc = await this.loadSriDocumentForEmail(companyId, documentId);
    const recipient = String(recipientOverride || doc.buyer_email || '').trim();
    if (!EMAIL_RE.test(recipient)) {
      throw new BadRequestException(
        'El cliente no tiene un correo electrónico válido para enviar el comprobante.',
      );
    }

    const maxRetries = Math.max(
      1,
      Math.min(10, Number(config.max_retries || 3)),
    );
    const tipoDoc = doc.doc_type === '04' ? 'Nota de Crédito' : 'Factura';
    const vars = {
      empresa: doc.company_name,
      tipo_doc: tipoDoc,
      numero: doc.document_number,
      cliente: doc.customer_name || 'Consumidor final',
      total: `$${Number(doc.total_amount || 0).toFixed(2)}`,
      clave_acceso: doc.access_key,
    };

    const subjectTpl =
      typeof config.subject_template === 'string' &&
      config.subject_template.trim()
        ? config.subject_template
        : '{tipo_doc} electrónica {numero} · {empresa}';
    const bodyTpl =
      typeof config.body_template === 'string' && config.body_template.trim()
        ? config.body_template
        : 'Estimado/a {cliente}, adjuntamos su comprobante electrónico ({tipo_doc} N.º {numero}) emitido por {empresa} por un valor de {total}. Clave de acceso: {clave_acceso}.';

    const subject = this.renderTemplate(subjectTpl, vars).slice(0, 290);
    const textBody = this.renderTemplate(bodyTpl, vars);

    const ride = await this.ridePlugin.getOrBuildPdf(
      companyId,
      actorId,
      documentId,
    );
    const xmlStr = this.wrapAuthorizedXml(doc);
    const xmlBuf = Buffer.from(xmlStr, 'utf8');
    const attachmentsMeta = [
      { filename: `${doc.document_number}.xml`, size: xmlBuf.length },
      {
        filename: `${doc.document_number}_RIDE.pdf`,
        size: ride.pdfBuffer.length,
      },
    ];

    let deliveryId = existingDeliveryId;
    let attemptNumber = 1;
    if (!deliveryId) {
      const ins = await this.db.query(
        `INSERT INTO sri_email_deliveries (
           company_id, sri_document_id, recipient_email, subject, status,
           attempt_count, max_attempts, attachments, created_by
         ) VALUES ($1, $2, $3, $4, 'pending', 0, $5, $6::jsonb, $7)
         RETURNING id`,
        [
          companyId,
          documentId,
          recipient,
          subject,
          maxRetries,
          JSON.stringify(attachmentsMeta),
          UUID_RE.test(actorId) ? actorId : null,
        ],
      );
      deliveryId = (ins.rows[0] as { id: string }).id;
    } else {
      const curRes = await this.db.query(
        `SELECT attempt_count FROM sri_email_deliveries WHERE id = $1 AND company_id = $2`,
        [deliveryId, companyId],
      );
      const curCount = Number(
        (curRes.rows[0] as { attempt_count: number } | undefined)
          ?.attempt_count ?? 0,
      );
      attemptNumber = curCount + 1;
    }

    try {
      const transporter = this.buildTransporter(config);
      const fromEmail =
        typeof config.from_email === 'string' && config.from_email.trim()
          ? config.from_email.trim()
          : typeof config.smtp_user === 'string'
            ? config.smtp_user.trim()
            : '';
      const fromName =
        typeof config.from_name === 'string' && config.from_name.trim()
          ? config.from_name.trim()
          : doc.company_name;

      const info = await transporter.sendMail({
        from: `"${fromName.replace(/"/g, '')}" <${fromEmail}>`,
        to: recipient,
        subject,
        text: textBody,
        attachments: [
          {
            filename: `${doc.document_number}.xml`,
            content: xmlBuf,
            contentType: 'application/xml',
          },
          {
            filename: `${doc.document_number}_RIDE.pdf`,
            content: ride.pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      });

      const upd = await this.db.query(
        `UPDATE sri_email_deliveries
         SET status = 'sent',
             attempt_count = $3,
             next_retry_at = NULL,
             last_error = NULL,
             provider_message_id = $4,
             attachments = $5::jsonb,
             sent_at = now(),
             updated_at = now()
         WHERE id = $1 AND company_id = $2
         RETURNING *`,
        [
          deliveryId,
          companyId,
          attemptNumber,
          String(info.messageId ?? '').slice(0, 240) || null,
          JSON.stringify(attachmentsMeta),
        ],
      );
      return upd.rows[0] as EmailDeliveryRow;
    } catch (error) {
      const errMsg = (error as Error).message || 'Error SMTP desconocido';
      const canRetry = attemptNumber < maxRetries;
      const nextStatus = canRetry ? 'retrying' : 'failed';
      const nextRetry = canRetry
        ? this.nextRetryDate(attemptNumber).toISOString()
        : null;

      const upd = await this.db.query(
        `UPDATE sri_email_deliveries
         SET status = $3,
             attempt_count = $4,
             next_retry_at = $5::timestamptz,
             last_error = $6,
             updated_at = now()
         WHERE id = $1 AND company_id = $2
         RETURNING *`,
        [
          deliveryId,
          companyId,
          nextStatus,
          attemptNumber,
          nextRetry,
          errMsg.slice(0, 1000),
        ],
      );

      if (throwOnDeliveryError) {
        throw new BadRequestException(`No se pudo enviar el correo: ${errMsg}`);
      }
      return upd.rows[0] as EmailDeliveryRow;
    }
  }

  async sendDocument(
    companyId: string,
    actorId: string,
    documentId: string,
    recipientEmail?: string,
  ): Promise<EmailDeliveryRow> {
    const runtime = await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      EMAIL_PLUGIN_MANIFEST,
      'sri.manage',
    );
    const result = await this.deliverDocument(
      companyId,
      actorId,
      documentId,
      recipientEmail,
      runtime.config,
      false,
    );
    await runtime.bridge.logEvent('email.send', {
      document_id: documentId,
      delivery_id: result.id,
      status: result.status,
      recipient: result.recipient_email,
    });
    return result;
  }

  async retryDelivery(
    companyId: string,
    actorId: string,
    deliveryId: string,
  ): Promise<EmailDeliveryRow> {
    if (!UUID_RE.test(deliveryId)) {
      throw new BadRequestException('Identificador de envío inválido.');
    }
    const runtime = await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      EMAIL_PLUGIN_MANIFEST,
      'sri.manage',
    );
    const existingRes = await this.db.query(
      `SELECT id, sri_document_id, recipient_email, status
       FROM sri_email_deliveries
       WHERE id = $1 AND company_id = $2`,
      [deliveryId, companyId],
    );
    const row = existingRes.rows[0] as
      | {
          id: string;
          sri_document_id: string;
          recipient_email: string;
          status: string;
        }
      | undefined;
    if (!row) throw new NotFoundException('Registro de envío no encontrado.');

    return this.deliverDocument(
      companyId,
      actorId,
      row.sri_document_id,
      row.recipient_email,
      runtime.config,
      false,
      row.id,
    );
  }

  async listDeliveries(
    companyId: string,
    actorId: string,
    documentId?: string,
  ): Promise<EmailDeliveryRow[]> {
    await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      EMAIL_PLUGIN_MANIFEST,
      'sri.read',
    );

    const params: unknown[] = [companyId];
    let filter = '';
    if (documentId) {
      if (!UUID_RE.test(documentId)) {
        throw new BadRequestException('Comprobante inválido.');
      }
      params.push(documentId);
      filter = 'AND ed.sri_document_id = $2';
    }

    const res = await this.db.query(
      `SELECT ed.*, d.document_number
       FROM sri_email_deliveries ed
       JOIN sri_documents d ON d.id = ed.sri_document_id
       WHERE ed.company_id = $1 ${filter}
       ORDER BY ed.created_at DESC
       LIMIT 60`,
      params,
    );
    return res.rows as EmailDeliveryRow[];
  }

  async sendTestEmail(
    companyId: string,
    actorId: string,
    toEmail: string,
  ): Promise<{ ok: boolean; message_id: string | null }> {
    const runtime = await this.bridgeFactory.openActiveBridge(
      companyId,
      actorId,
      EMAIL_PLUGIN_MANIFEST,
      'sri.manage',
    );
    const target = String(toEmail ?? '').trim();
    if (!EMAIL_RE.test(target)) {
      throw new BadRequestException(
        'Escribe un correo destino válido para la prueba.',
      );
    }

    const transporter = this.buildTransporter(runtime.config);
    const fromEmail =
      typeof runtime.config.from_email === 'string' &&
      runtime.config.from_email.trim()
        ? runtime.config.from_email.trim()
        : typeof runtime.config.smtp_user === 'string'
          ? runtime.config.smtp_user.trim()
          : '';
    const fromName =
      typeof runtime.config.from_name === 'string' &&
      runtime.config.from_name.trim()
        ? runtime.config.from_name.trim()
        : 'ERP Facturación Electrónica';

    const info = await transporter.sendMail({
      from: `"${fromName.replace(/"/g, '')}" <${fromEmail}>`,
      to: target,
      subject: 'Prueba SMTP · Plugin Email del ERP',
      text: 'Conexión SMTP verificada correctamente desde Configuración → Plugins → Plugin Email.',
    });
    await runtime.bridge.logEvent('email.test', { to: target });
    return {
      ok: true,
      message_id: String(info.messageId ?? '').slice(0, 240) || null,
    };
  }

  async processPendingRetries(): Promise<number> {
    const dueRes = await this.db.query(
      `SELECT id, company_id, sri_document_id, recipient_email
       FROM sri_email_deliveries
       WHERE status = 'retrying'
         AND next_retry_at IS NOT NULL
         AND next_retry_at <= now()
         AND attempt_count < max_attempts
       ORDER BY next_retry_at ASC
       LIMIT 20`,
    );
    const dueRows = dueRes.rows as PendingRetryRow[];
    let processed = 0;

    for (const row of dueRows) {
      const runtime = await this.bridgeFactory.tryOpenActiveBridge(
        row.company_id,
        'system',
        EMAIL_PLUGIN_MANIFEST,
      );
      if (!runtime || !runtime.bridge.hasPermission('sri.manage')) continue;

      await this.deliverDocument(
        row.company_id,
        'system',
        row.sri_document_id,
        row.recipient_email,
        runtime.config,
        false,
        row.id,
      );
      processed += 1;
    }

    return processed;
  }

  getPluginKey(): string {
    return EMAIL_PLUGIN_KEY;
  }
}
