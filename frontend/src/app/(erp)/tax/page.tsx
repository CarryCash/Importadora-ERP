'use client';

import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatNumber } from '@/lib/format';
import styles from './tax.module.css';
import { IceCard, IvaPeriodsCard, WithholdingCodesCard } from './TaxCatalogCards';

/*
 * Parámetros tributarios (D15): tasas con fuente legal y vigencia que usa el sistema
 * (liquidación de importación hoy; IVA, retenciones y SRI más adelante). El sistema trae
 * valores base; el administrador crea, edita y elimina los de su empresa, que tienen prioridad.
 */

interface Parameter {
  id: string;
  code: string;
  label: string;
  value: number;
  valid_from: string;
  valid_until: string | null;
  description: string;
  source: string;
  is_system: boolean;
  in_force: boolean;
  applies_today: boolean;
  updated_at: string | null;
  updated_by_name: string | null;
}

interface ParametersResponse {
  codes: Record<string, { label: string; unit: string; max: number }>;
  parameters: Parameter[];
}

interface Draft {
  id?: string;
  code: string;
  value: string;
  valid_from: string;
  valid_until: string;
  source: string;
  description: string;
}

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export default function TaxParametersPage() {
  const { toast, confirm } = useFeedback();
  const data = useApiQuery<ParametersResponse>('/api/tax-parameters', { staleTime: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);

  async function remove(p: Parameter) {
    const ok = await confirm({
      title: `Eliminar ${p.label} desde ${formatDate(p.valid_from)}`,
      message: 'Se volverá a aplicar el valor anterior (o el valor base del sistema). Queda registrado en la auditoría.',
      confirmLabel: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/tax-parameters/${p.id}`);
      toast('Parámetro eliminado.', 'success');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  const codes = data.data?.codes ?? {};
  const byCode = Object.keys(codes).map((code) => ({ code, info: codes[code], rows: (data.data?.parameters ?? []).filter((p) => p.code === code) }));

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Localización Ecuador"
        title="Parámetros tributarios"
        description="Tasas que usa el sistema, con su fuente legal y desde cuándo rigen. Cuando cambie la ley, actualízalas aquí: no hace falta un programador."
        actions={
          <Button icon={<Plus size={16} />} onClick={() => setDraft({ code: Object.keys(codes)[0] ?? 'ISD_RATE', value: '', valid_from: localToday(), valid_until: '', source: '', description: '' })}>
            Nuevo valor
          </Button>
        }
      />
      <p className={styles.notice}>
        Valida cada cambio con tu contador o asesor tributario. Un valor nuevo con fecha futura se aplicará solo desde ese día; el valor anterior se mantiene para las
        operaciones de antes.
      </p>
      {data.loading && <Skeleton height={240} />}
      {data.error && <p className={styles.error}>{data.error.message}</p>}
      {byCode.map(({ code, info, rows }) => {
        const current = rows.find((r) => r.applies_today);
        return (
          <section key={code} className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h2 className={styles.cardTitle}>{info.label}</h2>
                <span className={styles.muted}>Código {code}</span>
              </div>
              <div className={styles.current}>
                <span>Hoy se aplica</span>
                <strong>{current ? `${formatNumber(current.value)} %` : 'Sin valor vigente'}</strong>
              </div>
            </div>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Tasa</th>
                  <th>Vigencia</th>
                  <th>Fuente legal</th>
                  <th>Origen</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className={p.applies_today ? styles.active : undefined}>
                    <td>
                      <strong>{formatNumber(p.value)} %</strong> {p.applies_today && <Badge tone="success">Vigente</Badge>}
                    </td>
                    <td>
                      Desde {formatDate(p.valid_from)}
                      {p.valid_until ? ` hasta ${formatDate(p.valid_until)}` : ''}
                    </td>
                    <td className={styles.source}>{p.source}</td>
                    <td>
                      {p.is_system ? (
                        <Badge tone="neutral">Base del sistema</Badge>
                      ) : (
                        <>
                          <Badge tone="info">Tu empresa</Badge>
                          {p.updated_at && <span className={styles.muted}>{p.updated_by_name ?? ''} · {formatDateTime(p.updated_at)}</span>}
                        </>
                      )}
                    </td>
                    <td className={styles.actions}>
                      {p.is_system ? (
                        <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setDraft({ code, value: String(p.value), valid_from: localToday(), valid_until: '', source: p.source, description: p.description })}>
                          Cambiar para mi empresa
                        </Button>
                      ) : (
                        <>
                          <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setDraft({ id: p.id, code, value: String(p.value), valid_from: p.valid_from, valid_until: p.valid_until ?? '', source: p.source, description: p.description })}>
                            Editar
                          </Button>
                          <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => void remove(p)}>
                            Eliminar
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      <IvaTariffsCard />
      <IvaPeriodsCard />
      <IceCard />
      <WithholdingCodesCard />
      {draft && <ParameterDialog draft={draft} codes={codes} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); void data.refresh(); }} />}
    </main>
  );
}

function ParameterDialog({ draft, codes, onClose, onSaved }: { draft: Draft; codes: ParametersResponse['codes']; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState(draft);
  const [saving, setSaving] = useState(false);
  const editing = Boolean(draft.id);
  const set = (patch: Partial<Draft>) => setForm((current) => ({ ...current, ...patch }));

  async function save() {
    setSaving(true);
    const body = {
      code: form.code,
      value: Number(form.value.replace(',', '.')),
      valid_from: form.valid_from,
      valid_until: form.valid_until || null,
      source: form.source,
      description: form.description,
    };
    try {
      if (editing) await api.patch(`/api/tax-parameters/${draft.id}`, body);
      else await api.post('/api/tax-parameters', body);
      toast('Parámetro guardado. Se aplica en las operaciones desde su fecha de vigencia.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={editing ? 'Editar parámetro' : 'Nuevo valor de parámetro'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.value.trim() || !form.valid_from || !form.source.trim()} onClick={() => void save()}>
            Guardar
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label="Parámetro">
          <Select value={form.code} disabled={editing} onChange={(e) => set({ code: e.target.value })}>
            {Object.entries(codes).map(([code, info]) => (
              <option key={code} value={code}>{info.label}</option>
            ))}
          </Select>
        </Field>
        <div className={styles.grid3}>
          <Field label="Tasa (%)">
            <Input inputMode="decimal" value={form.value} onChange={(e) => set({ value: e.target.value })} data-autofocus />
          </Field>
          <Field label="Rige desde">
            <Input type="date" value={form.valid_from} onChange={(e) => set({ valid_from: e.target.value })} />
          </Field>
          <Field label="Hasta (opcional)">
            <Input type="date" value={form.valid_until} onChange={(e) => set({ valid_until: e.target.value })} />
          </Field>
        </div>
        <Field label="Fuente legal" hint="Ley, decreto, resolución o circular del SRI/SENAE que fija esta tasa.">
          <Textarea rows={2} value={form.source} onChange={(e) => set({ source: e.target.value })} />
        </Field>
        <Field label="Descripción (opcional)">
          <Input value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
      </div>
    </Dialog>
  );
}

/* ─── Tarifas de IVA (catálogo del SRI) ───────────────────────────────────── */

interface IvaTariff {
  code: string;
  name: string;
  rate: number;
  is_active: boolean;
  source: string | null;
  updated_at: string | null;
  updated_by_name: string | null;
}

function IvaTariffsCard() {
  const { toast } = useFeedback();
  const tariffs = useApiQuery<IvaTariff[]>('/api/product-admin/iva-tariffs', { staleTime: 0 });
  const [editing, setEditing] = useState<IvaTariff | null>(null);
  const [form, setForm] = useState({ name: '', rate: '', is_active: true, source: '' });
  const [saving, setSaving] = useState(false);

  function open(t: IvaTariff) {
    setEditing(t);
    setForm({ name: t.name, rate: String(t.rate), is_active: t.is_active, source: t.source ?? '' });
  }

  async function save() {
    if (!editing) return;
    setSaving(true);
    try {
      await api.patch(`/api/product-admin/iva-tariffs/${editing.code}`, { name: form.name, rate: Number(form.rate.replace(',', '.')), is_active: form.is_active, source: form.source });
      toast('Tarifa actualizada. Los productos con este código usan el nuevo porcentaje en las próximas ventas.', 'success');
      setEditing(null);
      void tariffs.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo guardar la tarifa.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>Tarifas de IVA (SRI)</h2>
          <span className={styles.muted}>Las que se pueden elegir en cada producto. Una tarifa inactiva no se puede asignar y marca a sus productos como «IVA no vigente».</span>
        </div>
      </div>
      {tariffs.loading && <Skeleton height={120} />}
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Código SRI</th>
            <th>Tarifa</th>
            <th>Estado</th>
            <th>Fuente</th>
            <th aria-label="Acciones" />
          </tr>
        </thead>
        <tbody>
          {(tariffs.data ?? []).map((t) => (
            <tr key={t.code} className={t.is_active ? undefined : styles.inactive}>
              <td>{t.code}</td>
              <td>
                <strong>{t.name}</strong> · {formatNumber(t.rate)} %
              </td>
              <td>{t.is_active ? <Badge tone="success">Vigente</Badge> : <Badge tone="neutral">No vigente</Badge>}</td>
              <td className={styles.source}>{t.source}</td>
              <td className={styles.actions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => open(t)}>
                  Editar
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && (
        <Dialog
          open
          onClose={() => setEditing(null)}
          dismissible={!saving}
          title={`Tarifa SRI ${editing.code}`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setEditing(null)} disabled={saving}>Cancelar</Button>
              <Button loading={saving} onClick={() => void save()}>Guardar</Button>
            </>
          }
        >
          <div className={styles.form}>
            <div className={styles.grid3}>
              <Field label="Nombre">
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label="Porcentaje">
                <Input inputMode="decimal" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} />
              </Field>
              <Field label="Estado">
                <Select value={form.is_active ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, is_active: e.target.value === 'yes' })}>
                  <option value="yes">Vigente</option>
                  <option value="no">No vigente</option>
                </Select>
              </Field>
            </div>
            <Field label="Fuente legal">
              <Textarea rows={2} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
            </Field>
          </div>
        </Dialog>
      )}
    </section>
  );
}
