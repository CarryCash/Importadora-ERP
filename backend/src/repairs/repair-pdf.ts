import * as bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';
import { CHECK_VALUES, CHECKLIST, STATUS_LABELS, type RepairStatus } from './repair-rules';

export type RepairDoc = 'intake' | 'report' | 'delivery';

export const DOC_TITLES: Record<RepairDoc, string> = {
  intake: 'Orden de recepción de equipo',
  report: 'Informe técnico',
  delivery: 'Acta de entrega y garantía',
};

const INK = '#1E293B';
const MUTED = '#64748B';
const LINE = '#CBD5E1';
const ACCENT = '#1F3A5F';

function fmtDate(value: unknown) {
  if (!value) return '—';
  const d = new Date(String(value));
  return d.toLocaleString('es-EC', { timeZone: 'America/Guayaquil', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function fmtDay(value: Date) {
  return value.toLocaleDateString('es-EC', { timeZone: 'America/Guayaquil', day: '2-digit', month: '2-digit', year: 'numeric' });
}
function fmtMoney(value: unknown) {
  return value === null || value === undefined || value === '' ? '—' : `$ ${Number(value).toFixed(2)}`;
}
function dataUrlBuffer(value: unknown): Buffer | null {
  if (typeof value !== 'string') return null;
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(value);
  return m ? Buffer.from(m[2], 'base64') : null;
}

async function qrPng(text: string): Promise<Buffer | null> {
  try {
    return await bwipjs.toBuffer({ bcid: 'qrcode', text, scale: 3, eclevel: 'M' } as any);
  } catch {
    return null;
  }
}

/** Genera uno de los tres documentos de la orden. `data` viene de RepairsService.forPdf. */
export async function renderRepairPdf(kind: RepairDoc, data: any): Promise<Buffer> {
  const { order: o, company, customer, findings, settings } = data;
  const qr = await qrPng(o.number);
  const logo = dataUrlBuffer(company?.logo);

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `${DOC_TITLES[kind]} ${o.number}`, Author: company?.trade_name || company?.legal_name || '' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = doc.page.height - doc.page.margins.bottom;
    const ensure = (h: number) => {
      if (doc.y + h > bottom) doc.addPage();
    };
    const section = (title: string) => {
      ensure(40);
      doc.moveDown(0.6);
      const y = doc.y;
      doc.rect(left, y, width, 16).fill('#EEF2F7');
      doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(9).text(title.toUpperCase(), left + 6, y + 4, { width: width - 12 });
      doc.y = y + 22;
      doc.fillColor(INK).font('Helvetica').fontSize(9);
    };
    const pairs = (rows: Array<[string, string]>) => {
      const colW = width / 2;
      for (let i = 0; i < rows.length; i += 2) {
        ensure(16);
        const y = doc.y;
        let maxY = y;
        for (let j = 0; j < 2 && i + j < rows.length; j++) {
          const [label, value] = rows[i + j];
          const x = left + j * colW;
          doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED).text(label, x, y, { width: 92 });
          doc.font('Helvetica').fontSize(9).fillColor(INK).text(value || '—', x + 94, y, { width: colW - 100 });
          maxY = Math.max(maxY, doc.y);
        }
        doc.y = maxY + 3;
      }
      doc.x = left;
    };
    const paragraph = (value: string, size = 9) => {
      ensure(20);
      doc.font('Helvetica').fontSize(size).fillColor(INK).text(value, left, doc.y, { width });
    };
    const photos = (list: Buffer[], max: number) => {
      const shown = list.slice(0, max);
      if (!shown.length) return;
      const size = 120;
      const gap = 8;
      const perRow = Math.floor((width + gap) / (size + gap));
      for (let i = 0; i < shown.length; i += perRow) {
        ensure(size + 10);
        const y = doc.y + 4;
        shown.slice(i, i + perRow).forEach((buf, j) => {
          const x = left + j * (size + gap);
          try {
            doc.image(buf, x, y, { fit: [size, size], align: 'center', valign: 'center' });
          } catch {
            doc.fontSize(7).fillColor(MUTED).text('Foto no legible', x, y + 50, { width: size, align: 'center' });
          }
          doc.rect(x, y, size, size).strokeColor(LINE).lineWidth(0.5).stroke();
        });
        doc.y = y + size + 6;
      }
      if (list.length > max) doc.fontSize(8).fillColor(MUTED).text(`… y ${list.length - max} foto(s) más en el sistema.`, left, doc.y, { width });
      doc.x = left;
    };
    const signatureBlock = (leftLabel: string, rightLabel: string, sign: Buffer | null, leftName: string | null) => {
      ensure(95);
      doc.moveDown(1.2);
      const y = doc.y;
      const w = (width - 40) / 2;
      if (sign) {
        try {
          doc.image(sign, left + 10, y, { fit: [w - 20, 55] });
        } catch {
          /* firma ilegible: queda la línea */
        }
      }
      const lineY = y + 60;
      doc.moveTo(left, lineY).lineTo(left + w, lineY).strokeColor(INK).lineWidth(0.6).stroke();
      doc.moveTo(left + w + 40, lineY).lineTo(left + width, lineY).stroke();
      doc.font('Helvetica').fontSize(8).fillColor(INK);
      doc.text(leftName ? `${leftLabel}: ${leftName}` : leftLabel, left, lineY + 4, { width: w, align: 'center' });
      doc.text(rightLabel, left + w + 40, lineY + 4, { width: w, align: 'center' });
      doc.y = lineY + 30;
      doc.x = left;
    };

    // ── Encabezado ──
    const top = doc.y;
    let textX = left;
    if (logo) {
      try {
        doc.image(logo, left, top, { fit: [70, 50] });
        textX = left + 80;
      } catch {
        /* sin logo */
      }
    }
    doc.font('Helvetica-Bold').fontSize(13).fillColor(ACCENT).text(company?.trade_name || company?.legal_name || '', textX, top, { width: width - (textX - left) - 100 });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED);
    const companyLines = [company?.legal_name && company?.trade_name && company.legal_name !== company.trade_name ? company.legal_name : null, company?.tax_id ? `RUC ${company.tax_id}` : null, company?.main_address, [company?.phone, company?.email].filter(Boolean).join(' · ')].filter(Boolean);
    for (const line of companyLines) doc.text(String(line), textX, doc.y, { width: width - (textX - left) - 100 });
    if (qr) doc.image(qr, left + width - 80, top, { fit: [80, 80] });
    doc.font('Helvetica').fontSize(7).fillColor(MUTED).text('Escanee para abrir la orden', left + width - 95, top + 82, { width: 110, align: 'center' });
    doc.y = Math.max(doc.y, top + 96);
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(ACCENT).lineWidth(1.2).stroke();
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(DOC_TITLES[kind], left, doc.y, { width, continued: false });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`Orden ${o.number} · Recibido el ${fmtDate(o.created_at)} · Estado: ${STATUS_LABELS[o.status as RepairStatus] ?? o.status}`, left, doc.y, { width });

    section('Cliente y equipo');
    pairs([
      ['Cliente', customer?.name ?? ''],
      ['Cédula / RUC', customer?.identification_number ?? ''],
      ['WhatsApp', o.contact_phone ?? ''],
      ['Técnico', o.technician_name ?? 'Por asignar'],
      ['Equipo', `${o.brand} ${o.model}`],
      ['IMEI / serie', o.imei ?? ''],
      ['Color', o.color ?? ''],
      ['Accesorios', o.accessories ?? 'Ninguno'],
    ]);

    const intake = findings.find((f: any) => f.kind === 'intake');

    if (kind === 'intake') {
      section('Falla que reporta el cliente');
      paragraph(o.reported_issue);
      section('Estado del equipo al recibirlo');
      const checks = o.intake_checklist ?? {};
      const items = CHECKLIST.filter((c) => checks[c.key]);
      if (!items.length) paragraph('No se registró la revisión.');
      const colW = width / 2;
      for (let i = 0; i < items.length; i += 2) {
        ensure(14);
        const y = doc.y;
        for (let j = 0; j < 2 && i + j < items.length; j++) {
          const c = items[i + j];
          const value = checks[c.key] as keyof typeof CHECK_VALUES;
          doc.font('Helvetica').fontSize(9).fillColor(INK).text(c.label, left + j * colW, y, { width: colW - 90 });
          doc.font('Helvetica-Bold').fillColor(value === 'falla' ? '#B91C1C' : value === 'ok' ? '#15803D' : MUTED).text(CHECK_VALUES[value], left + j * colW + colW - 88, y, { width: 84 });
        }
        doc.y = y + 13;
      }
      doc.x = left;
      if (o.intake_notes) {
        doc.moveDown(0.3);
        paragraph(`Observaciones: ${o.intake_notes}`);
      }
      if (intake?.photos?.length) {
        section(`Fotos al recibir (${intake.photos.length})`);
        photos(intake.photos, 8);
      }
      section('Valores');
      pairs([
        ['Precio estimado', fmtMoney(o.estimated_price)],
        ['Anticipo', fmtMoney(o.advance)],
        ['Garantía', `${o.warranty_days} días desde la entrega`],
        ['Recibido por', o.created_by_name ?? ''],
      ]);
      section('Condiciones del servicio');
      String(o.conditions_text ?? '')
        .split('\n')
        .filter((l: string) => l.trim())
        .forEach((line: string, i: number) => paragraph(`${i + 1}. ${line.trim()}`, 8));
      signatureBlock('Firma del cliente', 'Firma y sello del local', dataUrlBuffer(o.signature), o.signed_name);
    }

    if (kind === 'report') {
      section('Falla que reporta el cliente');
      paragraph(o.reported_issue);
      const list = findings.filter((f: any) => f.kind === 'finding' || f.kind === 'repair');
      section('Hallazgos y trabajos');
      if (!list.length) paragraph('Aún no hay hallazgos registrados.');
      for (const f of list) {
        ensure(40);
        doc.moveDown(0.3);
        doc.font('Helvetica-Bold').fontSize(10).fillColor(f.kind === 'finding' ? '#B45309' : '#15803D').text(`${f.kind === 'finding' ? 'Hallazgo' : 'Trabajo realizado'}: ${f.title}`, left, doc.y, { width });
        doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`${fmtDate(f.created_at)} · ${f.created_by_name ?? ''}${f.notified_at ? ` · Avisado al cliente el ${fmtDate(f.notified_at)}` : ''}`, left, doc.y, { width });
        if (f.description) paragraph(f.description);
        photos(f.photos ?? [], 6);
      }
      section('Respuesta del cliente');
      paragraph(o.approved_at ? `Aprobó continuar el ${fmtDate(o.approved_at)}: ${o.approval_note ?? ''}` : o.approval_note ? `No aprobó: ${o.approval_note}` : 'Sin respuesta registrada.');
      doc.moveDown(0.5);
      paragraph('Las fechas, horas y fotos de este informe se guardaron en el sistema en el momento del registro y no se pueden modificar.', 7.5);
    }

    if (kind === 'delivery') {
      const delivered = o.status === 'delivered';
      section(delivered ? 'Trabajo realizado' : 'Devolución');
      const work = findings.filter((f: any) => f.kind === 'repair');
      if (work.length) work.forEach((f: any) => paragraph(`• ${f.title}${f.description ? `: ${f.description}` : ''}`));
      else paragraph(delivered ? 'Reparación según la orden.' : 'El equipo se devuelve sin reparar.');
      const found = findings.filter((f: any) => f.kind === 'finding');
      if (found.length) {
        section('Hallazgos informados al cliente');
        found.forEach((f: any) => paragraph(`• ${f.title} (${fmtDate(f.created_at)}${f.notified_at ? `, avisado el ${fmtDate(f.notified_at)}` : ''})`));
      }
      section('Entrega');
      const until = o.delivered_at && o.warranty_days > 0 ? new Date(new Date(o.delivered_at).getTime() + o.warranty_days * 86400000) : null;
      pairs([
        ['Entregado el', fmtDate(o.delivered_at)],
        ['Retira', o.received_by_name ?? ''],
        ['Precio final', fmtMoney(o.final_price)],
        ['Anticipo', fmtMoney(o.advance)],
        ['Saldo', o.final_price !== null ? fmtMoney(Math.max(0, Number(o.final_price) - Number(o.advance ?? 0))) : '—'],
        ['Garantía', delivered && o.warranty_days > 0 ? `${o.warranty_days} días, hasta el ${fmtDay(until!)}` : 'Sin garantía'],
      ]);
      if (o.delivery_note) paragraph(`Observaciones: ${o.delivery_note}`);
      if (delivered && o.warranty_days > 0) {
        section('Condiciones de la garantía');
        paragraph(settings?.warrantyTerms ?? '', 8);
      }
      doc.moveDown(0.3);
      paragraph('El cliente declara que recibe el equipo y que lo revisó en el local.', 8);
      signatureBlock('Firma de quien retira', o.delivered_by_name ? `Entregado por: ${o.delivered_by_name}` : 'Entregado por', null, o.received_by_name);
    }

    doc.end();
  });
}
