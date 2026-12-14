'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { HandCoins, PackageCheck, Plus, Printer, Search, Wrench } from 'lucide-react';
import { Button, Dialog, Field, Input, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { cents, posApi, type PosCustomer } from '../pos-api';
import { smartPrint } from '../hardware';
import { Barcode } from './Barcode';
import { PrintArea } from './Printable';
import styles from '../register.module.css';
import rs from './repairs.module.css';

/*
 * Servicio técnico en la Caja (D89, D91). El equipo se cobra con la venta: la cajera agrega el DP, la batería
 * o la revisión, selecciona la fila y pulsa «Servicio»; al cobrar, la orden queda unida a esa factura y se
 * imprimen la etiqueta del equipo y el comprobante del cliente. Aquí se buscan los equipos del cliente,
 * se cobra el saldo (entra a la venta como una línea) y se entrega.
 */

export interface BalanceProduct {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  sale_price: number;
  iva_rate: number;
}

export interface RepairMeta {
  quick_jobs: string[];
  warranty_days: number;
  company: { name: string; phone: string | null } | null;
  conditions: string;
  privacy: string;
  balance_product: BalanceProduct | null;
}

export interface RepairSummary {
  id: string;
  number: string;
  status: string;
  status_label: string;
  open: boolean;
  customer_id: string;
  customer_name: string;
  contact_phone: string | null;
  device: string;
  job: string;
  price: number | null;
  paid: number;
  balance: number | null;
  pending_work: string | null;
  received_by: string | null;
  created_at: string;
  delivered_at: string | null;
  warranty_expires_on: string | null;
}

export interface RepairDetail extends RepairSummary {
  brand: string;
  model: string;
  warranty_days: number;
  final_price: number | null;
  estimated_price: number | null;
  received_by_name: string | null;
  company: { name: string; phone: string | null; branch_name: string | null } | null;
  payments: Array<{ id: string; kind: 'advance' | 'balance'; amount: number; method: string; method_name: string | null; created_at: string; created_by_name: string | null }>;
  sales: Array<{ id: string; kind: 'intake' | 'payment'; amount: number; sale_number: string; sri_document_number: string | null; voided: boolean; created_at: string; created_by_name: string | null }>;
  findings: Array<{ kind: string; title: string; description: string | null; created_at: string; created_by_name: string | null }>;
}

/** Lo que se anota al recibir: el resto (revisión, IMEI, fotos) lo completa el técnico en el ERP. */
export interface IntakeData {
  customer_id?: string;
  customer_name?: string;
  phone?: string;
  brand: string;
  model: string;
  job: string;
  notes?: string;
  price?: number | null;
}

type CustomerPick = { id: string; name: string; phone: string | null };

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const BRANDS = ['Samsung', 'iPhone', 'Apple', 'Xiaomi', 'Redmi', 'Poco', 'Motorola', 'Huawei', 'Honor', 'Oppo', 'Realme', 'Tecno', 'Infinix', 'Vivo', 'ZTE', 'Nokia', 'LG', 'Alcatel'];
const KIND_LABEL: Record<string, string> = { finding: 'Hallazgo', repair: 'Trabajo realizado', approval: 'Respuesta del cliente', delivery: 'Entrega' };
const num = (v: string) => Number(v.replace(',', '.'));
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Consumidor final (9999999999…): no es un cliente con nombre. */
export const isFinalConsumer = (c: Pick<PosCustomer, 'identification_number'> | null) => !c || /^9{10,13}$/.test(c.identification_number ?? '');

// Palabras de la pieza o del trabajo que no son parte del modelo («Display Samsung A12» → Samsung / A12).
const PART_WORDS = new Set(
  'display dp pantalla lcd oled incell touch tactil glass vidrio bateria bat pin de carga centro flex tapa trasera camara mano obra revision cambio original generico generica para del con y repuesto modulo puerto'.split(' '),
);

/** Adivina marca y modelo con el nombre del producto vendido; la cajera lo corrige si hace falta. */
export function guessDevice(names: string[]) {
  for (const name of names) {
    const words = name.split(/\s+/).filter(Boolean);
    const i = words.findIndex((w) => BRANDS.some((b) => fold(b) === fold(w)));
    if (i < 0) continue;
    const brand = BRANDS.find((b) => fold(b) === fold(words[i]))!;
    const model = words.slice(i + 1).filter((w) => !PART_WORDS.has(fold(w))).slice(0, 4).join(' ');
    return { brand, model };
  }
  return { brand: '', model: '' };
}

/* ─── Tickets: etiqueta del equipo y comprobante del cliente ────────────── */

/** Etiqueta para pegar en el equipo (reemplaza el papelito). */
export function RepairLabelView({ order }: { order: RepairDetail }) {
  return (
    <article className={styles.ticket} aria-label={`Etiqueta ${order.number}`}>
      <div className={`${styles.ticketCenter} ${styles.ticketStrong} ${rs.labelNumber}`}>{order.number}</div>
      <div className={styles.ticketCenter}>
        <Barcode value={order.number} height={36} module={1.4} />
      </div>
      <div className={styles.ticketStrong}>{order.customer_name}</div>
      {order.contact_phone && <div>Tel.: {order.contact_phone}</div>}
      <div className={styles.ticketStrong}>{order.device}</div>
      <div>Trabajo: {order.job}</div>
      <hr className={styles.ticketRule} />
      <Row label="Valor" value={order.price === null ? 'Por definir' : formatMoney(order.price)} />
      <Row label={order.balance === 0 && order.paid > 0 ? 'CANCELADO' : 'Abonado'} value={formatMoney(order.paid)} strong />
      {order.balance !== null && order.balance > 0 && <Row label="Saldo" value={formatMoney(order.balance)} strong />}
      <hr className={styles.ticketRule} />
      <div>Recibió: {order.received_by ?? '—'}</div>
      <div>{formatDateTime(order.created_at)}</div>
    </article>
  );
}

/** Comprobante que se lleva el cliente: con él (o su nombre o teléfono) se busca el equipo al volver. */
export function RepairReceiptView({ order, meta }: { order: RepairDetail; meta: RepairMeta | undefined }) {
  const conditions = (meta?.conditions ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return (
    <article className={styles.ticket} aria-label={`Comprobante ${order.number}`}>
      <div className={styles.ticketCenter}>
        <div className={styles.ticketStrong}>{order.company?.name ?? meta?.company?.name ?? ''}</div>
        {order.company?.branch_name && <div>{order.company.branch_name}</div>}
        {(order.company?.phone ?? meta?.company?.phone) && <div>Tel. {order.company?.phone ?? meta?.company?.phone}</div>}
        <div className={styles.ticketStrong}>COMPROBANTE DE SERVICIO TÉCNICO</div>
        <div className={`${styles.ticketStrong} ${rs.labelNumber}`}>{order.number}</div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="Fecha" value={formatDateTime(order.created_at)} />
      <Row label="Cliente" value={order.customer_name} />
      {order.contact_phone && <Row label="Teléfono" value={order.contact_phone} />}
      <Row label="Equipo" value={order.device} />
      <div>Trabajo: {order.job}</div>
      <hr className={styles.ticketRule} />
      <Row label="Valor" value={order.price === null ? 'Por definir' : formatMoney(order.price)} />
      {order.sales.filter((s) => !s.voided).map((s) => (
        <Row key={s.id} label={`Venta ${s.sri_document_number ?? s.sale_number}`} value={formatMoney(s.amount)} />
      ))}
      {order.payments.map((p) => (
        <Row key={p.id} label={`${p.kind === 'advance' ? 'Abono' : 'Pago'} (${p.method_name ?? p.method})`} value={formatMoney(p.amount)} />
      ))}
      <Row label={order.balance === 0 && order.paid > 0 ? 'CANCELADO' : 'Saldo pendiente'} value={formatMoney(order.balance ?? 0)} strong />
      <Row label="Recibió" value={order.received_by ?? '—'} />
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>
        <Barcode value={order.number} height={40} module={1.5} />
        <div>Presente este comprobante para retirar su equipo.</div>
      </div>
      {conditions.length > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>Condiciones</div>
          {conditions.map((c, i) => <div key={i}>{i + 1}. {c}</div>)}
          <div>Garantía: {order.warranty_days} días desde la entrega.</div>
        </>
      )}
      {meta?.privacy && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>Privacidad</div>
          {meta.privacy.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => <div key={i}>{l}</div>)}
        </>
      )}
      <div className={styles.ticketCenter}>Documento interno — el pago consta en la factura</div>
    </article>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={[styles.ticketRow, strong && styles.ticketStrong].filter(Boolean).join(' ')}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

/** Botones para imprimir la etiqueta y el comprobante (uno a la vez: la ticketera corta cada uno). */
function TicketButtons({ order, meta, autoPrint = false }: { order: RepairDetail; meta: RepairMeta | undefined; autoPrint?: boolean }) {
  const { toast } = useFeedback();
  const [doc, setDoc] = useState<'label' | 'receipt' | null>(null);
  const [queue, setQueue] = useState<Array<'label' | 'receipt'>>(autoPrint ? ['label', 'receipt'] : []);
  const busy = useRef(false);

  useEffect(() => {
    if (busy.current || !queue.length) return;
    const next = queue[0];
    if (doc !== next) {
      const id = requestAnimationFrame(() => setDoc(next));
      return () => cancelAnimationFrame(id);
    }
    busy.current = true;
    const id = requestAnimationFrame(async () => {
      const result = await smartPrint();
      if (result.error) toast(`${result.error} Se imprimió por el navegador.`, 'error');
      busy.current = false;
      setQueue((q) => q.slice(1));
    });
    return () => cancelAnimationFrame(id);
  }, [queue, doc, toast]);

  return (
    <>
      <div className={rs.actions}>
        <Button variant="secondary" icon={<Printer size={16} />} onClick={() => setQueue(['label'])}>Etiqueta del equipo</Button>
        <Button variant="secondary" icon={<Printer size={16} />} onClick={() => setQueue(['receipt'])}>Comprobante del cliente</Button>
        <Button variant="ghost" icon={<Printer size={16} />} onClick={() => setQueue(['label', 'receipt'])}>Imprimir los dos</Button>
      </div>
      {doc && (
        <PrintArea>
          {doc === 'label' ? <RepairLabelView order={order} /> : <RepairReceiptView order={order} meta={meta} />}
        </PrintArea>
      )}
    </>
  );
}

/* ─── Datos del equipo (botón «Servicio» o recepción sin venta) ─────────── */

function IntakeForm({ meta, initial, intro, showPrice, submitLabel, onSubmit, onCancel }: {
  meta: RepairMeta | undefined;
  initial: { customer: CustomerPick | null; brand?: string; model?: string; job?: string };
  intro?: ReactNode;
  /** Recepción sin venta: valor estimado opcional (presupuesto). */
  showPrice: boolean;
  submitLabel: string;
  onSubmit: (data: IntakeData) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [customer, setCustomer] = useState(initial.customer);
  const [name, setName] = useState('');
  const [hits, setHits] = useState<PosCustomer[]>([]);
  const [phone, setPhone] = useState(initial.customer?.phone ?? '');
  const [brand, setBrand] = useState(initial.brand ?? '');
  const [model, setModel] = useState(initial.model ?? '');
  const [job, setJob] = useState(initial.job ?? '');
  const [price, setPrice] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const term = name.trim();
    if (customer || term.length < 3) return;
    const controller = new AbortController();
    const t = setTimeout(() => {
      posApi.customers(term, controller.signal).then(setHits).catch(() => undefined);
    }, 300);
    return () => { clearTimeout(t); controller.abort(); };
  }, [name, customer]);

  const addJob = (j: string) => setJob((cur) => (cur.trim() ? `${cur.trim()}, ${j}` : j));

  async function save() {
    setError(null);
    if (!customer && !name.trim()) return setError('Escriba el nombre y apellido del cliente.');
    if (!brand.trim() || !model.trim()) return setError('Escriba la marca y el modelo del equipo.');
    if (!job.trim()) return setError('Escriba o elija qué se repara.');
    const priceValue = price.trim() === '' ? null : num(price);
    if (priceValue !== null && (!Number.isFinite(priceValue) || priceValue < 0)) return setError('El valor no es válido.');
    setSaving(true);
    try {
      await onSubmit({
        customer_id: customer?.id,
        customer_name: customer ? undefined : name.trim(),
        phone: phone.trim() || undefined,
        brand: brand.trim(),
        model: model.trim(),
        job: job.trim(),
        notes: notes.trim() || undefined,
        ...(showPrice ? { price: priceValue } : {}),
      });
    } catch (err) {
      setError(message(err, 'No se pudo registrar el equipo.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.stack}>
      {intro}
      <section className={rs.section}>
        <h3 className={rs.sectionTitle}>Cliente</h3>
        {customer ? (
          <div className={styles.row}>
            <span><strong>{customer.name}</strong>{customer.phone ? ` · ${customer.phone}` : ''}</span>
            <Button variant="ghost" size="sm" onClick={() => { setCustomer(null); setPhone(''); }}>Cambiar</Button>
          </div>
        ) : (
          <>
            <div className={styles.grid2}>
              <Field label="Nombre y apellido" required>
                <Input value={name} onChange={(e) => setName(e.target.value)} data-autofocus maxLength={200} />
              </Field>
              <Field label="Teléfono" hint="Opcional. Sirve para avisarle por WhatsApp.">
                <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} />
              </Field>
            </div>
            {hits.length > 0 && (
              <ul className={styles.list} aria-label="Clientes registrados">
                {hits.slice(0, 5).map((c) => (
                  <li key={c.id}>
                    <button type="button" className={styles.listItem} onClick={() => { setCustomer({ id: c.id, name: c.name, phone: c.phone ?? null }); setPhone(c.phone ?? ''); setHits([]); }}>
                      <span>{c.name}</span>
                      <span className={styles.note}>{c.phone ?? c.identification_number ?? ''} · ya registrado</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {customer && (
          <Field label="Teléfono para esta orden" hint="Opcional.">
            <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} />
          </Field>
        )}
      </section>

      <section className={rs.section}>
        <h3 className={rs.sectionTitle}>Equipo y trabajo</h3>
        <div className={styles.grid2}>
          <Field label="Marca" required>
            <Input value={brand} onChange={(e) => setBrand(e.target.value)} list="repair-brands" maxLength={60} />
          </Field>
          <Field label="Modelo" required>
            <Input value={model} onChange={(e) => setModel(e.target.value)} maxLength={80} placeholder="Ej.: A12, 11 Pro, Redmi Note 10" />
          </Field>
        </div>
        <datalist id="repair-brands">{BRANDS.map((b) => <option key={b} value={b} />)}</datalist>
        <div className={rs.chips} role="group" aria-label="Trabajos frecuentes">
          {(meta?.quick_jobs ?? []).map((j) => (
            <button key={j} type="button" className={rs.chip} onClick={() => addJob(j)}>{j}</button>
          ))}
        </div>
        <Field label="Qué se repara" required>
          <Input value={job} onChange={(e) => setJob(e.target.value)} maxLength={2000} />
        </Field>
        <Field label="Problema o nota (opcional)" hint="No anote el PIN, patrón ni contraseña del equipo.">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Ej.: se cayó, no da imagen; deja con estuche y chip" />
        </Field>
        {showPrice && (
          <Field label="Valor estimado (opcional)" hint="Sin cobro: garantía o presupuesto. Lo que se cobre se factura en la venta.">
            <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
        )}
      </section>

      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={rs.footer}>
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Volver</Button>
        <Button icon={<Wrench size={16} />} onClick={() => void save()} loading={saving}>{submitLabel}</Button>
      </div>
    </div>
  );
}

/* ─── Botón «Servicio» de la venta ──────────────────────────────────────── */

export interface ServiceLine {
  key: string;
  productId: string;
  name: string;
  total: number;
  /** Ya va a una orden (OS-…). */
  orderNumber?: string;
}

/**
 * Une las líneas elegidas de la venta a un equipo: uno nuevo (se registra al cobrar) o uno que ya está en el local
 * (por ejemplo el repuesto que se decidió después de la revisión).
 */
export function ServiceDialog({ lines, selectedKey, customer, onNew, onExisting, onClose }: {
  lines: ServiceLine[];
  selectedKey: string | null;
  customer: PosCustomer | null;
  onNew: (data: IntakeData, lineKeys: string[]) => void;
  onExisting: (order: RepairSummary, lineKeys: string[]) => void;
  onClose: () => void;
}) {
  const meta = useApiQuery<RepairMeta>('/api/pos/repairs/meta');
  const named = isFinalConsumer(customer) ? null : customer;
  const [keys, setKeys] = useState<string[]>(() => {
    const free = lines.filter((l) => !l.orderNumber);
    return selectedKey && free.some((l) => l.key === selectedKey) ? [selectedKey] : free.length === 1 ? [free[0].key] : [];
  });
  const [step, setStep] = useState<'lines' | 'new' | 'existing'>('lines');
  const [open, setOpen] = useState<RepairSummary[] | null>(null);
  const [orderId, setOrderId] = useState('');

  useEffect(() => {
    if (!named) return;
    api.get<{ items: RepairSummary[] }>(`/api/pos/repairs?customer_id=${named.id}`).then((r) => setOpen(r.items)).catch(() => setOpen([]));
  }, [named]);

  const chosen = lines.filter((l) => keys.includes(l.key));
  const total = cents(chosen.reduce((t, l) => t + l.total, 0));
  const guess = guessDevice(chosen.map((l) => l.name));
  const toggle = (key: string) => setKeys((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]));
  const target = open?.find((o) => o.id === orderId) ?? null;

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title="Servicio técnico"
      description="Elija las líneas de la venta que son del equipo. Al cobrar, la orden queda unida a esta factura."
    >
      {step === 'lines' && (
        <div className={styles.stack}>
          <section className={rs.section}>
            <h3 className={rs.sectionTitle}>Líneas de la venta</h3>
            <ul className={rs.lines}>
              {lines.map((l) => (
                <li key={l.key}>
                  <label className={l.orderNumber ? rs.lineTaken : undefined}>
                    <input type="checkbox" checked={keys.includes(l.key)} disabled={Boolean(l.orderNumber)} onChange={() => toggle(l.key)} />
                    <span>{l.name}</span>
                    <span className={rs.lineMoney}>{l.orderNumber ? `va a ${l.orderNumber}` : formatMoney(l.total)}</span>
                  </label>
                </li>
              ))}
            </ul>
            <p className={styles.note}>Se cobra en esta venta para el equipo: <strong>{formatMoney(total)}</strong> (con IVA). Un estuche o una mica no se marcan.</p>
          </section>
          {named && open && open.length > 0 && (
            <section className={rs.section}>
              <h3 className={rs.sectionTitle}>Equipos de {named.name} que están en el local</h3>
              <ul className={styles.list}>
                {open.map((o) => (
                  <li key={o.id}>
                    <label className={`${styles.listItem} ${rs.orderItem}`}>
                      <span className={rs.orderMain}>
                        <span><input type="radio" name="repair-target" checked={orderId === o.id} onChange={() => setOrderId(o.id)} /> <strong>{o.number}</strong> · {o.device} · {o.job}</span>
                        <small>{formatDate(o.created_at)}{o.pending_work ? ` · Falta: ${o.pending_work}` : ''}</small>
                      </span>
                      <span className={`${rs.status} ${rs[`st_${o.status}`] ?? ''}`}>{o.status_label}</span>
                      <span className={rs.orderMoney}>{o.balance ? `Saldo ${formatMoney(o.balance)}` : o.paid ? 'Pagado' : ''}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className={rs.footer}>
            <Button variant="secondary" onClick={onClose}>Cancelar</Button>
            {target ? (
              <Button icon={<HandCoins size={16} />} disabled={!chosen.length} onClick={() => onExisting(target, keys)}>
                Cobrar para {target.number}
              </Button>
            ) : null}
            <Button icon={<Wrench size={16} />} disabled={!chosen.length} onClick={() => setStep('new')}>Equipo nuevo…</Button>
          </div>
        </div>
      )}
      {step === 'new' && (
        <IntakeForm
          meta={meta.data}
          initial={{ customer: named ? { id: named.id, name: named.name, phone: named.phone ?? null } : null, brand: guess.brand, model: guess.model, job: chosen.map((l) => l.name).join(', ') }}
          intro={<p className={styles.note}>Se cobra en esta venta: <strong>{formatMoney(total)}</strong>. El equipo se registra al cobrar y se imprimen la etiqueta y el comprobante.</p>}
          showPrice={false}
          submitLabel="Listo: se registra al cobrar"
          onSubmit={(data) => onNew(data, keys)}
          onCancel={() => setStep('lines')}
        />
      )}
    </Dialog>
  );
}

/* ─── Entregar ──────────────────────────────────────────────────────────── */

function DeliverForm({ order, onDone, onCancel, onChargeBalance }: {
  order: RepairDetail;
  onDone: (o: RepairDetail) => void;
  onCancel: () => void;
  onChargeBalance: (() => void) | null;
}) {
  const ready = order.status === 'ready';
  const [outcome, setOutcome] = useState<'delivered' | 'returned'>(ready ? 'delivered' : 'returned');
  const [who, setWho] = useState(order.customer_name);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const owes = outcome === 'delivered' && (order.balance ?? 0) > 0;

  async function save() {
    setError(null);
    if (!who.trim()) return setError('Escriba quién retira el equipo.');
    setSaving(true);
    try {
      const done = await api.post<RepairDetail>(`/api/pos/repairs/${order.id}/deliver`, { outcome, received_by_name: who.trim(), note: note.trim() || undefined });
      onDone(done);
    } catch (err) {
      setError(message(err, 'No se pudo registrar la entrega.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={rs.segmented} role="radiogroup" aria-label="Cómo se entrega">
        <label className={outcome === 'delivered' ? rs.segOn : undefined} title={ready ? undefined : 'El técnico aún no lo marcó «Listo para retirar».'}>
          <input type="radio" name="repair-out" aria-label="Reparado" disabled={!ready} checked={outcome === 'delivered'} onChange={() => setOutcome('delivered')} /> Reparado
        </label>
        <label className={outcome === 'returned' ? rs.segOn : undefined}>
          <input type="radio" name="repair-out" aria-label="Devolver sin reparar" checked={outcome === 'returned'} onChange={() => setOutcome('returned')} /> Devolver sin reparar
        </label>
      </div>
      {!ready && <p className={styles.note}>El técnico todavía no lo marcó «Listo para retirar». Solo se puede devolver sin reparar.</p>}
      <dl className={rs.totals}>
        <div><dt>Valor</dt><dd>{order.price === null ? 'Por definir' : formatMoney(order.price)}</dd></div>
        <div><dt>Facturado</dt><dd>{formatMoney(order.paid)}</dd></div>
        <div><dt>Saldo</dt><dd className={rs.big}>{formatMoney(outcome === 'delivered' ? order.balance ?? 0 : 0)}</dd></div>
      </dl>
      {owes && (
        <div className={rs.pending}>
          Falta cobrar {formatMoney(order.balance ?? 0)}. Cóbrelo en la venta y después entregue.{' '}
          {onChargeBalance && <Button size="sm" icon={<HandCoins size={14} />} onClick={onChargeBalance}>Cobrar saldo</Button>}
        </div>
      )}
      {outcome === 'returned' && <p className={styles.note}>Se queda con lo ya facturado ({formatMoney(order.paid)}). Si hay que devolver dinero, se hace con «Devoluciones» sobre la venta.</p>}
      <div className={styles.grid2}>
        <Field label="Quién retira" required>
          <Input value={who} onChange={(e) => setWho(e.target.value)} maxLength={150} />
        </Field>
        <Field label="Observaciones (opcional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={rs.footer}>
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Volver</Button>
        <Button icon={<PackageCheck size={16} />} onClick={() => void save()} loading={saving} disabled={owes}>Entregar</Button>
      </div>
    </div>
  );
}

/* ─── Ficha de la orden ─────────────────────────────────────────────────── */

function OrderView({ order, meta, justCreated, onDeliver, onChargeBalance, onNewForCustomer }: {
  order: RepairDetail;
  meta: RepairMeta | undefined;
  justCreated: boolean;
  onDeliver: () => void;
  onChargeBalance: ((amount: number) => void) | null;
  onNewForCustomer: () => void;
}) {
  const [amount, setAmount] = useState(order.balance ? order.balance.toFixed(2) : '');
  const value = num(amount || 'x');
  const amountOk = Number.isFinite(value) && value > 0 && value <= (order.balance ?? 0) + 0.001;
  return (
    <div className={styles.stack}>
      {justCreated && <p className={rs.ok} role="status">Equipo registrado como {order.number}. Pegue la etiqueta en el equipo y entregue el comprobante al cliente.</p>}
      <div className={rs.head}>
        <div>
          <div className={rs.number}>{order.number}</div>
          <div><strong>{order.customer_name}</strong>{order.contact_phone ? ` · ${order.contact_phone}` : ''}</div>
          <div>{order.device} · {order.job}</div>
        </div>
        <span className={`${rs.status} ${rs[`st_${order.status}`] ?? ''}`}>{order.status_label}</span>
      </div>
      <dl className={rs.totals}>
        <div><dt>Valor</dt><dd>{order.price === null ? 'Por definir' : formatMoney(order.price)}</dd></div>
        <div><dt>Facturado</dt><dd>{formatMoney(order.paid)}</dd></div>
        <div><dt>Saldo</dt><dd className={rs.big}>{order.balance === null ? '—' : formatMoney(order.balance)}</dd></div>
      </dl>
      <div className={rs.meta}>
        Recibió {order.received_by ?? '—'} el {formatDateTime(order.created_at)}
        {order.delivered_at && <> · Entregado el {formatDateTime(order.delivered_at)}{order.received_by_name ? ` a ${order.received_by_name}` : ''}</>}
        {order.warranty_expires_on && <> · Garantía hasta el {formatDate(order.warranty_expires_on)}</>}
      </div>
      {order.pending_work && (
        <div className={rs.pending}><strong>Queda por hacer:</strong> {order.pending_work}</div>
      )}
      {order.open && (order.balance ?? 0) > 0 && (
        <section className={rs.section}>
          <h3 className={rs.sectionTitle}>Cobrar saldo</h3>
          {onChargeBalance ? (
            <div className={rs.chargeRow}>
              <Field label="Valor a cobrar" hint={`Saldo ${formatMoney(order.balance ?? 0)}. Puede cobrar menos si deja un abono.`}>
                <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
              <Button icon={<HandCoins size={16} />} disabled={!amountOk} onClick={() => onChargeBalance(cents(value))}>Agregar a la venta</Button>
            </div>
          ) : (
            <p className={styles.note}>Para cobrar saldos, el administrador elige el producto «Servicio técnico» en el ERP (Servicio técnico → Condiciones y garantía).</p>
          )}
        </section>
      )}
      <section className={rs.section}>
        <h3 className={rs.sectionTitle}>Lo que registró el técnico</h3>
        {order.findings.length === 0 ? (
          <p className={styles.note}>Todavía no hay registros del técnico.</p>
        ) : (
          <ul className={rs.timeline}>
            {order.findings.map((f, i) => (
              <li key={i}>
                <span className={rs.when}>{formatDateTime(f.created_at)} · {KIND_LABEL[f.kind] ?? f.kind}{f.created_by_name ? ` · ${f.created_by_name}` : ''}</span>
                <strong>{f.title}</strong>
                {f.description && <span>{f.description}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      {(order.sales.length > 0 || order.payments.length > 0) && (
        <section className={rs.section}>
          <h3 className={rs.sectionTitle}>Ventas</h3>
          {order.sales.map((s) => (
            <div key={s.id} className={`${styles.row} ${s.voided ? rs.voided : ''}`}>
              <span>
                {formatDateTime(s.created_at)} · {s.kind === 'intake' ? 'Al recibir' : 'Saldo'} · Venta {s.sri_document_number ?? s.sale_number}
                {s.created_by_name ? ` · ${s.created_by_name}` : ''}{s.voided ? ' · ANULADA (no cuenta)' : ''}
              </span>
              <span>{formatMoney(s.amount)}</span>
            </div>
          ))}
          {order.payments.map((p) => (
            <div key={p.id} className={styles.row}>
              <span>{formatDateTime(p.created_at)} · {p.kind === 'advance' ? 'Abono' : 'Saldo'} · {p.method_name ?? p.method}{p.created_by_name ? ` · ${p.created_by_name}` : ''}</span>
              <span>{formatMoney(p.amount)}</span>
            </div>
          ))}
        </section>
      )}
      <TicketButtons key={order.id + (justCreated ? '-new' : '')} order={order} meta={meta} autoPrint={justCreated} />
      <div className={rs.actions}>
        {order.open && <Button variant="secondary" icon={<PackageCheck size={16} />} onClick={onDeliver}>Entregar al cliente…</Button>}
        <Button variant="secondary" icon={<Plus size={16} />} onClick={onNewForCustomer}>Otro equipo de este cliente</Button>
      </div>
    </div>
  );
}

/* ─── Ventana principal: buscar, cobrar saldo y entregar ────────────────── */

type View =
  | { kind: 'search' }
  | { kind: 'free'; customer: CustomerPick | null }
  | { kind: 'order'; order: RepairDetail; justCreated?: boolean }
  | { kind: 'deliver'; order: RepairDetail };

export function RepairsDialog({ onClose, initialOrderId, autoPrint, onChargeBalance, onNewDevice }: {
  onClose: () => void;
  /** Recién registrado con la venta: abre la orden e imprime la etiqueta y el comprobante. */
  initialOrderId?: string;
  autoPrint?: boolean;
  /** Agrega el saldo a la venta como una línea (y cierra esta ventana). */
  onChargeBalance: (order: RepairDetail, amount: number, product: BalanceProduct) => void;
  /** Otro equipo del cliente: se deja al cliente en la venta para facturar y pulsar «Servicio». */
  onNewDevice: (customer: CustomerPick) => void;
}) {
  const meta = useApiQuery<RepairMeta>('/api/pos/repairs/meta');
  const [view, setView] = useState<View>({ kind: 'search' });
  const [q, setQ] = useState('');
  const [items, setItems] = useState<RepairSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const product = meta.data?.balance_product ?? null;

  useEffect(() => {
    if (!initialOrderId) return;
    api.get<RepairDetail>(`/api/pos/repairs/${initialOrderId}`)
      .then((order) => setView({ kind: 'order', order, justCreated: Boolean(autoPrint) }))
      .catch((err) => setError(message(err, 'No se pudo abrir la orden.')));
  }, [initialOrderId, autoPrint]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        setItems((await api.get<{ items: RepairSummary[] }>(`/api/pos/repairs?q=${encodeURIComponent(term)}`)).items);
        setError(null);
      } catch (err) {
        setError(message(err, 'No se pudo buscar.'));
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  async function open(id: string) {
    try {
      setView({ kind: 'order', order: await api.get<RepairDetail>(`/api/pos/repairs/${id}`) });
    } catch (err) {
      setError(message(err, 'No se pudo abrir la orden.'));
    }
  }

  const charge = product ? (order: RepairDetail) => (amount: number) => onChargeBalance(order, amount, product) : null;

  // Agrupa por cliente: un cliente puede tener varios equipos.
  const groups: Array<{ customer: string; customerId: string; phone: string | null; orders: RepairSummary[] }> = [];
  for (const o of q.trim().length >= 2 ? items ?? [] : []) {
    const g = groups.find((x) => x.customerId === o.customer_id);
    if (g) g.orders.push(o);
    else groups.push({ customer: o.customer_name, customerId: o.customer_id, phone: o.contact_phone, orders: [o] });
  }

  const title =
    view.kind === 'free' ? 'Recibir sin cobrar' : view.kind === 'order' ? `Orden ${view.order.number}` : view.kind === 'deliver' ? `Entregar ${view.order.number}` : 'Servicio técnico';

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={title}
      description={view.kind === 'search' ? 'Escanee la etiqueta o el comprobante, o escriba el número, el nombre o el teléfono.' : undefined}
      footer={
        view.kind === 'search' ? (
          <Button variant="ghost" onClick={onClose}>Cerrar</Button>
        ) : view.kind === 'order' ? (
          <>
            <Button variant="ghost" onClick={() => setView({ kind: 'search' })}>Volver a la búsqueda</Button>
            <Button variant="ghost" onClick={onClose}>Cerrar</Button>
          </>
        ) : undefined
      }
    >
      {view.kind === 'search' && (
        <div className={styles.stack}>
          <div className={rs.searchRow}>
            <Field label="Buscar equipo">
              <Input value={q} onChange={(e) => setQ(e.target.value)} data-autofocus placeholder="OS-000123, nombre, teléfono o IMEI" />
            </Field>
            <Button variant="secondary" icon={<Plus size={16} />} onClick={() => setView({ kind: 'free', customer: null })}>Recibir sin cobrar</Button>
          </div>
          <p className={rs.howto}>
            <Wrench size={14} aria-hidden /> Equipo que se cobra: agregue el DP, la batería o la revisión a la venta, selecciónelo y pulse <strong>Servicio</strong>.
            «Recibir sin cobrar» es para garantías o presupuestos.
          </p>
          {error && <p className={styles.error} role="alert">{error}</p>}
          {q.trim().length < 2 ? (
            <p className={styles.note}><Search size={14} aria-hidden /> Un cliente puede tener varios equipos: al buscarlo salen todos.</p>
          ) : searching && !items ? (
            <p className={styles.note}>Buscando…</p>
          ) : groups.length === 0 ? (
            <p className={styles.note}>No hay equipos con «{q.trim()}».</p>
          ) : (
            groups.map((g) => (
              <section key={g.customerId} className={rs.group}>
                <div className={rs.groupHead}>
                  <strong>{g.customer}</strong>
                  {g.phone && <span className={styles.note}>{g.phone}</span>}
                  <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => onNewDevice({ id: g.customerId, name: g.customer, phone: g.phone })}>Otro equipo</Button>
                </div>
                <ul className={styles.list}>
                  {g.orders.map((o) => (
                    <li key={o.id}>
                      <button type="button" className={`${styles.listItem} ${rs.orderItem}`} onClick={() => void open(o.id)}>
                        <span className={rs.orderMain}>
                          <span><strong>{o.number}</strong> · {o.device} · {o.job}</span>
                          <small>{formatDate(o.created_at)}{o.pending_work ? ` · Falta: ${o.pending_work}` : ''}</small>
                        </span>
                        <span className={`${rs.status} ${rs[`st_${o.status}`] ?? ''}`}>{o.status_label}</span>
                        <span className={rs.orderMoney}>{!o.open ? (o.delivered_at ? formatDate(o.delivered_at) : '') : o.balance ? `Saldo ${formatMoney(o.balance)}` : o.paid ? 'Pagado' : ''}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      )}
      {view.kind === 'free' && (
        <IntakeForm
          meta={meta.data}
          initial={{ customer: view.customer }}
          intro={<p className={styles.note}>Sin cobro (garantía o presupuesto). Si hay que cobrar, hágalo con la venta y el botón «Servicio».</p>}
          showPrice
          submitLabel="Registrar equipo"
          onCancel={() => setView({ kind: 'search' })}
          onSubmit={async (data) => setView({ kind: 'order', order: await api.post<RepairDetail>('/api/pos/repairs', data), justCreated: true })}
        />
      )}
      {view.kind === 'order' && (
        <OrderView
          key={view.order.id}
          order={view.order}
          meta={meta.data}
          justCreated={Boolean(view.justCreated)}
          onDeliver={() => setView({ kind: 'deliver', order: view.order })}
          onChargeBalance={charge ? charge(view.order) : null}
          onNewForCustomer={() => onNewDevice({ id: view.order.customer_id, name: view.order.customer_name, phone: view.order.contact_phone })}
        />
      )}
      {view.kind === 'deliver' && (
        <DeliverForm
          order={view.order}
          onCancel={() => setView({ kind: 'order', order: view.order })}
          onDone={(order) => setView({ kind: 'order', order })}
          onChargeBalance={charge && view.order.balance ? () => charge(view.order)(view.order.balance ?? 0) : null}
        />
      )}
    </Dialog>
  );
}
