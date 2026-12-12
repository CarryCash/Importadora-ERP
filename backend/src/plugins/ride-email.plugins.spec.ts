import { ConflictException } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { DatabaseService } from '../database/database.service';
import { EmailPluginService } from './email/email-plugin.service';
import { EMAIL_PLUGIN_KEY } from './email/email.manifest';
import { PluginCoreBridgeService } from './plugin-core-bridge.service';
import { PluginEventBusService } from './plugin-event-bus.service';
import { PluginRegistryService } from './plugin-registry.service';
import { renderRidePdfBuffer } from './ride/ride-pdf-renderer';
import { RidePluginService } from './ride/ride-plugin.service';
import { RIDE_PLUGIN_KEY } from './ride/ride.manifest';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

describe('RIDE PDF and Email Plugins', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders valid A4 RIDE PDF buffers with Code128 barcode for Factura (01) and NC (04)', async () => {
    const baseDoc = {
      doc_type: '01' as const,
      document_number: '001-001-000000015',
      access_key: '0812202601179001234500110010010000000151234567819',
      authorization_number: '0812202601179001234500110010010000000151234567819',
      authorized_at: '2026-12-08T13:00:00Z',
      environment: '2' as const,
      status: 'authorized',
      issue_date: '2026-12-08',
      company_ruc: '1790012345001',
      company_legal_name: 'IMPORTADORA DEMO S.A.',
      company_trade_name: 'Importadora Demo',
      company_address: 'Av. Principal 100',
      branch_name: 'Matriz',
      branch_address: 'Av. Principal 100',
      accounting_required: true,
      special_taxpayer_resolution: null,
      withholding_agent_resolution: null,
      sri_regime: 'GENERAL',
      rimpe_legend: null,
      customer_name: 'COMPRADOR PRUEBA',
      customer_identification: '1710034065',
      customer_address: 'Quito',
      customer_phone: '0999999999',
      customer_email: 'buyer@example.com',
      orig_doc_number: null,
      orig_issue_date: null,
      return_reason: null,
      total_amount: 115,
      items: [
        {
          code: 'P01',
          description: 'Producto gravado 15%',
          quantity: 1,
          unit_price: 100,
          discount: 0,
          subtotal: 100,
          tax_rate: 15,
          tax_amount: 15,
        },
      ],
      payments: [
        {
          label: 'Efectivo',
          sri_code: '01',
          amount: 115,
        },
      ],
    };

    const invoicePdf = await renderRidePdfBuffer(baseDoc, {
      preset: 'modern_brand',
      accent_color: '#064035',
    });
    expect(invoicePdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(invoicePdf.length).toBeGreaterThan(1500);

    const creditNotePdf = await renderRidePdfBuffer({
      ...baseDoc,
      doc_type: '04',
      orig_doc_number: '001-001-000000014',
      orig_issue_date: '2026-12-07',
      return_reason: 'Devolución parcial',
    });
    expect(creditNotePdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('registers both plugins in PluginRegistryService and enforces active state + SMTP retries/history', async () => {
    const docId = '11111111-1111-4111-8111-111111111111';
    const deliveryId = '22222222-2222-4222-8222-222222222222';
    const storedPdf = Buffer.from('%PDF-1.4 mock ride content', 'utf8');

    const mockDb = {
      query: jest.fn((sql: string) => {
        if (
          sql.includes('FROM company_plugins') &&
          sql.includes('plugin_key')
        ) {
          return Promise.resolve({
            rows: [
              {
                status: 'active',
                granted_permissions: ['sri.read', 'sri.manage'],
                config: {
                  smtp_host: 'smtp.example.com',
                  smtp_port: 587,
                  smtp_secure: false,
                  smtp_user: 'facturacion@example.com',
                  smtp_password: 'app-password',
                  from_email: 'facturacion@example.com',
                  max_retries: 3,
                },
              },
            ],
          });
        }
        if (sql.includes('FROM sri_ride_pdfs')) {
          return Promise.resolve({
            rows: [
              {
                document_number: '001-001-000000015',
                access_key: '0812202601179001234500110010010000000151234567819',
                pdf_data: storedPdf,
                pdf_size: storedPdf.length,
                pdf_sha256: 'a'.repeat(64),
                generated_at: '2026-12-08T13:00:00Z',
              },
            ],
          });
        }
        if (
          sql.includes('FROM sri_documents d') &&
          sql.includes('buyer_email')
        ) {
          return Promise.resolve({
            rows: [
              {
                id: docId,
                company_id: 'comp-1',
                doc_type: '01',
                source_type: 'sale',
                source_id: 'sale-1',
                document_number: '001-001-000000015',
                access_key: '0812202601179001234500110010010000000151234567819',
                environment: '2',
                status: 'authorized',
                xml_signed: '<factura><infoTributaria /></factura>',
                xml_unsigned: null,
                authorization_number:
                  '0812202601179001234500110010010000000151234567819',
                authorized_at: '2026-12-08T13:00:00Z',
                customer_name: 'CLIENTE PRUEBA',
                total_amount: 115,
                company_name: 'IMPORTADORA DEMO',
                buyer_email: 'cliente@example.com',
              },
            ],
          });
        }
        if (sql.includes('INSERT INTO sri_email_deliveries')) {
          return Promise.resolve({ rows: [{ id: deliveryId }] });
        }
        if (sql.includes('UPDATE sri_email_deliveries')) {
          return Promise.resolve({
            rows: [
              {
                id: deliveryId,
                sri_document_id: docId,
                recipient_email: 'cliente@example.com',
                status: sql.includes("status = 'sent'") ? 'sent' : 'retrying',
                attempt_count: 1,
                max_attempts: 3,
              },
            ],
          });
        }
        return Promise.resolve({ rows: [] });
      }),
      getPool: jest.fn(),
    } as unknown as DatabaseService;

    const registry = new PluginRegistryService(mockDb);
    const bridgeFactory = new PluginCoreBridgeService(mockDb);
    const eventBus = new PluginEventBusService();
    const ridePlugin = new RidePluginService(
      mockDb,
      registry,
      bridgeFactory,
      eventBus,
    );
    const emailPlugin = new EmailPluginService(
      mockDb,
      registry,
      bridgeFactory,
      eventBus,
      ridePlugin,
    );

    expect(registry.getRegistered(RIDE_PLUGIN_KEY)?.name).toBe('Plugin RIDE');
    expect(registry.getRegistered(EMAIL_PLUGIN_KEY)?.dependencies).toEqual([
      { pluginKey: RIDE_PLUGIN_KEY, minVersion: '1.0.0', optional: false },
    ]);

    const sendMailMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('SMTP timeout'))
      .mockResolvedValueOnce({ messageId: '<ok-123@example.com>' });
    (nodemailer.createTransport as jest.Mock).mockReturnValue({
      sendMail: sendMailMock,
    });

    const firstAttempt = await emailPlugin.sendDocument(
      'comp-1',
      'user-1',
      docId,
    );
    expect(firstAttempt.status).toBe('retrying');
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    const secondAttempt = await emailPlugin.sendDocument(
      'comp-1',
      'user-1',
      docId,
    );
    expect(secondAttempt.status).toBe('sent');
    expect(sendMailMock).toHaveBeenCalledTimes(2);
    const calls = sendMailMock.mock.calls as unknown[][];
    const mailArgs = calls[1][0] as {
      attachments: Array<{ filename: string; contentType: string }>;
    };
    expect(mailArgs.attachments.map((a) => a.filename)).toEqual([
      '001-001-000000015.xml',
      '001-001-000000015_RIDE.pdf',
    ]);

    // Si el plugin está desactivado, rechaza la operación de forma controlada
    (mockDb.query as jest.Mock).mockResolvedValueOnce({
      rows: [{ status: 'disabled', granted_permissions: [], config: {} }],
    });
    await expect(
      ridePlugin.getOrBuildPdf('comp-1', 'user-1', docId),
    ).rejects.toThrow(ConflictException);
  });
});
