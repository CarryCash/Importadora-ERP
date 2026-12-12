'use client';

import { useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatNumber } from '@/lib/format';
import type { Terminal } from '@/app/(pos)/pos/pos-api';
import { captureShortcut, keyLabel } from '@/app/(pos)/pos/shortcuts';
import styles from './cash-registers.module.css';

/*
 * Configuración del POS en Cajas (D79):
 *   - Atajos de teclado de la empresa y, si hace falta, de una caja.
 *   - Precios y margen: orden de las listas, cómo compite la promoción y margen mínimo sobre el costo.
 *   - Tarjetas por adquirente: qué datáfono (Datafast, Medianet) cobra cada marca, tipo y plazo.
 * Todo cambio queda en Configuración → Historial de cambios.
 */

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

// ─── Atajos ───────────────────────────────────────────────────────────────
interface ShortcutsData {
  actions: Array<{ key: string; label: string; default: string }>;
  reserved: string[];
  effective: Record<string, string>;
  company: Record<string, string>;
  terminal: Record<string, string> | null;
}

export function ShortcutsTab() {
  const { toast } = useFeedback();
  const terminals = useApiQuery<Terminal[]>('/api/pos/terminals');
  const [scope, setScope] = useState('');
  const data = useApiQuery<ShortcutsData>(`/api/pos/shortcuts${scope ? `?terminal_id=${scope}` : ''}`, { staleTime: 0 });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [capturing, setCapturing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (data.loading || !data.data) return <Skeleton height={200} />;
  const d = data.data;
  // Base de la caja: fábrica ← empresa. Base de la empresa: fábrica.
  const factory = Object.fromEntries(d.actions.map((a) => [a.key, a.default]));
  const base = scope ? { ...factory, ...d.company } : factory;
  const current = draft ?? (scope ? { ...base, ...(d.terminal ?? {}) } : { ...factory, ...d.company });
  const counts = new Map<string, number>();
  Object.values(current).forEach((k) => counts.set(k, (counts.get(k) ?? 0) + 1));

  function capture(action: string, event: React.KeyboardEvent) {
    if (event.key === 'Tab') return;
    event.preventDefault();
    if (event.key === 'Escape') return setCapturing(null);
    const key = captureShortcut(event);
    if (!key) return;
    if (d.reserved.includes(key)) {
      toast(`${keyLabel(key)} lo usa el navegador: elige otra tecla.`, 'error');
      return;
    }
    setDraft({ ...current, [action]: key });
    setCapturing(null);
  }

  async function save(reset = false) {
    setSaving(true);
    try {
      if (scope) {
        await api.put(`/api/pos/terminals/${scope}/shortcuts`, { shortcuts: reset ? null : current });
      } else {
        await api.patch('/api/pos/settings', { shortcuts: reset ? {} : current });
      }
      toast(reset ? 'Atajos restablecidos.' : 'Atajos guardados. La caja los toma al volver a cargar la pantalla de venta.', 'success');
      setDraft(null);
      await data.refresh();
    } catch (error) {
      toast(errorText(error, 'No se pudieron guardar los atajos.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.stack}>
      <p className={styles.muted}>
        Haz clic en «Cambiar» y presiona la tecla nueva: F1 a F12 (con o sin Mayús) o Ctrl + una letra. Cada tecla hace una sola cosa; las que usa el navegador
        ({d.reserved.map(keyLabel).join(', ')}) no se aceptan.
      </p>
      <div className={styles.filters}>
        <Field label="Atajos de">
          <Select value={scope} onChange={(e) => { setScope(e.target.value); setDraft(null); setCapturing(null); }}>
            <option value="">Toda la empresa</option>
            {(terminals.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>Caja {t.code} · {t.name}</option>
            ))}
          </Select>
        </Field>
        {scope && <Badge tone={d.terminal ? 'info' : 'neutral'}>{d.terminal ? 'Esta caja tiene atajos propios' : 'Usa los de la empresa'}</Badge>}
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.reportTable}>
          <thead>
            <tr><th>Acción</th><th>Tecla</th><th>De fábrica</th><th /></tr>
          </thead>
          <tbody>
            {d.actions.map((a) => {
              const key = current[a.key];
              const repeated = (counts.get(key) ?? 0) > 1;
              return (
                <tr key={a.key}>
                  <td>{a.label}</td>
                  <td>
                    {capturing === a.key ? (
                      <Input autoFocus readOnly value="Presiona la tecla…" onKeyDown={(e) => capture(a.key, e)} onBlur={() => setCapturing(null)} aria-label={`Tecla para ${a.label}`} />
                    ) : (
                      <>
                        <kbd>{keyLabel(key)}</kbd> {repeated && <Badge tone="danger">Repetida</Badge>}
                        {key !== base[a.key] && <Badge tone="info">Cambiada</Badge>}
                      </>
                    )}
                  </td>
                  <td className={styles.muted}>{keyLabel(a.default)}</td>
                  <td>
                    <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setCapturing(a.key)}>Cambiar</Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={styles.actions}>
        <Button variant="ghost" icon={<RotateCcw size={16} />} disabled={saving} onClick={() => void save(true)}>
          {scope ? 'Usar los de la empresa' : 'Volver a los de fábrica'}
        </Button>
        <Button icon={<Save size={16} />} loading={saving} disabled={!draft || [...counts.values()].some((n) => n > 1)} onClick={() => void save()}>
          Guardar atajos
        </Button>
      </div>
    </div>
  );
}

// ─── Precios y margen ─────────────────────────────────────────────────────
type PriceSource = 'customer' | 'assigned' | 'segment' | 'branch';
const SOURCE_LABELS: Record<PriceSource, string> = {
  customer: 'Lista especial del cliente',
  assigned: 'Lista asignada en la ficha del cliente',
  segment: 'Lista de su tipo de cliente',
  branch: 'Lista de la sucursal',
};
const PROMO_LABELS: Record<string, string> = {
  lowest: 'Gana el precio más bajo (recomendado)',
  promotion: 'Si hay promoción, gana la promoción',
  customer: 'Si el cliente tiene precio propio, gana ese',
};

interface PricingSettings {
  price_priority: PriceSource[];
  promotion_mode: 'lowest' | 'promotion' | 'customer';
  min_margin_percent: number;
  min_margin_action: 'authorize' | 'block';
}

interface MarginRules {
  rules: Array<{ id: string; category_id: string | null; brand_id: string | null; min_percent: number; category_name: string | null; brand_name: string | null }>;
  brands: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
}

export function PricingTab() {
  const { toast, confirm } = useFeedback();
  const settings = useApiQuery<PricingSettings>('/api/pos/settings', { staleTime: 0 });
  const rules = useApiQuery<MarginRules>('/api/pos/config/margin-rules', { staleTime: 0 });
  const [draft, setDraft] = useState<{ priority: PriceSource[]; promo: string; margin: string; action: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [rule, setRule] = useState<{ kind: 'category' | 'brand'; id: string; pct: string } | null>(null);
  if (settings.loading || !settings.data) return <Skeleton height={200} />;
  const s = settings.data;
  const v = draft ?? { priority: s.price_priority, promo: s.promotion_mode, margin: String(s.min_margin_percent ?? 0), action: s.min_margin_action };
  const change = (patch: Partial<typeof v>) => setDraft({ ...v, ...patch });
  const move = (i: number, dir: -1 | 1) => {
    const list = [...v.priority];
    [list[i], list[i + dir]] = [list[i + dir], list[i]];
    change({ priority: list });
  };

  async function save() {
    setSaving(true);
    try {
      await api.patch('/api/pos/settings', {
        price_priority: v.priority,
        promotion_mode: v.promo,
        min_margin_percent: Number(v.margin.replace(',', '.')),
        min_margin_action: v.action,
      });
      toast('Precios y margen guardados.', 'success');
      setDraft(null);
      await settings.refresh();
    } catch (error) {
      toast(errorText(error, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function saveRule() {
    if (!rule?.id) return;
    try {
      await api.post('/api/pos/config/margin-rules', { [rule.kind === 'category' ? 'category_id' : 'brand_id']: rule.id, min_percent: Number(rule.pct.replace(',', '.')) });
      setRule(null);
      await rules.refresh();
      toast('Regla de margen guardada.', 'success');
    } catch (error) {
      toast(errorText(error, 'No se pudo guardar la regla.'), 'error');
    }
  }

  async function removeRule(id: string, name: string) {
    if (!(await confirm({ title: 'Quitar regla', message: `${name} vuelve a usar el margen mínimo general.`, confirmLabel: 'Quitar', danger: true }))) return;
    try {
      await api.delete(`/api/pos/config/margin-rules/${id}`);
      await rules.refresh();
    } catch (error) {
      toast(errorText(error, 'No se pudo quitar la regla.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <section className={styles.stack}>
        <h3 className={styles.sectionTitle}>Orden de los precios</h3>
        <p className={styles.muted}>
          La caja busca el precio del cliente en este orden y usa la primera lista que tenga precio para el producto. Si el cajero elige una lista a mano, esa manda.
          Sin ninguna lista, se cobra el precio público.
        </p>
        <ol className={styles.stack}>
          {v.priority.map((src, i) => (
            <li key={src} className={styles.filters}>
              <strong>{i + 1}.</strong> {SOURCE_LABELS[src]}
              <Button size="sm" variant="ghost" icon={<ArrowUp size={14} />} disabled={i === 0} onClick={() => move(i, -1)} aria-label="Subir" />
              <Button size="sm" variant="ghost" icon={<ArrowDown size={14} />} disabled={i === v.priority.length - 1} onClick={() => move(i, 1)} aria-label="Bajar" />
            </li>
          ))}
        </ol>
        <div className={styles.settingsGrid}>
          <Field label="Precio del cliente frente a la promoción" hint="Las promociones no se suman al precio del cliente: gana uno de los dos.">
            <Select value={v.promo} onChange={(e) => change({ promo: e.target.value })}>
              {Object.entries(PROMO_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </Select>
          </Field>
        </div>
      </section>

      <section className={styles.stack}>
        <h3 className={styles.sectionTitle}>Margen mínimo</h3>
        <p className={styles.muted}>
          Porcentaje sobre el costo. Se revisa cuando una lista, una promoción, un combo o un descuento bajan el precio público. 0 = sin regla general.
        </p>
        <div className={styles.settingsGrid}>
          <Field label="Margen mínimo general (% sobre el costo)">
            <Input inputMode="decimal" value={v.margin} onChange={(e) => change({ margin: e.target.value })} />
          </Field>
          <Field label="Si no se cumple" hint="La clave la da quien tenga el permiso «Vender bajo costo».">
            <Select value={v.action} onChange={(e) => change({ action: e.target.value })}>
              <option value="authorize">Pedir la clave de un supervisor</option>
              <option value="block">No dejar vender a ese precio</option>
            </Select>
          </Field>
        </div>
        <div className={styles.actions}>
          <Button icon={<Save size={16} />} loading={saving} disabled={!draft} onClick={() => void save()}>Guardar</Button>
        </div>

        <div className={styles.sectionHead}>
          <h4>Por categoría o marca</h4>
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setRule({ kind: 'category', id: '', pct: '' })}>Agregar regla</Button>
        </div>
        <p className={styles.muted}>Una categoría cuenta para sus subcategorías. Si un producto tiene regla por marca y por categoría, se exige la más alta.</p>
        <div className={styles.tableWrap}>
          <table className={styles.reportTable}>
            <thead><tr><th>Aplica a</th><th className={styles.num}>Margen mínimo</th><th /></tr></thead>
            <tbody>
              {(rules.data?.rules ?? []).length === 0 && <tr><td colSpan={3} className={styles.muted}>Sin reglas: todos usan el margen general.</td></tr>}
              {(rules.data?.rules ?? []).map((r) => {
                const name = r.category_name ? `Categoría ${r.category_name}` : `Marca ${r.brand_name}`;
                return (
                  <tr key={r.id}>
                    <td>{name}</td>
                    <td className={styles.num}>{formatNumber(r.min_percent)} %</td>
                    <td>
                      <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setRule({ kind: r.category_id ? 'category' : 'brand', id: (r.category_id ?? r.brand_id)!, pct: String(r.min_percent) })}>Editar</Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void removeRule(r.id, name)}>Quitar</Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {rule && (
        <Dialog
          open
          onClose={() => setRule(null)}
          title="Margen mínimo por categoría o marca"
          footer={
            <>
              <Button variant="ghost" onClick={() => setRule(null)}>Cancelar</Button>
              <Button onClick={() => void saveRule()} disabled={!rule.id || rule.pct.trim() === ''}>Guardar</Button>
            </>
          }
        >
          <div className={styles.stack}>
            <Field label="Aplica a">
              <Select value={rule.kind} onChange={(e) => setRule({ ...rule, kind: e.target.value as 'category' | 'brand', id: '' })}>
                <option value="category">Una categoría</option>
                <option value="brand">Una marca</option>
              </Select>
            </Field>
            <Field label={rule.kind === 'category' ? 'Categoría' : 'Marca'} required>
              <Select value={rule.id} onChange={(e) => setRule({ ...rule, id: e.target.value })}>
                <option value="">Elegir…</option>
                {(rule.kind === 'category' ? rules.data?.categories : rules.data?.brands)?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            </Field>
            <Field label="Margen mínimo (% sobre el costo)" required>
              <Input inputMode="decimal" value={rule.pct} onChange={(e) => setRule({ ...rule, pct: e.target.value })} />
            </Field>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// ─── Tarjetas por adquirente ──────────────────────────────────────────────
const BRANDS: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', diners: 'Diners Club', discover: 'Discover', amex: 'American Express', other: 'Otra' };
const PROVIDERS: Record<string, string> = { datafast: 'Datafast', medianet: 'Medianet', simulator: 'Simulador (pruebas)' };
const MONTH_OPTIONS = [3, 6, 9, 12, 18, 24, 36, 48];

interface Route {
  id: string;
  priority: number;
  card_brand: string | null;
  card_type: 'credit' | 'debit' | null;
  credit_mode: 'current' | 'deferred' | null;
  provider: string;
  payment_method_id: string | null;
  payment_method_name: string | null;
  commission_percent: number | null;
  money_account_name: string | null;
  deferred_months: number[];
  is_active: boolean;
  notes: string | null;
}

interface RoutesData {
  routes: Route[];
  methods: Array<{ id: string; name: string; commission_percent: number; money_account_name: string | null }>;
}

type RouteForm = Omit<Route, 'id' | 'payment_method_name' | 'commission_percent' | 'money_account_name'> & { id: string | null };

const emptyRoute = (priority: number): RouteForm => ({
  id: null, priority, card_brand: null, card_type: null, credit_mode: null, provider: 'datafast', payment_method_id: null, deferred_months: [], is_active: true, notes: null,
});

export function CardRoutesTab() {
  const { toast, confirm } = useFeedback();
  const data = useApiQuery<RoutesData>('/api/pos/config/card-routes', { staleTime: 0 });
  const [form, setForm] = useState<RouteForm | null>(null);
  const [saving, setSaving] = useState(false);
  if (data.loading || !data.data) return <Skeleton height={200} />;
  const { routes, methods } = data.data;

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      const body = { ...form, id: undefined };
      if (form.id) await api.patch(`/api/pos/config/card-routes/${form.id}`, body);
      else await api.post('/api/pos/config/card-routes', body);
      setForm(null);
      await data.refresh();
      toast('Regla guardada.', 'success');
    } catch (error) {
      toast(errorText(error, 'No se pudo guardar la regla.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function remove(r: Route) {
    if (!(await confirm({ title: 'Quitar regla', message: 'Las tarjetas que cubría pasan a la siguiente regla que coincida.', confirmLabel: 'Quitar', danger: true }))) return;
    try {
      await api.delete(`/api/pos/config/card-routes/${r.id}`);
      await data.refresh();
    } catch (error) {
      toast(errorText(error, 'No se pudo quitar la regla.'), 'error');
    }
  }

  const describe = (r: Pick<Route, 'card_brand' | 'card_type' | 'credit_mode'>) =>
    [r.card_brand ? BRANDS[r.card_brand] : 'Cualquier marca', r.card_type === 'credit' ? 'crédito' : r.card_type === 'debit' ? 'débito' : 'crédito o débito', r.credit_mode === 'deferred' ? 'diferido' : r.credit_mode === 'current' ? 'corriente' : 'cualquier plazo'].join(' · ');

  return (
    <div className={styles.stack}>
      <p className={styles.muted}>
        Sin reglas, el cajero elige el datáfono. Con reglas, el cajero indica la marca y si es crédito o débito, y la caja usa el datáfono del adquirente de la
        primera regla que coincida (por prioridad, de menor a mayor). La forma de pago de la regla fija la cuenta de dinero y la comisión, para que la conciliación
        cuadre cada liquidación por separado. El datáfono de cada adquirente se configura en Dispositivos.
      </p>
      <div className={styles.actions}>
        <Button icon={<Plus size={16} />} onClick={() => setForm(emptyRoute((routes.at(-1)?.priority ?? 0) + 10))}>Agregar regla</Button>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.reportTable}>
          <thead>
            <tr><th className={styles.num}>Prioridad</th><th>Tarjeta</th><th>Adquirente</th><th>Plazos diferidos</th><th>Forma de pago</th><th>Estado</th><th /></tr>
          </thead>
          <tbody>
            {routes.length === 0 && <tr><td colSpan={7} className={styles.muted}>Sin reglas: el cajero elige el datáfono en cada cobro.</td></tr>}
            {routes.map((r) => (
              <tr key={r.id}>
                <td className={styles.num}>{r.priority}</td>
                <td>{describe(r)}</td>
                <td>{PROVIDERS[r.provider] ?? r.provider}</td>
                <td>{r.credit_mode === 'current' || r.card_type === 'debit' ? '—' : r.deferred_months.length ? `${r.deferred_months.join(', ')} meses` : 'Todos'}</td>
                <td>
                  {r.payment_method_name ?? <span className={styles.muted}>La que elija el cajero</span>}
                  {r.payment_method_name && (
                    <div className={styles.muted}>
                      {r.money_account_name ?? 'Sin cuenta de dinero'} · comisión {formatNumber(r.commission_percent ?? 0)} %
                    </div>
                  )}
                </td>
                <td><Badge tone={r.is_active ? 'success' : 'neutral'}>{r.is_active ? 'Activa' : 'Inactiva'}</Badge></td>
                <td>
                  <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setForm({ ...r })}>Editar</Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void remove(r)}>Quitar</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {form && (
        <Dialog
          open
          onClose={() => setForm(null)}
          title={form.id ? 'Editar regla de tarjeta' : 'Nueva regla de tarjeta'}
          size="wide"
          footer={
            <>
              <Button variant="ghost" onClick={() => setForm(null)}>Cancelar</Button>
              <Button loading={saving} onClick={() => void save()}>Guardar</Button>
            </>
          }
        >
          <div className={styles.settingsGrid}>
            <Field label="Prioridad" hint="La regla con número menor se revisa primero.">
              <Input inputMode="numeric" value={String(form.priority)} onChange={(e) => setForm({ ...form, priority: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
            </Field>
            <Field label="Marca">
              <Select value={form.card_brand ?? ''} onChange={(e) => setForm({ ...form, card_brand: e.target.value || null })}>
                <option value="">Cualquier marca</option>
                {Object.entries(BRANDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </Select>
            </Field>
            <Field label="Tipo">
              <Select value={form.card_type ?? ''} onChange={(e) => setForm({ ...form, card_type: (e.target.value || null) as RouteForm['card_type'] })}>
                <option value="">Crédito o débito</option>
                <option value="credit">Crédito</option>
                <option value="debit">Débito</option>
              </Select>
            </Field>
            <Field label="Plazo">
              <Select value={form.credit_mode ?? ''} onChange={(e) => setForm({ ...form, credit_mode: (e.target.value || null) as RouteForm['credit_mode'] })}>
                <option value="">Corriente o diferido</option>
                <option value="current">Corriente</option>
                <option value="deferred">Diferido</option>
              </Select>
            </Field>
            <Field label="Adquirente" required>
              <Select value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}>
                {Object.entries(PROVIDERS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </Select>
            </Field>
            <Field label="Forma de pago" hint="Su cuenta de dinero y su comisión se usan en el cierre de caja y la conciliación.">
              <Select value={form.payment_method_id ?? ''} onChange={(e) => setForm({ ...form, payment_method_id: e.target.value || null })}>
                <option value="">La que elija el cajero</option>
                {methods.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.money_account_name ?? 'sin cuenta'}, {formatNumber(m.commission_percent)} %)</option>)}
              </Select>
            </Field>
            {form.card_type !== 'debit' && form.credit_mode !== 'current' && (
              <Field label="Plazos diferidos que acepta" hint="Sin marcar ninguno: acepta todos.">
                <div className={styles.filters}>
                  {MONTH_OPTIONS.map((m) => (
                    <label key={m}>
                      <input
                        type="checkbox"
                        checked={form.deferred_months.includes(m)}
                        onChange={(e) => setForm({ ...form, deferred_months: e.target.checked ? [...form.deferred_months, m].sort((a, b) => a - b) : form.deferred_months.filter((x) => x !== m) })}
                      />{' '}
                      {m}
                    </label>
                  ))}
                </div>
              </Field>
            )}
            <Field label="Estado">
              <Select value={form.is_active ? 'true' : 'false'} onChange={(e) => setForm({ ...form, is_active: e.target.value === 'true' })}>
                <option value="true">Activa</option>
                <option value="false">Inactiva</option>
              </Select>
            </Field>
            <Field label="Nota">
              <Input value={form.notes ?? ''} maxLength={200} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
          </div>
        </Dialog>
      )}
    </div>
  );
}
