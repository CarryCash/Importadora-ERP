'use client';

import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatNumber } from '@/lib/format';
import styles from './tax.module.css';

/*
 * Catálogos del SRI (D76): IVA con vigencia (cambios programados), ICE y códigos de retención.
 * El administrador los mantiene aquí; las ventas y comprobantes guardan la tarifa del día en que se hicieron.
 */

const errMsg = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const today = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);

// ─── IVA con vigencia ───────────────────────────────────────────────────────

interface IvaPeriod {
  id: string;
  code: string;
  name: string;
  rate: number;
  valid_from: string;
  valid_to: string | null;
  note: string | null;
  applied_at: string | null;
  in_force: boolean;
  products: number;
}

export function IvaPeriodsCard() {
  const { toast, confirm } = useFeedback();
  const q = useApiQuery<{ today: string; periods: IvaPeriod[] }>('/api/tax/iva-periods', { staleTime: 0 });
  const [draft, setDraft] = useState<{ code: string; rate: string; valid_from: string; note: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const codes = Array.from(new Map((q.data?.periods ?? []).map((p) => [p.code, p.name])).entries());

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const r = await api.post<{ applied_now: boolean }>('/api/tax/iva-periods', { ...draft, rate: Number(draft.rate) });
      toast(r.applied_now ? 'Cambio aplicado hoy: la tarifa y los productos se actualizaron.' : 'Cambio programado: se aplicará solo el día que rige.', 'success');
      setDraft(null);
      void q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo programar el cambio.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function cancel(p: IvaPeriod) {
    if (!(await confirm({ title: 'Quitar cambio programado', message: `IVA ${p.code} al ${p.rate} % desde ${formatDate(p.valid_from)}.`, danger: true }))) return;
    try {
      await api.post(`/api/tax/iva-periods/${p.id}/cancel`);
      void q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo quitar.'), 'error');
    }
  }

  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>IVA con vigencia</h2>
          <p className={styles.muted}>
            Historial de cada tarifa. Un cambio con fecha futura se aplica solo ese día (tarifa y productos); lo vendido antes conserva su IVA.
          </p>
        </div>
        <Button icon={<Plus size={16} />} onClick={() => setDraft({ code: '4', rate: '', valid_from: today(), note: '' })}>
          Programar cambio
        </Button>
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Código</th>
            <th>Tarifa</th>
            <th>%</th>
            <th>Desde</th>
            <th>Hasta</th>
            <th>Base legal</th>
            <th>Estado</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {(q.data?.periods ?? []).map((p) => (
            <tr key={p.id}>
              <td>{p.code}</td>
              <td>{p.name}</td>
              <td>{formatNumber(p.rate)} %</td>
              <td>{formatDate(p.valid_from)}</td>
              <td>{p.valid_to ? formatDate(p.valid_to) : '—'}</td>
              <td className={styles.source}>{p.note}</td>
              <td>
                {!p.applied_at ? <Badge tone="warning">Programado</Badge> : p.in_force ? <Badge tone="success">Vigente</Badge> : <Badge tone="neutral">Histórico</Badge>}
              </td>
              <td>
                {!p.applied_at && (
                  <Button size="sm" variant="ghost" onClick={() => void cancel(p)}>
                    Quitar
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {draft && (
        <Dialog
          open
          onClose={() => setDraft(null)}
          title="Programar cambio de IVA"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>
                Cancelar
              </Button>
              <Button loading={saving} onClick={() => void save()}>
                Guardar
              </Button>
            </>
          }
        >
          <div className={styles.form}>
            <Field label="Tarifa">
              <Select value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })}>
                {codes.map(([code, name]) => (
                  <option key={code} value={code}>
                    {code} · {name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Nuevo porcentaje">
              <Input inputMode="decimal" value={draft.rate} onChange={(e) => setDraft({ ...draft, rate: e.target.value })} />
            </Field>
            <Field label="Rige desde">
              <Input type="date" value={draft.valid_from} onChange={(e) => setDraft({ ...draft, valid_from: e.target.value })} />
            </Field>
            <Field label="Base legal (ley, decreto o resolución)">
              <Textarea value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
            </Field>
          </div>
        </Dialog>
      )}
    </section>
  );
}

// ─── ICE y retenciones (catálogos con vigencia) ─────────────────────────────

interface CatalogRow {
  id: string;
  code: string;
  name: string;
  valid_from: string;
  valid_to: string | null;
  is_active: boolean;
  source: string | null;
  is_system: boolean;
  [k: string]: unknown;
}

type Draft = Record<string, string | boolean> & { id?: string };

function CatalogDialog({ title, draft, setDraft, fields, saving, onSave }: {
  title: string;
  draft: Draft;
  setDraft: (d: Draft | null) => void;
  fields: Array<{ key: string; label: string; type?: 'date' | 'select' | 'text' | 'number'; options?: Array<[string, string]>; lockOnEdit?: boolean }>;
  saving: boolean;
  onSave: () => void;
}) {
  return (
    <Dialog
      open
      onClose={() => setDraft(null)}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={() => setDraft(null)}>
            Cancelar
          </Button>
          <Button loading={saving} onClick={onSave}>
            Guardar
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {fields.map((f) => {
          const disabled = Boolean(f.lockOnEdit && draft.id);
          const value = String(draft[f.key] ?? '');
          return (
            <Field key={f.key} label={f.label}>
              {f.type === 'select' ? (
                <Select value={value} disabled={disabled} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}>
                  {f.options!.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  type={f.type === 'date' ? 'date' : 'text'}
                  inputMode={f.type === 'number' ? 'decimal' : undefined}
                  value={value}
                  disabled={disabled}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                />
              )}
            </Field>
          );
        })}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
          <input type="checkbox" checked={draft.is_active !== false} onChange={(e) => setDraft({ ...draft, is_active: e.target.checked })} /> Activo
        </label>
      </div>
    </Dialog>
  );
}

function useCatalogSave(url: string, numeric: string[], onDone: () => void) {
  const { toast } = useFeedback();
  const [saving, setSaving] = useState(false);
  async function save(draft: Draft) {
    setSaving(true);
    try {
      const body: Record<string, unknown> = { ...draft };
      delete body.id;
      for (const k of numeric) body[k] = Number(body[k] || 0);
      if (!body.valid_to) body.valid_to = null;
      if (draft.id) await api.patch(`${url}/${draft.id}`, body);
      else await api.post(url, body);
      toast('Guardado.', 'success');
      onDone();
      return true;
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar.'), 'error');
      return false;
    } finally {
      setSaving(false);
    }
  }
  return { saving, save };
}

/** Editar una fila del sistema crea una copia de la empresa con el mismo código (gana a la del sistema). */
function toDraft(r: CatalogRow, keys: string[]): Draft {
  const d: Draft = r.is_system ? {} : { id: r.id };
  for (const k of keys) d[k] = r[k] === null || r[k] === undefined ? '' : String(r[k]);
  d.is_active = r.is_active;
  if (r.is_system) d.valid_from = today();
  return d;
}

export function IceCard() {
  const q = useApiQuery<CatalogRow[]>('/api/tax/ice', { staleTime: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const { saving, save } = useCatalogSave('/api/tax/ice', ['ad_valorem_rate', 'specific_amount'], () => {
    setDraft(null);
    void q.refresh();
  });
  const keys = ['code', 'name', 'ad_valorem_rate', 'specific_amount', 'valid_from', 'valid_to', 'source'];
  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>ICE (impuesto a los consumos especiales)</h2>
          <p className={styles.muted}>
            Registra los códigos ICE que vendes (tabla del SRI): tarifa ad valorem y/o valor específico por unidad. Luego asigna el código en la ficha del producto; el IVA se calcula sobre precio + ICE.
          </p>
        </div>
        <Button icon={<Plus size={16} />} onClick={() => setDraft({ code: '', name: '', ad_valorem_rate: '0', specific_amount: '0', valid_from: today(), valid_to: '', source: '', is_active: true })}>
          Nuevo ICE
        </Button>
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Código</th>
            <th>Producto gravado</th>
            <th>Ad valorem</th>
            <th>Específico / unidad</th>
            <th>Vigencia</th>
            <th>Productos</th>
            <th>Estado</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {(q.data ?? []).map((r) => (
            <tr key={r.id}>
              <td>{r.code}</td>
              <td>{r.name}</td>
              <td>{formatNumber(Number(r.ad_valorem_rate))} %</td>
              <td>${formatNumber(Number(r.specific_amount))}</td>
              <td>
                {formatDate(r.valid_from)} → {r.valid_to ? formatDate(r.valid_to) : 'sin fin'}
              </td>
              <td>{String(r.products ?? 0)}</td>
              <td>{r.is_active ? <Badge tone="success">Activo</Badge> : <Badge tone="neutral">Inactivo</Badge>}</td>
              <td>
                <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setDraft(toDraft(r, keys))}>
                  Editar
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!q.loading && !(q.data?.length ?? 0) && <p className={styles.muted}>Sin códigos ICE. Solo los necesitas si vendes bienes gravados con ICE.</p>}
      {draft && (
        <CatalogDialog
          title={draft.id ? 'Editar ICE' : 'Nuevo ICE'}
          draft={draft}
          setDraft={setDraft}
          saving={saving}
          onSave={() => void save(draft)}
          fields={[
            { key: 'code', label: 'Código ICE (4 dígitos)', lockOnEdit: true },
            { key: 'name', label: 'Producto gravado' },
            { key: 'ad_valorem_rate', label: 'Tarifa ad valorem (%)', type: 'number' },
            { key: 'specific_amount', label: 'Valor específico por unidad (USD)', type: 'number' },
            { key: 'valid_from', label: 'Rige desde', type: 'date' },
            { key: 'valid_to', label: 'Hasta (opcional)', type: 'date' },
            { key: 'source', label: 'Base legal' },
          ]}
        />
      )}
    </section>
  );
}

export function WithholdingCodesCard() {
  const q = useApiQuery<{ codes: Array<CatalogRow & { tax_kind: string; rate: number; applies: boolean }> }>('/api/tax/withholding-codes', { staleTime: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const { saving, save } = useCatalogSave('/api/tax/withholding-codes', ['rate'], () => {
    setDraft(null);
    void q.refresh();
  });
  const keys = ['tax_kind', 'code', 'name', 'rate', 'valid_from', 'valid_to', 'source'];
  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>Códigos de retención</h2>
          <p className={styles.muted}>
            Conceptos y porcentajes que se usan al emitir retenciones. Los del sistema son una base: confírmalos con la tabla vigente del SRI. Editar uno del sistema crea el de tu empresa con el mismo código, que tiene prioridad.
          </p>
        </div>
        <Button icon={<Plus size={16} />} onClick={() => setDraft({ tax_kind: 'renta', code: '', name: '', rate: '', valid_from: today(), valid_to: '', source: '', is_active: true })}>
          Nuevo código
        </Button>
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Impuesto</th>
            <th>Código</th>
            <th>Concepto</th>
            <th>%</th>
            <th>Vigencia</th>
            <th>Origen</th>
            <th>Estado</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {(q.data?.codes ?? []).map((r) => (
            <tr key={r.id} className={r.applies ? styles.active : styles.inactive}>
              <td>{r.tax_kind === 'iva' ? 'IVA' : r.tax_kind === 'isd' ? 'ISD' : 'Renta'}</td>
              <td>{r.code}</td>
              <td>{r.name}</td>
              <td>{formatNumber(r.rate)} %</td>
              <td>
                {formatDate(r.valid_from)} → {r.valid_to ? formatDate(r.valid_to) : 'sin fin'}
              </td>
              <td>{r.is_system ? 'Sistema' : 'Empresa'}</td>
              <td>{r.applies ? <Badge tone="success">Se usa hoy</Badge> : <Badge tone="neutral">{r.is_active ? 'Reemplazado' : 'Inactivo'}</Badge>}</td>
              <td>
                <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setDraft(toDraft(r, keys))}>
                  Editar
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {draft && (
        <CatalogDialog
          title={draft.id ? 'Editar código de retención' : 'Nuevo código de retención'}
          draft={draft}
          setDraft={setDraft}
          saving={saving}
          onSave={() => void save(draft)}
          fields={[
            { key: 'tax_kind', label: 'Impuesto', type: 'select', options: [['renta', 'Renta'], ['iva', 'IVA'], ['isd', 'ISD']], lockOnEdit: true },
            { key: 'code', label: 'Código SRI', lockOnEdit: true },
            { key: 'name', label: 'Concepto' },
            { key: 'rate', label: 'Porcentaje', type: 'number' },
            { key: 'valid_from', label: 'Rige desde', type: 'date' },
            { key: 'valid_to', label: 'Hasta (opcional)', type: 'date' },
            { key: 'source', label: 'Base legal (resolución del SRI)' },
          ]}
        />
      )}
    </section>
  );
}
