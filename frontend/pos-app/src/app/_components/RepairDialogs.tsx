'use client';

import { useEffect, useRef, useState } from 'react';
import { PackageCheck, Plus, Printer, Search, Wrench } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { cents, posApi, type ConfiguredPaymentMethod, type PosCustomer } from '../pos-api';
import { smartPrint } from '../hardware';
import { detailsPayload, detailsProblem, emptyDetails, PaymentDetailsFields, type PaymentDetailsInput } from './PaymentFields';
import { Barcode } from './Barcode';
import { PrintArea } from './Printable';
import styles from '../register.module.css';
import rs from './repairs.module.css';

/*
 * Servicio técnico en la Caja (D89). Reemplaza el papelito pegado en el equipo: la cajera anota lo mínimo
 * (cliente, equipo, trabajo, valor y abono), imprime la etiqueta para el equipo y el comprobante del cliente.
 * El técnico completa la revisión en el ERP. Al volver el cliente se busca aquí y se entrega cobrando el saldo.
 */

interface RepairMeta {
  quick_jobs: string[];
  warranty_days: number;
  company: { name: string; phone: string | null } | null;
  conditions: string;
  privacy: string;
}

interface RepairSummary {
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

interface RepairDetail extends RepairSummary {
  brand: string;
  model: string;
  warranty_days: number;
  final_price: number | null;
  estimated_price: number | null;
  received_by_name: string | null;
  company: { name: string; phone: string | null; branch_name: string | null } | null;
  payments: Array<{ id: string; kind: 'advance' | 'balance'; amount: number; method: string; method_name: string | null; created_at: string; created_by_name: string | null }>;
  findings: Array<{ kind: string; title: string; description: string | null; created_at: string; created_by_name: string | null }>;
}

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const BRANDS = ['Samsung', 'iPhone', 'Xiaomi', 'Redmi', 'Motorola', 'Huawei', 'Honor', 'Oppo', 'Realme', 'Tecno', 'Infinix', 'ZTE', 'Nokia', 'LG'];
const KIND_LABEL: Record<string, string> = { finding: 'Hallazgo', repair: 'Trabajo realizado', approval: 'Respuesta del cliente', delivery: 'Entrega' };
const num = (v: string) => Number(v.replace(',', '.'));

/* ─── Cobro (efectivo, tarjeta, transferencia…) ─────────────────────────── */

function usePayment() {
  const methodsQuery = useApiQuery<{ methods: ConfiguredPaymentMethod[] }>('/api/payment-methods');
  const methods = (methodsQuery.data?.methods ?? []).filter((m) => !['credit_note', 'other'].includes(m.kind));
  const [methodId, setMethodId] = useState('');
  const method = methods.find((m) => m.id === methodId) ?? methods.find((m) => m.kind === 'cash') ?? methods[0];
  const [received, setReceived] = useState('');
  const [details, setDetails] = useState<PaymentDetailsInput>(emptyDetails);
  return { methods, method, methodId, setMethodId, received, setReceived, details, setDetails };
}

type Payment = ReturnType<typeof usePayment>;

function paymentProblem(p: Payment, amount: number) {
  if (amount <= 0) return null;
  if (!p.method) return 'No hay formas de pago configuradas.';
  if (p.method.kind === 'cash') {
    const r = p.received.trim() === '' ? amount : num(p.received);
    return !Number.isFinite(r) || r < amount ? 'El efectivo recibido no alcanza.' : null;
  }
  return detailsProblem(p.method.kind, p.details, p.method.requires_reference);
}

function paymentBody(p: Payment, amount: number) {
  if (!p.method || amount <= 0) return undefined;
  return {
    payment_method_id: p.method.id,
    ...(p.method.kind === 'cash' ? { tendered_amount: cents(p.received.trim() === '' ? amount : num(p.received)) } : detailsPayload(p.method.kind, p.details)),
  };
}

function PaymentFieldsBlock({ p, amount }: { p: Payment; amount: number }) {
  const received = p.received.trim() === '' ? amount : num(p.received);
  const change = p.method?.kind === 'cash' && Number.isFinite(received) && received >= amount ? cents(received - amount) : 0;
  return (
    <>
      <div className={styles.paymentLine}>
        <Field label="Forma de pago">
          <Select value={p.method?.id ?? ''} onChange={(e) => { p.setMethodId(e.target.value); p.setDetails(emptyDetails()); }}>
            {p.methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </Field>
        <Field label="A cobrar">
          <Input value={formatMoney(amount)} readOnly tabIndex={-1} />
        </Field>
        {p.method?.kind === 'cash' ? (
          <Field label="Recibido">
            <Input inputMode="decimal" value={p.received} placeholder={amount.toFixed(2)} onChange={(e) => p.setReceived(e.target.value)} />
          </Field>
        ) : (
          <span className={styles.hint}>{p.method ? detailsProblem(p.method.kind, p.details, p.method.requires_reference) ?? 'Datos completos' : ''}</span>
        )}
        {change > 0 ? <span className={rs.change}>Vuelto {formatMoney(change)}</span> : <span />}
      </div>
      {p.method && <PaymentDetailsFields kind={p.method.kind} requiresReference={p.method.requires_reference} value={p.details} onChange={(patch) => p.setDetails((d) => ({ ...d, ...patch }))} />}
    </>
  );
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
      <div className={styles.ticketCenter}>Documento interno — no es comprobante tributario</div>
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

/* ─── Recibir equipo ────────────────────────────────────────────────────── */

function IntakeForm({ meta, initialCustomer, onSaved, onCancel }: {
  meta: RepairMeta | undefined;
  initialCustomer: { id: string; name: string; phone: string | null } | null;
  onSaved: (order: RepairDetail) => void;
  onCancel: () => void;
}) {
  const [customer, setCustomer] = useState(initialCustomer);
  const [name, setName] = useState('');
  const [hits, setHits] = useState<PosCustomer[]>([]);
  const [phone, setPhone] = useState(initialCustomer?.phone ?? '');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [job, setJob] = useState('');
  const [price, setPrice] = useState('');
  const [mode, setMode] = useState<'paid' | 'advance' | 'none'>('advance');
  const [advance, setAdvance] = useState('');
  const [notes, setNotes] = useState('');
  const pay = usePayment();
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

  const priceValue = price.trim() === '' ? null : num(price);
  const amount = mode === 'paid' ? (priceValue ?? 0) : mode === 'advance' ? (advance.trim() === '' ? 0 : num(advance)) : 0;
  const addJob = (j: string) => setJob((cur) => (cur.trim() ? `${cur.trim()}, ${j}` : j));

  async function save() {
    setError(null);
    if (!customer && !name.trim()) return setError('Escriba el nombre y apellido del cliente.');
    if (!brand.trim() || !model.trim()) return setError('Escriba la marca y el modelo del equipo.');
    if (!job.trim()) return setError('Escriba o elija qué se repara.');
    if (priceValue !== null && (!Number.isFinite(priceValue) || priceValue < 0)) return setError('El valor no es válido.');
    if (mode === 'paid' && priceValue === null) return setError('Escriba el valor para marcarlo como cancelado.');
    if (!Number.isFinite(amount) || amount < 0) return setError('El abono no es válido.');
    if (priceValue !== null && amount > priceValue) return setError('El abono no puede ser mayor que el valor.');
    const problem = paymentProblem(pay, amount);
    if (problem) return setError(problem);
    setSaving(true);
    try {
      const order = await api.post<RepairDetail>('/api/pos/repairs', {
        customer_id: customer?.id,
        customer_name: customer ? undefined : name.trim(),
        phone: phone.trim() || undefined,
        brand: brand.trim(),
        model: model.trim(),
        job: job.trim(),
        price: priceValue,
        paid: cents(amount),
        notes: notes.trim() || undefined,
        payment: paymentBody(pay, amount),
      });
      onSaved(order);
    } catch (err) {
      setError(message(err, 'No se pudo registrar el equipo.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.stack}>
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
        <Field label="Nota (opcional)" hint="No anote el PIN, patrón ni contraseña del equipo.">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Ej.: deja con estuche y chip" />
        </Field>
      </section>

      <section className={rs.section}>
        <h3 className={rs.sectionTitle}>Valor y pago</h3>
        <div className={styles.grid2}>
          <Field label="Valor de la reparación" hint="Vacío si el técnico debe revisar primero.">
            <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
          <div className={rs.segmented} role="radiogroup" aria-label="Pago">
            {([['paid', 'Cancelado'], ['advance', 'Abono'], ['none', 'Sin pago']] as const).map(([k, l]) => (
              <label key={k} className={mode === k ? rs.segOn : undefined}>
                <input type="radio" name="repair-pay" aria-label={l} checked={mode === k} onChange={() => setMode(k)} /> {l}
              </label>
            ))}
          </div>
        </div>
        {mode === 'advance' && (
          <Field label="Abono">
            <Input inputMode="decimal" value={advance} onChange={(e) => setAdvance(e.target.value)} />
          </Field>
        )}
        {amount > 0 && <PaymentFieldsBlock p={pay} amount={cents(amount)} />}
      </section>

      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={rs.footer}>
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Volver</Button>
        <Button icon={<Wrench size={16} />} onClick={() => void save()} loading={saving}>
          {amount > 0 ? `Registrar y cobrar ${formatMoney(cents(amount))}` : 'Registrar equipo'}
        </Button>
      </div>
    </div>
  );
}

/* ─── Entregar ──────────────────────────────────────────────────────────── */

function DeliverForm({ order, onDone, onCancel }: { order: RepairDetail; onDone: (o: RepairDetail) => void; onCancel: () => void }) {
  const ready = order.status === 'ready';
  const [outcome, setOutcome] = useState<'delivered' | 'returned'>(ready ? 'delivered' : 'returned');
  const [finalPrice, setFinalPrice] = useState(String(order.final_price ?? order.estimated_price ?? ''));
  const [returnFee, setReturnFee] = useState('');
  const [who, setWho] = useState(order.customer_name);
  const [note, setNote] = useState('');
  const pay = usePayment();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const priceValue = outcome === 'delivered' ? num(finalPrice || 'x') : returnFee.trim() === '' ? 0 : num(returnFee);
  const balance = Number.isFinite(priceValue) ? cents(Math.max(priceValue - order.paid, 0)) : 0;
  const refund = Number.isFinite(priceValue) && order.paid > priceValue ? cents(order.paid - priceValue) : 0;

  async function save() {
    setError(null);
    if (!who.trim()) return setError('Escriba quién retira el equipo.');
    if (!Number.isFinite(priceValue) || priceValue < 0) return setError(outcome === 'delivered' ? 'Escriba el precio final.' : 'El valor de revisión no es válido.');
    const problem = paymentProblem(pay, balance);
    if (problem) return setError(problem);
    setSaving(true);
    try {
      const done = await api.post<RepairDetail>(`/api/pos/repairs/${order.id}/deliver`, {
        outcome,
        final_price: priceValue,
        received_by_name: who.trim(),
        note: note.trim() || undefined,
        payment: paymentBody(pay, balance),
      });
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
          <input type="radio" name="repair-out" disabled={!ready} checked={outcome === 'delivered'} onChange={() => setOutcome('delivered')} /> Reparado
        </label>
        <label className={outcome === 'returned' ? rs.segOn : undefined}>
          <input type="radio" name="repair-out" checked={outcome === 'returned'} onChange={() => setOutcome('returned')} /> Devolver sin reparar
        </label>
      </div>
      {!ready && <p className={styles.note}>El técnico todavía no lo marcó «Listo para retirar». Solo se puede devolver sin reparar.</p>}
      <div className={styles.grid2}>
        {outcome === 'delivered' ? (
          <Field label="Precio final" required>
            <Input inputMode="decimal" value={finalPrice} onChange={(e) => setFinalPrice(e.target.value)} />
          </Field>
        ) : (
          <Field label="Valor de revisión" hint="Vacío si no se cobra nada.">
            <Input inputMode="decimal" value={returnFee} onChange={(e) => setReturnFee(e.target.value)} />
          </Field>
        )}
        <Field label="Quién retira" required>
          <Input value={who} onChange={(e) => setWho(e.target.value)} maxLength={150} />
        </Field>
      </div>
      <dl className={rs.totals}>
        <div><dt>Pagado</dt><dd>{formatMoney(order.paid)}</dd></div>
        <div><dt>Saldo a cobrar</dt><dd className={rs.big}>{formatMoney(balance)}</dd></div>
      </dl>
      {refund > 0 && <p className={styles.error}>Lo pagado supera el valor: devuelva {formatMoney(refund)} al cliente con «Movimientos» de la caja.</p>}
      {balance > 0 && <PaymentFieldsBlock p={pay} amount={balance} />}
      <Field label="Observaciones (opcional)">
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </Field>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={rs.footer}>
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Volver</Button>
        <Button icon={<PackageCheck size={16} />} onClick={() => void save()} loading={saving}>
          {balance > 0 ? `Entregar y cobrar ${formatMoney(balance)}` : 'Entregar'}
        </Button>
      </div>
    </div>
  );
}

/* ─── Ficha de la orden ─────────────────────────────────────────────────── */

function OrderView({ order, meta, justCreated, onDeliver, onNewForCustomer }: {
  order: RepairDetail;
  meta: RepairMeta | undefined;
  justCreated: boolean;
  onDeliver: () => void;
  onNewForCustomer: () => void;
}) {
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
        <div><dt>Pagado</dt><dd>{formatMoney(order.paid)}</dd></div>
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
      {order.payments.length > 0 && (
        <section className={rs.section}>
          <h3 className={rs.sectionTitle}>Pagos</h3>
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
        {order.open && <Button icon={<PackageCheck size={16} />} onClick={onDeliver}>Entregar al cliente…</Button>}
        <Button variant="secondary" icon={<Plus size={16} />} onClick={onNewForCustomer}>Recibir otro equipo de este cliente</Button>
      </div>
    </div>
  );
}

/* ─── Ventana principal ─────────────────────────────────────────────────── */

type View =
  | { kind: 'search' }
  | { kind: 'new'; customer: { id: string; name: string; phone: string | null } | null }
  | { kind: 'order'; order: RepairDetail; justCreated?: boolean }
  | { kind: 'deliver'; order: RepairDetail };

export function RepairsDialog({ onClose }: { onClose: () => void }) {
  const meta = useApiQuery<RepairMeta>('/api/pos/repairs/meta');
  const [view, setView] = useState<View>({ kind: 'search' });
  const [q, setQ] = useState('');
  const [items, setItems] = useState<RepairSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  // Agrupa por cliente: un cliente puede tener varios equipos.
  const groups: Array<{ customer: string; customerId: string; phone: string | null; orders: RepairSummary[] }> = [];
  for (const o of q.trim().length >= 2 ? items ?? [] : []) {
    const g = groups.find((x) => x.customerId === o.customer_id);
    if (g) g.orders.push(o);
    else groups.push({ customer: o.customer_name, customerId: o.customer_id, phone: o.contact_phone, orders: [o] });
  }

  const title =
    view.kind === 'new' ? 'Recibir equipo' : view.kind === 'order' ? `Orden ${view.order.number}` : view.kind === 'deliver' ? `Entregar ${view.order.number}` : 'Servicio técnico';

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
            <Button icon={<Plus size={16} />} onClick={() => setView({ kind: 'new', customer: null })}>Recibir equipo</Button>
          </div>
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
                  <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setView({ kind: 'new', customer: { id: g.customerId, name: g.customer, phone: g.phone } })}>Otro equipo</Button>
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
      {view.kind === 'new' && (
        <IntakeForm
          meta={meta.data}
          initialCustomer={view.customer}
          onCancel={() => setView({ kind: 'search' })}
          onSaved={(order) => setView({ kind: 'order', order, justCreated: true })}
        />
      )}
      {view.kind === 'order' && (
        <OrderView
          order={view.order}
          meta={meta.data}
          justCreated={Boolean(view.justCreated)}
          onDeliver={() => setView({ kind: 'deliver', order: view.order })}
          onNewForCustomer={() => setView({ kind: 'new', customer: { id: view.order.customer_id, name: view.order.customer_name, phone: view.order.contact_phone } })}
        />
      )}
      {view.kind === 'deliver' && (
        <DeliverForm order={view.order} onCancel={() => setView({ kind: 'order', order: view.order })} onDone={(order) => setView({ kind: 'order', order })} />
      )}
    </Dialog>
  );
}
