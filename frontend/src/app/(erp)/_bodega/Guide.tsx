'use client';

import { useState } from 'react';
import { Printer, Truck } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatNumber } from '@/lib/format';
import { todayEc } from '../inventory/_lib/inventory';
import styles from './bodega.module.css';

/*
 * Guía de remisión (SRI): datos del traslado y del transportista, y su versión imprimible.
 * La numeración la asigna el sistema por establecimiento (001-001-000000001).
 */

export interface GuideInput {
  reason: string;
  carrier_name: string;
  carrier_id_type: 'RUC' | 'CEDULA' | 'PASAPORTE';
  carrier_id: string;
  vehicle_plate: string;
  origin_address: string;
  destination_address: string;
  recipient_name: string;
  recipient_id: string;
  start_date: string;
  end_date: string;
  notes: string;
}

const REASONS: Record<string, string> = {
  venta: 'Venta',
  transferencia: 'Transferencia entre establecimientos',
  devolucion: 'Devolución',
  importacion: 'Importación',
  consignacion: 'Consignación',
  reparacion: 'Envío a reparación',
  otro: 'Otro',
};
const LAST_CARRIER = 'erp:last-carrier';

export function GuideDialog({
  title,
  description,
  defaults,
  fixedReason,
  saving,
  onClose,
  onSubmit,
}: {
  title: string;
  description?: string;
  defaults: Partial<GuideInput>;
  fixedReason?: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: (guide: GuideInput) => void;
}) {
  // El último transportista usado se propone (se guarda en este navegador).
  const [form, setForm] = useState<GuideInput>(() => {
    let last: Partial<GuideInput> = {};
    try {
      last = JSON.parse(window.localStorage.getItem(LAST_CARRIER) ?? '{}');
    } catch {
      last = {};
    }
    return {
      reason: fixedReason ?? 'venta',
      carrier_name: last.carrier_name ?? '',
      carrier_id_type: last.carrier_id_type ?? 'CEDULA',
      carrier_id: last.carrier_id ?? '',
      vehicle_plate: last.vehicle_plate ?? '',
      origin_address: '',
      destination_address: '',
      recipient_name: '',
      recipient_id: '',
      start_date: todayEc(),
      end_date: todayEc(),
      notes: '',
      ...defaults,
    };
  });
  const set = (patch: Partial<GuideInput>) => setForm((c) => ({ ...c, ...patch }));
  const submit = () => {
    window.localStorage.setItem(LAST_CARRIER, JSON.stringify({ carrier_name: form.carrier_name, carrier_id_type: form.carrier_id_type, carrier_id: form.carrier_id, vehicle_plate: form.vehicle_plate }));
    onSubmit(form);
  };
  const ready = form.carrier_name.trim().length >= 3 && form.carrier_id.trim() && form.vehicle_plate.trim() && form.origin_address.trim().length >= 5 && form.destination_address.trim().length >= 5;

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={title}
      description={description ?? 'Datos de la guía de remisión que acompaña la mercadería. El número se asigna al confirmar.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button icon={<Truck size={16} />} loading={saving} disabled={!ready} onClick={submit}>Confirmar salida y emitir guía</Button>
        </>
      }
    >
      <div className={styles.form}>
        <fieldset className={styles.fieldset}>
          <legend>Traslado</legend>
          <div className={styles.grid3}>
            <Field label="Motivo">
              <Select value={form.reason} disabled={Boolean(fixedReason)} onChange={(e) => set({ reason: e.target.value })}>
                {Object.entries(REASONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
            <Field label="Fecha de inicio"><Input type="date" value={form.start_date} onChange={(e) => set({ start_date: e.target.value, end_date: e.target.value > form.end_date ? e.target.value : form.end_date })} /></Field>
            <Field label="Fecha de fin"><Input type="date" value={form.end_date} min={form.start_date} onChange={(e) => set({ end_date: e.target.value })} /></Field>
          </div>
          <div className={styles.grid2}>
            <Field label="Punto de partida" required><Input value={form.origin_address} onChange={(e) => set({ origin_address: e.target.value })} /></Field>
            <Field label="Destino" required><Input value={form.destination_address} onChange={(e) => set({ destination_address: e.target.value })} /></Field>
            <Field label="Destinatario"><Input value={form.recipient_name} onChange={(e) => set({ recipient_name: e.target.value })} /></Field>
            <Field label="Identificación del destinatario"><Input value={form.recipient_id} onChange={(e) => set({ recipient_id: e.target.value })} /></Field>
          </div>
        </fieldset>
        <fieldset className={styles.fieldset}>
          <legend>Transportista</legend>
          <div className={styles.grid3}>
            <Field label="Nombre o razón social" required><Input value={form.carrier_name} onChange={(e) => set({ carrier_name: e.target.value })} /></Field>
            <Field label="Identificación">
              <div className={styles.inline}>
                <Select value={form.carrier_id_type} onChange={(e) => set({ carrier_id_type: e.target.value as GuideInput['carrier_id_type'] })} style={{ maxWidth: 120 }}>
                  <option value="CEDULA">Cédula</option>
                  <option value="RUC">RUC</option>
                  <option value="PASAPORTE">Pasaporte</option>
                </Select>
                <Input value={form.carrier_id} inputMode={form.carrier_id_type === 'PASAPORTE' ? 'text' : 'numeric'} onChange={(e) => set({ carrier_id: e.target.value })} />
              </div>
            </Field>
            <Field label="Placa" required hint="Ej.: PBA-1234"><Input value={form.vehicle_plate} onChange={(e) => set({ vehicle_plate: e.target.value.toUpperCase() })} /></Field>
          </div>
          <Field label="Observaciones"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        </fieldset>
      </div>
    </Dialog>
  );
}

interface GuideData {
  guide_number: string;
  reason_label: string;
  carrier_name: string;
  carrier_id_type: string;
  carrier_id: string;
  vehicle_plate: string;
  origin_address: string;
  destination_address: string;
  recipient_name: string | null;
  recipient_id: string | null;
  start_date: string;
  end_date: string;
  reference: string | null;
  notes: string | null;
  company: string | null;
  company_legal: string | null;
  company_ruc: string | null;
  created_at: string;
  items: Array<{ sku: string | null; product: string; quantity: number }>;
}

/** Guía de remisión lista para imprimir. */
export function GuideView({ id, onClose }: { id: string; onClose: () => void }) {
  const g = useApiQuery<GuideData>(`/api/bodega/guides/${id}`);
  const d = g.data;
  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={d ? `Guía de remisión ${d.guide_number}` : 'Guía de remisión'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
          <Button icon={<Printer size={16} />} disabled={!d} onClick={() => window.print()}>Imprimir</Button>
        </>
      }
    >
      {!d ? (
        <p className={styles.muted}>{g.error ? g.error.message : 'Cargando…'}</p>
      ) : (
        <div className={styles.guidePrint}>
          <header className={styles.guideHead}>
            <div>
              <strong>{d.company_legal || d.company}</strong>
              {d.company && d.company_legal && d.company !== d.company_legal && <span>{d.company}</span>}
              <span>RUC {d.company_ruc ?? '—'}</span>
            </div>
            <div className={styles.guideBox}>
              <span>GUÍA DE REMISIÓN</span>
              <strong>N.º {d.guide_number}</strong>
              <span>Emitida {formatDate(d.created_at)}</span>
            </div>
          </header>
          <dl className={styles.guideFacts}>
            <div><dt>Motivo del traslado</dt><dd>{d.reason_label}</dd></div>
            <div><dt>Fecha de inicio / fin</dt><dd>{formatDate(d.start_date)} – {formatDate(d.end_date)}</dd></div>
            <div><dt>Punto de partida</dt><dd>{d.origin_address}</dd></div>
            <div><dt>Destino</dt><dd>{d.destination_address}</dd></div>
            <div><dt>Destinatario</dt><dd>{d.recipient_name ?? '—'}{d.recipient_id ? ` · ${d.recipient_id}` : ''}</dd></div>
            <div><dt>Transportista</dt><dd>{d.carrier_name} · {d.carrier_id_type === 'CEDULA' ? 'C.I.' : d.carrier_id_type} {d.carrier_id}</dd></div>
            <div><dt>Placa</dt><dd>{d.vehicle_plate}</dd></div>
            <div><dt>Documento de referencia</dt><dd>{d.reference ?? '—'}</dd></div>
          </dl>
          <table className={styles.table}>
            <thead><tr><th>Código</th><th>Descripción</th><th className={styles.num}>Cantidad</th></tr></thead>
            <tbody>
              {d.items.map((i) => <tr key={`${i.sku}-${i.product}`}><td className={styles.mono}>{i.sku ?? '—'}</td><td>{i.product}</td><td className={styles.num}>{formatNumber(i.quantity)}</td></tr>)}
            </tbody>
          </table>
          {d.notes && <p className={styles.muted}>Observaciones: {d.notes}</p>}
          <div className={styles.signatures}>
            <span>Entregado por</span>
            <span>Transportista</span>
            <span>Recibido por</span>
          </div>
        </div>
      )}
    </Dialog>
  );
}
