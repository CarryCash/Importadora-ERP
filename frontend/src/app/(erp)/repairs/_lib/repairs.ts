import { getSessionToken } from '@/lib/api/session';
import type { Tone } from '@/components/ui';

/* Servicio técnico (D87, evidencia D88): tipos y utilidades compartidas por las pantallas. */

/** Nunca se registra el PIN, patrón o contraseña del cliente (misma regla que el servidor). */
export function containsUnlockCode(text: string) {
  return /(\bpin\b|\bclave\b|contrase(ñ|n)a|patr[oó]n|password|c[oó]digo de desbloqueo)\s*(del?\s+\w+\s*)?[:=]?\s*\d[\d\s.-]{2,}/i.test(text);
}

export type RepairStatus = 'received' | 'diagnosing' | 'waiting_approval' | 'repairing' | 'ready' | 'delivered' | 'returned' | 'cancelled';

export const STATUS: Record<RepairStatus, { label: string; tone: Tone }> = {
  received: { label: 'Recibido', tone: 'neutral' },
  diagnosing: { label: 'En diagnóstico', tone: 'info' },
  waiting_approval: { label: 'Esperando aprobación', tone: 'warning' },
  repairing: { label: 'En reparación', tone: 'info' },
  ready: { label: 'Listo para retirar', tone: 'success' },
  delivered: { label: 'Entregado', tone: 'neutral' },
  returned: { label: 'Devuelto sin reparar', tone: 'neutral' },
  cancelled: { label: 'Anulado', tone: 'danger' },
};

export interface RepairMeta {
  settings: { conditions: string; warrantyDays: number; warrantyTerms: string; privacyNotice: string; quickJobs: string[]; showQr: boolean; balanceProductId: string | null };
  /** Productos de tipo servicio: uno se elige para cobrar los saldos en la Caja (D91). */
  service_products: Array<{ id: string; name: string; sale_price: number }>;
  checklist: Array<{ key: string; label: string; visualOnly?: boolean }>;
  check_results: Record<CheckResult, string>;
  check_methods: Record<CheckMethod, string>;
  notice_methods: Record<NoticeMethod, string>;
  privacy: { company: string; tax_id: string; contact: string; notice_version: number };
  technicians: Array<{ id: string; name: string }>;
}

/* Revisión al recibir (D88): resultado y cómo se revisó. */
export type CheckResult = 'ok' | 'falla' | 'no_probado' | 'no_accesible';
export type CheckMethod = 'visual' | 'funcional';
export interface CheckEntry {
  r: CheckResult;
  m?: CheckMethod;
}
export type NoticeMethod = 'whatsapp' | 'llamada' | 'presencial';
export const NOTICE_METHODS: Record<NoticeMethod, string> = { whatsapp: 'WhatsApp', llamada: 'Llamada', presencial: 'En persona' };
export const APPROVAL_CHANNELS: Record<string, string> = { whatsapp: 'WhatsApp', presencial: 'En persona', llamada: 'Llamada' };

/** Lee un punto de la revisión (también los de órdenes anteriores: «ok», «falla», «no_verifica»). */
export function readCheck(value: unknown): CheckEntry | null {
  if (value === 'ok' || value === 'falla') return { r: value };
  if (value === 'no_verifica') return { r: 'no_probado' };
  if (value && typeof value === 'object' && typeof (value as CheckEntry).r === 'string') return value as CheckEntry;
  return null;
}

export interface RepairListItem {
  id: string;
  number: string;
  status: RepairStatus;
  brand: string;
  model: string;
  imei: string | null;
  reported_issue: string;
  estimated_price: string | null;
  final_price: string | null;
  created_at: string;
  delivered_at: string | null;
  contact_phone: string | null;
  customer_name: string;
  technician_name: string | null;
  findings: number;
  intake_source: 'erp' | 'pos';
  intake_reviewed_at: string | null;
}

export interface RepairPhoto {
  id: string;
  finding_id: string | null;
  notice_id?: string | null;
  size: number;
  sha256?: string;
  created_at: string;
  created_by_name?: string | null;
}

export interface RepairNotice {
  id: string;
  kind: 'sent';
  method: NoticeMethod;
  destination: string | null;
  topic: string;
  finding_id: string | null;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
  document_id: string | null;
  document_kind: RepairPdf | null;
  document_version: number | null;
  document_sha256: string | null;
  photos: RepairPhoto[];
  confirmations: Array<{ id: string; method: NoticeMethod; note: string | null; created_at: string; created_by_name: string | null }>;
}

export interface RepairDocument {
  id: string;
  kind: RepairPdf;
  version: number;
  sha256: string;
  size: number;
  created_at: string;
  created_by_name: string | null;
}

export interface RepairFinding {
  id: string;
  kind: 'intake' | 'finding' | 'repair' | 'delivery' | 'approval' | 'correction';
  corrects_id: string | null;
  title: string;
  description: string | null;
  created_at: string;
  notified_at: string | null;
  created_by_name: string | null;
  notified_by_name: string | null;
  photos: RepairPhoto[];
}

export interface RepairDetail {
  id: string;
  number: string;
  status: RepairStatus;
  device_type: string;
  brand: string;
  model: string;
  imei: string | null;
  color: string | null;
  accessories: string | null;
  reported_issue: string;
  intake_checklist: Record<string, unknown>;
  test_accessories: string | null;
  privacy_informed: boolean;
  privacy_notice_version: number | null;
  approval_channel: string | null;
  approved_price: string | null;
  warranty_expires_on: string | null;
  intake_notes: string | null;
  estimated_price: string | null;
  advance: string;
  final_price: string | null;
  warranty_days: number;
  contact_phone: string | null;
  whatsapp: string | null;
  /** D89: «pos» si lo recibió la cajera en la Caja (la revisión la completa el técnico). */
  intake_source: 'erp' | 'pos';
  intake_reviewed_at: string | null;
  intake_reviewed_by_name: string | null;
  pending_work: string | null;
  payments: Array<{ id: string; kind: 'advance' | 'balance'; amount: number; method: string; method_name: string | null; reference: string | null; created_at: string; created_by_name: string | null }>;
  /** D91: ventas de la Caja que pagan la orden (las anuladas no cuentan). */
  sales: Array<{ id: string; kind: 'intake' | 'payment'; amount: number; sale_id: string; sale_number: string; sri_document_number: string | null; voided: boolean; created_at: string; created_by_name: string | null }>;
  paid: number;
  technician_id: string | null;
  technician_name: string | null;
  created_by_name: string | null;
  created_at: string;
  approved_at: string | null;
  approval_note: string | null;
  delivered_at: string | null;
  received_by_name: string | null;
  delivery_note: string | null;
  approved_by_name: string | null;
  delivered_by_name: string | null;
  customer: { id: string; code: string; name: string; phone: string | null; identification_number: string | null } | null;
  findings: RepairFinding[];
  notices: RepairNotice[];
  documents: RepairDocument[];
  events: Array<{ event: string; detail: Record<string, unknown>; created_at: string; user_name: string | null }>;
  history: Array<{ id: string; number: string; status: RepairStatus; created_at: string; reported_issue: string }>;
  next_statuses: RepairStatus[];
}

const auth = () => ({ Authorization: `Bearer ${getSessionToken() ?? ''}` });

/** Descarga con la sesión (las fotos y PDF no son públicos). */
export async function fetchBlob(path: string) {
  const response = await fetch(path, { headers: auth() });
  if (!response.ok) {
    let message = 'No se pudo abrir el archivo.';
    try {
      const body = await response.json();
      if (typeof body?.message === 'string') message = body.message;
    } catch {
      /* sin detalle */
    }
    throw new Error(message);
  }
  return response.blob();
}

export const PDF_NAMES = { intake: 'Orden de recepción', report: 'Informe técnico', delivery: 'Acta de entrega' } as const;
export type RepairPdf = keyof typeof PDF_NAMES;

/** Abre el PDF en otra pestaña (para imprimir) o lo descarga (para mandarlo por WhatsApp). */
export async function openPdf(orderId: string, number: string, doc: RepairPdf, mode: 'open' | 'download') {
  const blob = await fetchBlob(`/api/repairs/${orderId}/pdf/${doc}`);
  const url = URL.createObjectURL(blob);
  if (mode === 'open') {
    window.open(url, '_blank', 'noopener');
  } else {
    const link = document.createElement('a');
    link.href = url;
    link.download = `${number}-${PDF_NAMES[doc].toLowerCase().replace(/\s+/g, '-').normalize('NFD').replace(/[̀-ͯ]/g, '')}.pdf`;
    link.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** El PDF exacto que se envió al cliente (guardado con su versión y huella). */
export async function openSentDocument(documentId: string, fileName: string, mode: 'open' | 'download') {
  const blob = await fetchBlob(`/api/repairs/documents/${documentId}`);
  const url = URL.createObjectURL(blob);
  if (mode === 'open') window.open(url, '_blank', 'noopener');
  else {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function pdfFileName(number: string, doc: RepairPdf, version?: number | null) {
  const base = PDF_NAMES[doc].toLowerCase().replace(/\s+/g, '-').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return `${number}-${base}${version ? `-v${version}` : ''}.pdf`;
}

/** Sube una foto ya reducida a un registro de la orden (o, como evidencia, a un aviso). */
export async function uploadPhoto(orderId: string, findingId: string, file: Blob, owner: 'findings' | 'notices' = 'findings') {
  const form = new FormData();
  form.append('file', file, 'foto.jpg');
  const response = await fetch(`/api/repairs/${orderId}/${owner}/${findingId}/photos`, { method: 'POST', headers: auth(), body: form });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.message === 'string' ? body.message : 'No se pudo subir la foto.');
  }
}

/**
 * Reduce la foto a 1600 px como máximo y la guarda en JPG: una foto de celular de 4 MB queda en ~300 KB,
 * suficiente para ver la batería o la humedad y para que las copias no crezcan demasiado.
 */
export async function shrinkPhoto(file: File, max = 1600): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo procesar la foto.');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo procesar la foto.'))), 'image/jpeg', 0.82));
}

/** Abre el chat del cliente en WhatsApp (aplicación de escritorio o web) con el mensaje escrito. */
export function openWhatsapp(number: string, text: string) {
  window.open(`https://wa.me/${number}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}

export const ORDER_NUMBER = /^OS-\d{6}$/i;
