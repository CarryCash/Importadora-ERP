import * as bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';
import { CHECKLIST, NOTICE_METHODS, STATUS_LABELS, checkText, readCheck, type RepairStatus } from './repair-rules';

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
function fmtDayOnly(value: unknown) {
  if (!value) return '—';
  const s = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const [y, m, d] = s.split('-');
  return `${d}/${m}/${y}`;
}
const CHANNELS: Record<string, string> = { whatsapp: 'WhatsApp', presencial: 'en persona', llamada: 'llamada' };
const DOC_SHORT: Record<string, string> = { intake: 'Orden de recepción', report: 'Informe técnico', delivery: 'Acta de entrega' };
export interface PdfPhoto {
  data: Buffer;
  sha256?: string;
  created_at?: Date | string;
  created_by_name?: string | null;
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
  const qr = settings?.showQr === false ? null : await qrPng(o.number);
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
    /** Fotos con su constancia: hora del servidor, quién la subió y huella SHA-256 (primeros 16). */
    const photos = (list: PdfPhoto[], max: number) => {
      const shown = list.slice(0, max);
      if (!shown.length) return;
      const size = 120;
      const gap = 8;
      const caption = 22;
      const perRow = Math.floor((width + gap) / (size + gap));
      for (let i = 0; i < shown.length; i += perRow) {
        ensure(size + caption + 10);
        const y = doc.y + 4;
        shown.slice(i, i + perRow).forEach((photo, j) => {
          const x = left + j * (size + gap);
          try {
            doc.image(photo.data, x, y, { fit: [size, size], align: 'center', valign: 'center' });
          } catch {
            doc.fontSize(7).fillColor(MUTED).text('Foto no legible', x, y + 50, { width: size, align: 'center' });
          }
          doc.rect(x, y, size, size).strokeColor(LINE).lineWidth(0.5).stroke();
          doc.font('Helvetica').fontSize(5.5).fillColor(MUTED);
          doc.text(`${fmtDate(photo.created_at)} · ${photo.created_by_name ?? ''}`, x, y + size + 2, { width: size, lineBreak: false, ellipsis: true });
          if (photo.sha256) doc.text(`SHA-256 ${photo.sha256.slice(0, 16)}…`, x, y + size + 9, { width: size, lineBreak: false });
        });
        doc.y = y + size + caption;
      }
      if (list.length > max) doc.fontSize(8).fillColor(MUTED).text(`… y ${list.length - max} foto(s) más en el sistema.`, left, doc.y, { width });
      doc.x = left;
    };
    /** Sin firmas manuscritas: constancia de quién registró y cuándo. */
    const constancia = (rows: Array<[string, string]>) => {
      ensure(110);
      doc.moveDown(1);
      const y = doc.y;
      const lines = 'Este documento contiene las condiciones observadas, hallazgos técnicos y evidencias fotográficas registradas durante el servicio. Los registros originales conservan su fecha, hora y responsable de creación; no se modifican ni se borran, y cualquier corrección queda como un registro nuevo.';
      doc.font('Helvetica').fontSize(8);
      const textH = doc.heightOfString(lines, { width: width - 20 });
      const rowsH = Math.ceil(rows.length / 2) * 13;
      const h = 26 + textH + 8 + rowsH;
      doc.rect(left, y, width, h).strokeColor(ACCENT).lineWidth(0.8).stroke();
      doc.font('Helvetica-Bold').fontSize(9).fillColor(ACCENT).text('CONSTANCIA DEL REGISTRO', left + 10, y + 8, { width: width - 20 });
      doc.font('Helvetica').fontSize(8).fillColor(INK).text(lines, left + 10, y + 22, { width: width - 20 });
      doc.y = y + 26 + textH + 4;
      const colW = (width - 20) / 2;
      for (let i = 0; i < rows.length; i += 2) {
        const ry = doc.y;
        for (let k = 0; k < 2 && i + k < rows.length; k++) {
          const [label, value] = rows[i + k];
          doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text(`${label}: `, left + 10 + k * colW, ry, { continued: true, width: colW - 6 });
          doc.font('Helvetica').fillColor(INK).text(value || '—');
        }
        doc.y = ry + 13;
      }
      doc.y = y + h + 6;
      doc.x = left;
    };
    const noticesList = (notices: any[]) => {
      const sent = (notices ?? []).filter((n: any) => n.kind === 'sent');
      if (!sent.length) return;
      section('Avisos al cliente');
      for (const n of sent) {
        const conf = notices.filter((c: any) => c.parent_id === n.id);
        ensure(26);
        const docText = n.document_kind ? ` · ${DOC_SHORT[n.document_kind]} v${n.document_version}` : '';
        paragraph(`• ${fmtDate(n.created_at)} · ${NOTICE_METHODS[n.method as keyof typeof NOTICE_METHODS] ?? n.method}${n.destination ? ` al ${n.destination}` : ''}${docText} · registró ${n.created_by_name ?? ''}`, 8);
        doc.font('Helvetica').fontSize(7.5).fillColor(conf.length ? '#15803D' : MUTED).text(
          conf.length ? `   Recepción confirmada el ${fmtDate(conf[0].created_at)} (${NOTICE_METHODS[conf[0].method as keyof typeof NOTICE_METHODS] ?? conf[0].method})` : '   Aviso registrado; el cliente aún no confirma que lo recibió.',
          left,
          doc.y,
          { width },
        );
      }
    };

    // ── Encabezado ──
    const top = doc.y;
    let textX = left;
    if (logo) {
      try {
        // Logo subido en Configuración → Apariencia, en el mismo lugar del encabezado, junto al nombre.
        doc.image(logo, left, top, { fit: [110, 60] });
        textX = left + 120;
      } catch {
        /* sin logo */
      }
    }
    const textWidth = width - (textX - left) - (qr ? 100 : 0);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(ACCENT).text(company?.trade_name || company?.legal_name || '', textX, top, { width: textWidth });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED);
    const companyLines = [company?.legal_name && company?.trade_name && company.legal_name !== company.trade_name ? company.legal_name : null, company?.tax_id ? `RUC ${company.tax_id}` : null, company?.main_address, [company?.phone, company?.email].filter(Boolean).join(' · ')].filter(Boolean);
    for (const line of companyLines) doc.text(String(line), textX, doc.y, { width: textWidth });
    if (qr) {
      doc.image(qr, left + width - 80, top, { fit: [80, 80] });
      doc.font('Helvetica').fontSize(7).fillColor(MUTED).text('Uso interno del ERP', left + width - 95, top + 82, { width: 110, align: 'center' });
    }
    doc.y = Math.max(doc.y, top + (qr ? 96 : logo ? 66 : 0));
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(ACCENT).lineWidth(1.2).stroke();
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(DOC_TITLES[kind], left, doc.y, { width, continued: false });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`Orden ${o.number} · Recibido el ${fmtDate(o.created_at)} · Estado: ${STATUS_LABELS[o.status as RepairStatus] ?? o.status}`, left, doc.y, { width });

    section('Cliente y equipo');
    pairs([
      ['Cliente', customer?.name ?? ''],
      ['Cédula / RUC', customer?.identification_number ?? ''],
      ['WhatsApp', o.contact_phone || 'No dejó número'],
      ['Técnico', o.technician_name ?? 'Por asignar'],
      ['Equipo', `${o.brand} ${o.model}`],
      ['IMEI / serie', o.imei ?? ''],
      ['Color', o.color ?? ''],
      ['Accesorios', o.accessories ?? 'Ninguno'],
    ]);
    const corrections = findings.filter((f: any) => f.kind === 'correction');
    const correctionOf = (id: string) => corrections.filter((c: any) => c.corrects_id === id);
    const showCorrections = (id: string) =>
      correctionOf(id).forEach((c: any) => {
        ensure(20);
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#B45309').text(`Corrección (${fmtDate(c.created_at)}, ${c.created_by_name ?? ''}): `, left + 10, doc.y, { width: width - 10, continued: true });
        doc.font('Helvetica').fillColor(INK).text(`${c.title}${c.description ? ` — ${c.description}` : ''}`);
        photos(c.photos ?? [], 4);
      });

    const intake = findings.find((f: any) => f.kind === 'intake');

    if (kind === 'intake') {
      section('Falla que reporta el cliente');
      paragraph(o.reported_issue);
      section('Estado del equipo al recibirlo');
      const checks = o.intake_checklist ?? {};
      const items = CHECKLIST.filter((c) => readCheck(checks[c.key]));
      if (!items.length) paragraph(o.intake_source === 'pos' ? 'Recibido en la Caja: la revisión la completa el técnico (consta en el informe técnico).' : 'No se registró la revisión.');
      else if (o.intake_source === 'pos' && o.intake_reviewed_at) paragraph(`Recibido en la Caja. Revisión completada por el técnico el ${fmtDate(o.intake_reviewed_at)}.`, 7.5);
      // Una fila por punto: qué se revisó y cómo (a la vista o con una prueba).
      for (const c of items) {
        ensure(13);
        const y = doc.y;
        const entry = readCheck(checks[c.key]);
        doc.font('Helvetica').fontSize(8.5).fillColor(INK).text(c.label, left, y, { width: width * 0.55 });
        doc.font('Helvetica-Bold').fillColor(entry?.r === 'falla' ? '#B91C1C' : entry?.r === 'ok' ? '#15803D' : MUTED).text(checkText(entry), left + width * 0.56, y, { width: width * 0.44 });
        doc.y = y + 12;
      }
      doc.x = left;
      doc.moveDown(0.2);
      paragraph('«Inspección visual» describe lo que se ve por fuera sin abrir el equipo; no descarta daños internos (por ejemplo, humedad interna).', 7);
      doc.moveDown(0.3);
      if (o.test_accessories) paragraph(`Cargador, cable o accesorio usado en las pruebas: ${o.test_accessories}`);
      if (o.intake_notes) {
        doc.moveDown(0.3);
        paragraph(`Observaciones: ${o.intake_notes}`);
      }
      if (intake?.photos?.length) {
        section(`Fotos al recibir (${intake.photos.length})`);
        photos(intake.photos, 8);
      }
      if (intake) showCorrections(intake.id);
      section('Valores');
      pairs([
        ['Precio estimado', fmtMoney(o.estimated_price)],
        [o.intake_source === 'pos' ? 'Pagado' : 'Anticipo', fmtMoney(o.paid ?? o.advance)],
        ['Garantía', `${o.warranty_days} días desde la entrega`],
        ['Recibido por', o.created_by_name ?? ''],
      ]);
      section('Condiciones del servicio');
      String(o.conditions_text ?? '')
        .split('\n')
        .filter((l: string) => l.trim())
        .forEach((line: string, i: number) => paragraph(`${i + 1}. ${line.trim()}`, 8));
      section('Aviso de privacidad');
      String(data.privacy ?? '')
        .split('\n')
        .filter((l: string) => l.trim())
        .forEach((line: string) => paragraph(line.trim(), 7.5));
      constancia([
        ['Recibió', o.created_by_name ?? ''],
        ['Fecha y hora', fmtDate(o.created_at)],
        ['Aviso de privacidad informado', o.privacy_informed ? `Sí${o.privacy_notice_version ? ` (versión ${o.privacy_notice_version})` : ''}` : 'No registrado'],
        ['Orden', o.number],
      ]);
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
        const head = f.kind === 'finding' ? 'Hallazgo' : f.kind === 'approval' ? 'Respuesta del cliente' : 'Trabajo realizado';
        doc.font('Helvetica-Bold').fontSize(10).fillColor(f.kind === 'finding' ? '#B45309' : f.kind === 'approval' ? ACCENT : '#15803D').text(`${head}: ${f.title}`, left, doc.y, { width });
        doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`${fmtDate(f.created_at)} · ${f.created_by_name ?? ''}${f.notified_at ? ` · Avisado al cliente el ${fmtDate(f.notified_at)}` : ''}`, left, doc.y, { width });
        if (f.description) paragraph(f.description);
        photos(f.photos ?? [], 6);
        showCorrections(f.id);
      }
      section('Aprobación del cliente');
      if (o.approved_at) {
        pairs([
          ['Resultado', 'Aprobado'],
          ['Fecha y hora', fmtDate(o.approved_at)],
          ['Medio', CHANNELS[o.approval_channel] ?? 'No indicado'],
          ['Precio autorizado', fmtMoney(o.approved_price ?? o.estimated_price)],
          ['Registró', o.approved_by_name ?? ''],
        ]);
        if (o.approval_note) paragraph(`Respuesta: ${o.approval_note}`);
      } else if (o.approval_note) {
        pairs([
          ['Resultado', 'No aprobado'],
          ['Medio', CHANNELS[o.approval_channel] ?? 'No indicado'],
        ]);
        paragraph(`Respuesta: ${o.approval_note}`);
      } else paragraph('Sin respuesta registrada.');
      // Evidencia de la respuesta (captura del chat), con su constancia.
      for (const r of findings.filter((f: any) => f.kind === 'approval')) {
        photos(r.photos ?? [], 4);
        showCorrections(r.id);
      }
      noticesList(data.notices);
      constancia([
        ['Técnico', o.technician_name ?? 'Por asignar'],
        ['Informe generado', fmtDate(new Date())],
        ['Orden', o.number],
        ['Estado', STATUS_LABELS[o.status as RepairStatus] ?? o.status],
      ]);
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
      const until = o.warranty_expires_on ?? (o.delivered_at && o.warranty_days > 0 ? new Date(new Date(o.delivered_at).getTime() + o.warranty_days * 86400000) : null);
      pairs([
        ['Entregado el', fmtDate(o.delivered_at)],
        ['Retira', o.received_by_name ?? ''],
        ['Precio final', fmtMoney(o.final_price)],
        ['Pagado', fmtMoney(o.paid ?? o.advance)],
        ['Saldo', o.final_price !== null ? fmtMoney(Math.max(0, Number(o.final_price) - Number(o.paid ?? o.advance ?? 0))) : '—'],
        ['Garantía', delivered && o.warranty_days > 0 ? `${o.warranty_days} días desde la entrega` : 'Sin garantía'],
        ['Vence el', delivered && o.warranty_days > 0 && until ? (until instanceof Date && !o.warranty_expires_on ? fmtDay(until) : fmtDayOnly(until)) : '—'],
      ]);
      if (o.delivery_note) paragraph(`Observaciones: ${o.delivery_note}`);
      if (delivered && o.warranty_days > 0) {
        section('Condiciones de la garantía');
        paragraph(settings?.warrantyTerms ?? '', 8);
      }
      noticesList(data.notices);
      constancia([
        ['Retiró', o.received_by_name ?? ''],
        ['Entregó', o.delivered_by_name ?? ''],
        ['Fecha y hora', fmtDate(o.delivered_at)],
        ['Orden', o.number],
      ]);
    }

    doc.end();
  });
}
