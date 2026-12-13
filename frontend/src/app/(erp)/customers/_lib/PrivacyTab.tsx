'use client';

import { useState } from 'react';
import { Download, ShieldCheck, UserX } from 'lucide-react';
import { Badge, Button, Dialog, Field, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import { downloadXlsx } from '../../inventory/_lib/inventory';
import styles from './customers.module.css';

/*
 * Ficha del cliente → Protección de datos (LOPDP, D80): aviso informado, autorización comercial con su
 * historial, exportar todos sus datos (acceso y portabilidad) y anonimizar (eliminación).
 */

interface Privacy {
  code: string;
  name: string;
  privacy_notice_at: string | null;
  marketing_consent: boolean;
  marketing_consent_at: string | null;
  anonymized_at: string | null;
  consents: Array<{ kind: 'privacy_notice' | 'marketing'; granted: boolean; channel: string; notice_version: number | null; notes: string | null; created_at: string; recorded_by_name: string | null }>;
  requests: Array<{ id: string; kind: string; status: string; received_at: string; due_at: string; overdue: boolean }>;
  anonymize: { allowed: boolean; reasons: string[]; keeps_tax_data: boolean };
}

export const REQUEST_LABELS: Record<string, string> = {
  access: 'Acceso',
  rectification: 'Rectificación',
  deletion: 'Eliminación',
  opposition: 'Oposición',
  portability: 'Portabilidad',
  withdrawal: 'Retiro del consentimiento',
};

export const CHANNEL_LABELS: Record<string, string> = {
  erp: 'ERP',
  pos: 'Caja',
  document: 'Documento firmado',
  email: 'Correo',
  phone: 'Teléfono',
  other: 'Otro',
};

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/** Una hoja de Excel por sección; los objetos anidados van como texto. */
function sheetsOf(data: Record<string, unknown>) {
  const cell = (v: unknown): string | number | null => (v === null || v === undefined ? null : typeof v === 'number' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return Object.entries(data).flatMap(([name, value]) => {
    const rows = Array.isArray(value) ? (value as Array<Record<string, unknown>>) : value ? [value as Record<string, unknown>] : [];
    if (!rows.length) return [];
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return [{ name, rows: [keys, ...rows.map((r) => keys.map((k) => cell(r[k])))] }];
  });
}

export function PrivacyTab({ customerId, canWrite, canManage, onChanged }: { customerId: string; canWrite: boolean; canManage: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const info = useApiQuery<Privacy>(`/api/privacy/customers/${customerId}`, { staleTime: 0 });
  const [channel, setChannel] = useState('erp');
  const [busy, setBusy] = useState(false);
  const [anonymizing, setAnonymizing] = useState(false);
  const p = info.data;

  async function consent(body: Record<string, unknown>) {
    setBusy(true);
    try {
      await api.put(`/api/privacy/customers/${customerId}/consent`, { ...body, channel });
      await info.refresh();
      toast('Consentimiento registrado.', 'success');
    } catch (error) {
      toast(message(error, 'No se pudo registrar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function exportData(format: 'xlsx' | 'json') {
    setBusy(true);
    try {
      const res = await api.get<{ generated_at: string; datos: Record<string, unknown> }>(`/api/privacy/customers/${customerId}/export`);
      const file = `datos-cliente-${p?.code ?? customerId}`;
      if (format === 'xlsx') {
        await downloadXlsx(`${file}.xlsx`, sheetsOf(res.datos));
      } else {
        const url = URL.createObjectURL(new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${file}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      toast('Exportación lista. Queda registrada en la auditoría.', 'success');
    } catch (error) {
      toast(message(error, 'No se pudo exportar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (info.loading) return <Skeleton height={200} />;
  if (info.error || !p) return <p className={styles.error}>{info.error?.message ?? 'No se pudo cargar.'}</p>;
  const open = p.requests.filter((r) => r.status === 'open');

  return (
    <div className={styles.summaryLayout}>
      <div>
        {p.anonymized_at && (
          <p className={styles.warnText}>
            Anonimizado el {formatDateTime(p.anonymized_at)}. {p.anonymize.keeps_tax_data ? 'Se conservan nombre e identificación por los comprobantes emitidos.' : ''}
          </p>
        )}
        <dl className={styles.dl}>
          <div>
            <dt>Aviso de privacidad</dt>
            <dd>{p.privacy_notice_at ? <Badge tone="success">Informado el {formatDateTime(p.privacy_notice_at)}</Badge> : <Badge tone="warning">No registrado</Badge>}</dd>
          </div>
          <div>
            <dt>Promociones y comunicaciones</dt>
            <dd>
              {p.marketing_consent ? <Badge tone="success">Acepta</Badge> : <Badge tone="neutral">No acepta</Badge>}
              {p.marketing_consent_at && <span className={styles.muted}> desde {formatDateTime(p.marketing_consent_at)}</span>}
            </dd>
          </div>
          <div>
            <dt>Solicitudes abiertas</dt>
            <dd>
              {open.length
                ? open.map((r) => (
                    <Badge key={r.id} tone={r.overdue ? 'danger' : 'warning'}>
                      {REQUEST_LABELS[r.kind] ?? r.kind} · vence {formatDateTime(r.due_at)}
                    </Badge>
                  ))
                : '—'}
            </dd>
          </div>
        </dl>

        {canWrite && !p.anonymized_at && (
          <div className={styles.checks}>
            <Field label="Cómo se registró">
              <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
                {Object.entries(CHANNEL_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
            </Field>
            <Button variant="secondary" icon={<ShieldCheck size={16} />} disabled={busy} onClick={() => void consent({ privacy_notice: true })}>
              Registrar aviso informado
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void consent({ marketing_consent: !p.marketing_consent })}>
              {p.marketing_consent ? 'Retirar autorización comercial' : 'Registrar que acepta promociones'}
            </Button>
          </div>
        )}

        <h4>Historial de consentimientos</h4>
        {p.consents.length ? (
          <ul>
            {p.consents.map((c, i) => (
              <li key={i}>
                {formatDateTime(c.created_at)} · {c.kind === 'privacy_notice' ? `Aviso informado${c.notice_version ? ` (versión ${c.notice_version})` : ''}` : c.granted ? 'Acepta promociones' : 'No acepta promociones'} ·{' '}
                {CHANNEL_LABELS[c.channel] ?? c.channel} · {c.recorded_by_name ?? '—'}
                {c.notes ? ` · ${c.notes}` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>Sin registros.</p>
        )}
      </div>

      {canManage && (
        <div className={styles.balanceBox}>
          <span>Derechos del titular</span>
          <p>Exporta todos los datos que el sistema guarda de este cliente (acceso y portabilidad).</p>
          <Button variant="secondary" icon={<Download size={16} />} disabled={busy} onClick={() => void exportData('xlsx')}>
            Exportar a Excel
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void exportData('json')}>
            Exportar en formato JSON
          </Button>
          {!p.anonymized_at && (
            <>
              <p>Anonimizar borra teléfono, correo, direcciones, contactos y notas.</p>
              {!p.anonymize.allowed && p.anonymize.reasons.map((r) => <p key={r} className={styles.warnText}>{r}</p>)}
              <Button variant="danger" icon={<UserX size={16} />} disabled={busy || !p.anonymize.allowed} onClick={() => setAnonymizing(true)}>
                Anonimizar cliente
              </Button>
            </>
          )}
        </div>
      )}

      {anonymizing && (
        <AnonymizeDialog
          customerId={customerId}
          keepsTaxData={p.anonymize.keeps_tax_data}
          requests={open}
          onClose={() => setAnonymizing(false)}
          onDone={() => {
            setAnonymizing(false);
            void info.refresh();
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function AnonymizeDialog({
  customerId,
  keepsTaxData,
  requests,
  onClose,
  onDone,
}: {
  customerId: string;
  keepsTaxData: boolean;
  requests: Privacy['requests'];
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [requestId, setRequestId] = useState(requests.find((r) => r.kind === 'deletion')?.id ?? '');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.post(`/api/privacy/customers/${customerId}/anonymize`, { reason: reason.trim(), request_id: requestId || null });
      toast('Cliente anonimizado.', 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo anonimizar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Anonimizar cliente"
      description="No se puede deshacer."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button variant="danger" loading={saving} disabled={reason.trim().length < 5} onClick={() => void save()}>
            Anonimizar
          </Button>
        </>
      }
    >
      <p>
        Se borran teléfono, correo, dirección, contactos, direcciones de entrega, ubicación y notas, y el cliente queda inactivo.{' '}
        {keepsTaxData
          ? 'Como tiene comprobantes emitidos, se conservan su nombre e identificación: la ley tributaria obliga a guardar las facturas por el plazo legal.'
          : 'Como no tiene comprobantes, también se borran su nombre e identificación.'}
      </p>
      {requests.length > 0 && (
        <Field label="Solicitud que se atiende">
          <Select value={requestId} onChange={(e) => setRequestId(e.target.value)}>
            <option value="">Ninguna</option>
            {requests.map((r) => (
              <option key={r.id} value={r.id}>{REQUEST_LABELS[r.kind] ?? r.kind} · recibida {formatDateTime(r.received_at)}</option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Motivo" required>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Por ejemplo: solicitud de eliminación del titular recibida por correo." />
      </Field>
    </Dialog>
  );
}
