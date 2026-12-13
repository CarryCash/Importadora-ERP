import { getSessionToken } from '@/lib/api/session';
import type { Tone } from '@/components/ui';

/* Servicio técnico (D87): tipos y utilidades compartidas por las pantallas. */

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
  settings: { conditions: string; warrantyDays: number; warrantyTerms: string };
  checklist: Array<{ key: string; label: string }>;
  check_values: Record<string, string>;
  technicians: Array<{ id: string; name: string }>;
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
  contact_phone: string;
  customer_name: string;
  technician_name: string | null;
  findings: number;
}

export interface RepairPhoto {
  id: string;
  finding_id: string;
  size: number;
  created_at: string;
}

export interface RepairFinding {
  id: string;
  kind: 'intake' | 'finding' | 'repair' | 'delivery';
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
  intake_checklist: Record<string, string>;
  intake_notes: string | null;
  estimated_price: string | null;
  advance: string;
  final_price: string | null;
  warranty_days: number;
  contact_phone: string;
  whatsapp: string | null;
  technician_id: string | null;
  technician_name: string | null;
  created_by_name: string | null;
  created_at: string;
  approved_at: string | null;
  approval_note: string | null;
  delivered_at: string | null;
  received_by_name: string | null;
  delivery_note: string | null;
  has_signature: boolean;
  signed_name: string | null;
  customer: { id: string; code: string; name: string; phone: string | null; identification_number: string | null } | null;
  findings: RepairFinding[];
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

/** Sube una foto ya reducida a un registro de la orden. */
export async function uploadPhoto(orderId: string, findingId: string, file: Blob) {
  const form = new FormData();
  form.append('file', file, 'foto.jpg');
  const response = await fetch(`/api/repairs/${orderId}/findings/${findingId}/photos`, { method: 'POST', headers: auth(), body: form });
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
