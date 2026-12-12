import * as bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';

export interface RideRenderTemplate {
  preset: 'classic_sri' | 'modern_brand' | 'compact';
  accent_color: string;
  include_company_logo: boolean;
  show_branch_address: boolean;
  show_discount_column: boolean;
  show_tax_breakdown: boolean;
  footer_note: string;
}

export interface RideRenderDocument {
  doc_type: '01' | '04';
  document_number: string;
  access_key: string;
  authorization_number: string | null;
  authorized_at: string | null;
  environment: '1' | '2';
  status: string;
  issue_date: string;
  company_ruc: string;
  company_legal_name: string;
  company_trade_name: string | null;
  company_address: string;
  branch_name: string | null;
  branch_address: string | null;
  accounting_required: boolean;
  special_taxpayer_resolution: string | null;
  withholding_agent_resolution: string | null;
  sri_regime: string | null;
  rimpe_legend: string | null;
  customer_name: string;
  customer_identification: string;
  customer_address: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  orig_doc_number: string | null;
  orig_issue_date: string | null;
  return_reason: string | null;
  total_amount: number;
  logo_data_url?: string | null;
  items: Array<{
    code: string;
    description: string;
    quantity: number;
    unit_price: number;
    discount: number;
    subtotal: number;
    tax_rate: number;
    tax_amount: number;
  }>;
  payments: Array<{
    label: string;
    sri_code: string;
    amount: number;
  }>;
}

const DEFAULT_TEMPLATE: RideRenderTemplate = {
  preset: 'classic_sri',
  accent_color: '#17365D',
  include_company_logo: true,
  show_branch_address: true,
  show_discount_column: true,
  show_tax_breakdown: true,
  footer_note:
    'Gracias por su preferencia. Comprobante electrónico emitido conforme al SRI Ecuador.',
};

export function normalizeRideTemplate(
  raw?: Record<string, unknown> | null,
): RideRenderTemplate {
  const src = raw ?? {};
  const preset =
    src.preset === 'modern_brand' || src.preset === 'compact'
      ? src.preset
      : 'classic_sri';
  const rawColor =
    typeof src.accent_color === 'string' ? src.accent_color.trim() : '';
  const accent_color = /^#[0-9a-fA-F]{6}$/.test(rawColor)
    ? rawColor
    : DEFAULT_TEMPLATE.accent_color;

  return {
    preset,
    accent_color,
    include_company_logo:
      src.include_company_logo !== undefined
        ? Boolean(src.include_company_logo)
        : DEFAULT_TEMPLATE.include_company_logo,
    show_branch_address:
      src.show_branch_address !== undefined
        ? Boolean(src.show_branch_address)
        : DEFAULT_TEMPLATE.show_branch_address,
    show_discount_column:
      src.show_discount_column !== undefined
        ? Boolean(src.show_discount_column)
        : DEFAULT_TEMPLATE.show_discount_column,
    show_tax_breakdown:
      src.show_tax_breakdown !== undefined
        ? Boolean(src.show_tax_breakdown)
        : DEFAULT_TEMPLATE.show_tax_breakdown,
    footer_note:
      typeof src.footer_note === 'string'
        ? src.footer_note.trim().slice(0, 300)
        : DEFAULT_TEMPLATE.footer_note,
  };
}

function money(val: number): string {
  return `$${Number(val || 0).toFixed(2)}`;
}

function formatDate(val: string | null | undefined): string {
  if (!val) return '—';
  return String(val).slice(0, 10);
}

function extractRasterLogo(dataUrl?: string | null): Buffer | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/i.exec(
    dataUrl.trim(),
  );
  if (!match) return null;
  try {
    return Buffer.from(match[2], 'base64');
  } catch {
    return null;
  }
}

async function generateBarcodePng(accessKey: string): Promise<Buffer | null> {
  if (!accessKey || accessKey.length < 10) return null;
  try {
    return await bwipjs.toBuffer({
      bcid: 'code128',
      text: accessKey,
      scale: 2,
      height: 11,
      includetext: false,
    });
  } catch {
    return null;
  }
}

export async function renderRidePdfBuffer(
  data: RideRenderDocument,
  templateInput?: Record<string, unknown> | null,
): Promise<Buffer> {
  const tpl = normalizeRideTemplate(templateInput);
  const compact = tpl.preset === 'compact';
  const modern = tpl.preset === 'modern_brand';
  const barcodePng = await generateBarcodePng(data.access_key);
  const logoBuf = tpl.include_company_logo
    ? extractRasterLogo(data.logo_data_url)
    : null;

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: compact ? 28 : 36,
      info: {
        Title: `RIDE ${data.document_number}`,
        Author: data.company_legal_name,
        Subject: `Comprobante SRI ${data.access_key}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width =
      doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const colGap = 12;
    const colWidth = (width - colGap) / 2;
    const rightColX = left + colWidth + colGap;

    let y = doc.page.margins.top;

    if (modern) {
      doc.save();
      doc.rect(left, y, width, 6).fill(tpl.accent_color);
      doc.restore();
      y += 12;
    }

    // ─── Encabezado izquierdo (Logo + Emisor) ────────────────────────────
    let leftY = y;
    if (logoBuf) {
      try {
        doc.image(logoBuf, left, leftY, { fit: [130, 48] });
        leftY += 54;
      } catch {
        // Si el logo no es válido para PDFKit, continúa sin interrumpir el PDF.
      }
    }

    doc
      .roundedRect(left, leftY, colWidth, 138, 4)
      .strokeColor('#CBD5E1')
      .lineWidth(0.8)
      .stroke();

    let emY = leftY + 8;
    doc
      .font('Helvetica-Bold')
      .fontSize(compact ? 10 : 11)
      .fillColor(tpl.accent_color)
      .text(data.company_trade_name || data.company_legal_name, left + 8, emY, {
        width: colWidth - 16,
      });
    emY = doc.y + 2;

    doc.font('Helvetica').fontSize(8).fillColor('#1E293B');
    doc.text(data.company_legal_name, left + 8, emY, { width: colWidth - 16 });
    emY = doc.y + 2;
    doc.text(`RUC: ${data.company_ruc}`, left + 8, emY, {
      width: colWidth - 16,
    });
    emY = doc.y + 2;
    doc.text(`Matriz: ${data.company_address || '—'}`, left + 8, emY, {
      width: colWidth - 16,
    });
    emY = doc.y + 2;
    if (tpl.show_branch_address && data.branch_address) {
      doc.text(
        `Sucursal${data.branch_name ? ` (${data.branch_name})` : ''}: ${data.branch_address}`,
        left + 8,
        emY,
        { width: colWidth - 16 },
      );
      emY = doc.y + 2;
    }
    doc.text(
      `Obligado a llevar contabilidad: ${data.accounting_required ? 'SI' : 'NO'}`,
      left + 8,
      emY,
      { width: colWidth - 16 },
    );
    if (data.special_taxpayer_resolution) {
      doc.text(
        `Contribuyente Especial Nro.: ${data.special_taxpayer_resolution}`,
        left + 8,
        doc.y + 1,
        { width: colWidth - 16 },
      );
    }
    if (data.withholding_agent_resolution) {
      doc.text(
        `Agente de Retención Res.: ${data.withholding_agent_resolution}`,
        left + 8,
        doc.y + 1,
        { width: colWidth - 16 },
      );
    }
    if (data.rimpe_legend) {
      doc.text(data.rimpe_legend, left + 8, doc.y + 1, {
        width: colWidth - 16,
      });
    }

    // ─── Encabezado derecho (Comprobante + Autorización + Barcode) ─────
    const rightBoxHeight = logoBuf ? 192 : 168;
    doc
      .roundedRect(rightColX, y, colWidth, rightBoxHeight, 4)
      .strokeColor(modern ? tpl.accent_color : '#CBD5E1')
      .lineWidth(modern ? 1.2 : 0.8)
      .stroke();

    let sriY = y + 8;
    const docLabel = data.doc_type === '04' ? 'NOTA DE CRÉDITO' : 'FACTURA';
    doc
      .font('Helvetica-Bold')
      .fontSize(compact ? 10 : 11)
      .fillColor(tpl.accent_color)
      .text(`${docLabel} N.º ${data.document_number}`, rightColX + 8, sriY, {
        width: colWidth - 16,
      });
    sriY = doc.y + 4;

    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#475569');
    doc.text('NÚMERO DE AUTORIZACIÓN', rightColX + 8, sriY, {
      width: colWidth - 16,
    });
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor('#0F172A')
      .text(
        data.authorization_number || 'PENDIENTE DE AUTORIZACIÓN',
        rightColX + 8,
        doc.y + 1,
        { width: colWidth - 16 },
      );

    sriY = doc.y + 4;
    doc
      .fontSize(8)
      .fillColor('#1E293B')
      .text(
        `Fecha Autorización: ${data.authorized_at ? data.authorized_at.slice(0, 19).replace('T', ' ') : 'Pendiente'}`,
        rightColX + 8,
        sriY,
        { width: colWidth - 16 },
      );
    doc.text(
      `Ambiente: ${data.environment === '2' ? 'PRODUCCIÓN' : 'PRUEBAS'}   ·   Emisión: NORMAL`,
      rightColX + 8,
      doc.y + 2,
      { width: colWidth - 16 },
    );

    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor('#475569')
      .text('CLAVE DE ACCESO', rightColX + 8, doc.y + 4, {
        width: colWidth - 16,
      });
    if (barcodePng) {
      doc.image(barcodePng, rightColX + 8, doc.y + 2, {
        width: colWidth - 16,
        height: 28,
      });
      doc.y += 31;
    }
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor('#0F172A')
      .text(data.access_key, rightColX + 8, doc.y + 1, {
        width: colWidth - 16,
        align: 'center',
      });

    y = Math.max(leftY + 138, y + rightBoxHeight) + 12;

    if (data.status !== 'authorized') {
      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor('#B45309')
        .text(
          'DOCUMENTO EN MODO BORRADOR / PRUEBAS — SIN VALIDEZ TRIBUTARIA HASTA AUTORIZACIÓN DEL SRI',
          left,
          y,
          { width, align: 'center' },
        );
      y = doc.y + 8;
    }

    // ─── Bloque Cliente / Comprador ─────────────────────────────────────
    const buyerBoxH = data.doc_type === '04' ? 68 : 48;
    doc
      .roundedRect(left, y, width, buyerBoxH, 4)
      .strokeColor('#CBD5E1')
      .lineWidth(0.8)
      .stroke();

    doc.font('Helvetica').fontSize(8.5).fillColor('#0F172A');
    doc.text(
      `Razón Social / Nombres: ${data.customer_name || 'CONSUMIDOR FINAL'}`,
      left + 8,
      y + 7,
      { width: width * 0.65 },
    );
    doc.text(
      `Fecha Emisión: ${formatDate(data.issue_date)}`,
      left + width * 0.68,
      y + 7,
      { width: width * 0.3 },
    );
    doc.text(
      `Identificación: ${data.customer_identification || '9999999999999'}`,
      left + 8,
      y + 21,
      { width: width * 0.4 },
    );
    doc.text(
      `Correo: ${data.customer_email || '—'}   ·   Tel: ${data.customer_phone || '—'}`,
      left + width * 0.42,
      y + 21,
      { width: width * 0.56 },
    );
    if (data.customer_address) {
      doc.text(`Dirección: ${data.customer_address}`, left + 8, y + 34, {
        width: width - 16,
      });
    }
    if (data.doc_type === '04') {
      doc.text(
        `Comprobante que modifica: Factura ${data.orig_doc_number || '—'} (${formatDate(data.orig_issue_date)}) · Motivo: ${data.return_reason || 'Devolución'}`,
        left + 8,
        y + 49,
        { width: width - 16 },
      );
    }

    y += buyerBoxH + 12;

    // ─── Tabla de detalles ───────────────────────────────────────────────
    const drawTableHeader = (topY: number) => {
      doc.save();
      doc.rect(left, topY, width, 20).fill(tpl.accent_color);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      doc.text('Código', left + 6, topY + 6, { width: 64 });
      doc.text('Descripción', left + 74, topY + 6, {
        width: tpl.show_discount_column ? 186 : 230,
      });
      doc.text('Cant.', left + 266, topY + 6, { width: 42, align: 'right' });
      doc.text('P. Unit.', left + 312, topY + 6, { width: 54, align: 'right' });
      if (tpl.show_discount_column) {
        doc.text('Desc.', left + 370, topY + 6, { width: 44, align: 'right' });
      }
      doc.text('IVA', left + 418, topY + 6, { width: 34, align: 'right' });
      doc.text('Total', left + 456, topY + 6, {
        width: width - 462,
        align: 'right',
      });
      doc.restore();
      return topY + 22;
    };

    y = drawTableHeader(y);
    const bottomLimit = doc.page.height - doc.page.margins.bottom - 140;

    let sub15 = 0;
    let sub0 = 0;
    let totalDiscount = 0;
    let totalTax = 0;

    for (const item of data.items) {
      if (y > bottomLimit) {
        doc.addPage();
        y = drawTableHeader(doc.page.margins.top);
      }

      const rate = Number(item.tax_rate || 0);
      const sub = Number(item.subtotal || 0);
      const tax = Number(item.tax_amount || 0);
      const disc = Number(item.discount || 0);
      if (rate > 0) sub15 += sub;
      else sub0 += sub;
      totalDiscount += disc;
      totalTax += tax;

      doc
        .font('Helvetica')
        .fontSize(compact ? 7.5 : 8)
        .fillColor('#0F172A');
      const descWidth = tpl.show_discount_column ? 186 : 230;
      const descHeight = doc.heightOfString(item.description, {
        width: descWidth,
      });
      const rowHeight = Math.max(16, descHeight + 6);

      doc.text(item.code || 'ITEM', left + 6, y + 3, { width: 64 });
      doc.text(item.description, left + 74, y + 3, { width: descWidth });
      doc.text(String(item.quantity), left + 266, y + 3, {
        width: 42,
        align: 'right',
      });
      doc.text(money(item.unit_price), left + 312, y + 3, {
        width: 54,
        align: 'right',
      });
      if (tpl.show_discount_column) {
        doc.text(money(disc), left + 370, y + 3, { width: 44, align: 'right' });
      }
      doc.text(`${rate.toFixed(0)}%`, left + 418, y + 3, {
        width: 34,
        align: 'right',
      });
      doc.text(money(sub), left + 456, y + 3, {
        width: width - 462,
        align: 'right',
      });

      y += rowHeight;
      doc
        .moveTo(left, y)
        .lineTo(left + width, y)
        .strokeColor('#E2E8F0')
        .lineWidth(0.5)
        .stroke();
    }

    y += 12;
    if (y > doc.page.height - doc.page.margins.bottom - 120) {
      doc.addPage();
      y = doc.page.margins.top;
    }

    // ─── Formas de Pago (Izquierda) + Totales (Derecha) ─────────────────
    const payWidth = width * 0.54;
    const totX = left + payWidth + 14;
    const totWidth = width - payWidth - 14;

    doc
      .roundedRect(left, y, payWidth, 78, 4)
      .strokeColor('#CBD5E1')
      .lineWidth(0.8)
      .stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor(tpl.accent_color)
      .text('FORMAS DE PAGO', left + 8, y + 7);
    doc.font('Helvetica').fontSize(8).fillColor('#1E293B');
    let payY = y + 22;
    const payments = data.payments.length
      ? data.payments
      : [
          {
            sri_code: '01',
            label: 'Sin utilización del sistema financiero',
            amount: data.total_amount,
          },
        ];
    for (const p of payments.slice(0, 4)) {
      doc.text(`${p.sri_code} · ${p.label}`, left + 8, payY, {
        width: payWidth - 82,
      });
      doc.text(money(p.amount), left + payWidth - 72, payY, {
        width: 64,
        align: 'right',
      });
      payY += 13;
    }

    doc
      .roundedRect(totX, y, totWidth, 92, 4)
      .strokeColor('#CBD5E1')
      .lineWidth(0.8)
      .stroke();
    let tY = y + 7;
    const drawTotRow = (label: string, val: string, bold = false) => {
      doc
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(bold ? 9.5 : 8)
        .fillColor(bold ? tpl.accent_color : '#1E293B')
        .text(label, totX + 8, tY, { width: totWidth - 78 });
      doc.text(val, totX + totWidth - 72, tY, { width: 64, align: 'right' });
      tY += bold ? 16 : 13;
    };

    if (tpl.show_tax_breakdown) {
      drawTotRow('SUBTOTAL IVA DIFERENTE 0%', money(sub15));
      drawTotRow('SUBTOTAL 0%', money(sub0));
    } else {
      drawTotRow('SUBTOTAL SIN IMPUESTOS', money(sub15 + sub0));
    }
    drawTotRow('TOTAL DESCUENTO', money(totalDiscount));
    drawTotRow('IVA', money(totalTax));
    drawTotRow('VALOR TOTAL', money(data.total_amount), true);

    y += 106;
    if (tpl.footer_note) {
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor('#64748B')
        .text(tpl.footer_note, left, y, { width, align: 'center' });
    }

    doc.end();
  });
}
