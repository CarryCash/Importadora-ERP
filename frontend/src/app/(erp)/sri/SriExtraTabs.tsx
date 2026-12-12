'use client';

import { useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge, Button, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import styles from '../_bodega/bodega.module.css';

/*
 * Comprobantes adicionales del SRI (D76): retenciones (emitidas y recibidas), liquidaciones de compra,
 * notas de débito, guías de remisión y contingencia.
 */

const errMsg = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const today = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);

type Tone = 'neutral' | 'info' | 'warning' | 'success' | 'danger';
interface SriRef {
  id: string;
  document_number: string;
  access_key: string;
  status: string;
  sri_messages?: Array<{ message: string }>;
}

const SRI_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft_xml: { label: 'XML listo (sin firma)', tone: 'neutral' },
  signed: { label: 'Firmado', tone: 'info' },
  sent: { label: 'Enviado, esperando SRI', tone: 'warning' },
  authorized: { label: 'Autorizado', tone: 'success' },
  returned: { label: 'Devuelto', tone: 'danger' },
  rejected: { label: 'No autorizado', tone: 'danger' },
  error: { label: 'Sin respuesta (contingencia)', tone: 'danger' },
};

export const IVA_OPTIONS = [
  { code: '4', label: 'IVA 15 %' },
  { code: '5', label: 'IVA 5 %' },
  { code: '0', label: 'IVA 0 %' },
  { code: '6', label: 'No objeto de IVA' },
  { code: '7', label: 'Exento de IVA' },
];

function SriCell({ sri, canManage, onDone }: { sri: SriRef | null; canManage: boolean; onDone: () => void }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  if (!sri) return <Badge tone="neutral">Sin comprobante</Badge>;
  const st = SRI_STATUS[sri.status] ?? { label: sri.status, tone: 'neutral' as Tone };
  async function retry() {
    setBusy(true);
    try {
      await api.post(`/api/sri/documents/${sri!.id}/retry`);
      toast('Comprobante procesado.', 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo procesar.'), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <span className={styles.mono}>{sri.document_number}</span>{' '}
      <Badge tone={st.tone}>{st.label}</Badge>
      {canManage && sri.status !== 'authorized' && (
        <Button size="sm" variant="ghost" loading={busy} onClick={() => void retry()} title="Firmar / reenviar al SRI">
          <RefreshCw size={14} aria-hidden="true" /> Enviar
        </Button>
      )}
      {sri.status !== 'authorized' && sri.sri_messages?.[0]?.message && <div className={styles.muted}>{sri.sri_messages[0].message}</div>}
    </div>
  );
}

function useVoid(onDone: () => void) {
  const { prompt, toast } = useFeedback();
  return async (url: string, what: string) => {
    const reason = await prompt({ title: `Anular ${what}`, label: 'Motivo', minLength: 5, danger: true, confirmLabel: 'Anular' });
    if (!reason) return;
    try {
      const r = await api.post<{ note?: string | null }>(url, { reason });
      toast(r?.note || `${what[0].toUpperCase()}${what.slice(1)} anulada.`, r?.note ? 'info' : 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo anular.'), 'error');
    }
  };
}

function reportEmit(toast: (m: string, t?: 'success' | 'error' | 'info') => void, r: any, what: string) {
  if (r?.sri_error) toast(`${what} guardada. El SRI no se pudo procesar: ${r.sri_error}`, 'info');
  else toast(`${what} registrada${r?.sri_document?.document_number ? ` · ${r.sri_document.document_number}` : ''}.`, 'success');
  for (const w of r?.warnings ?? []) toast(w, 'info');
}

// ═══ Retenciones ═══════════════════════════════════════════════════════════

interface WhCode {
  id: string;
  tax_kind: 'renta' | 'iva' | 'isd';
  code: string;
  name: string;
  rate: number;
}
interface PayableOpt {
  id: string;
  supplier_name: string;
  supplier_identification: string | null;
  document_number: string | null;
  document_date: string;
  subtotal: number;
  tax: number;
  total: number;
  balance: number;
  withheld: boolean;
}

export function WithholdingsTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const list = useApiQuery<any[]>('/api/sri/withholdings', { staleTime: 0 });
  const opts = useApiQuery<{ payables: PayableOpt[]; codes: WhCode[] }>(canManage ? '/api/sri/withholdings/options' : null, { staleTime: 0 });
  const received = useApiQuery<any[]>('/api/sri/customer-withholdings', { staleTime: 0 });
  const recOpts = useApiQuery<any[]>(canManage ? '/api/sri/customer-withholdings/options' : null, { staleTime: 0 });
  const refresh = () => {
    void list.refresh();
    void opts.refresh();
    void received.refresh();
    void recOpts.refresh();
  };
  const doVoid = useVoid(refresh);

  const [payableId, setPayableId] = useState('');
  const [manual, setManual] = useState({ supplier_name: '', supplier_identification: '', support_doc_number: '', support_issue_date: today(), support_subtotal: '', support_tax: '' });
  const [issueDate, setIssueDate] = useState(today());
  const [authorization, setAuthorization] = useState('');
  const [lines, setLines] = useState<Array<{ code_id: string; base: string }>>([{ code_id: '', base: '' }]);
  const [saving, setSaving] = useState(false);
  const payable = opts.data?.payables.find((p) => p.id === payableId);
  const codes = opts.data?.codes ?? [];

  function pickPayable(id: string) {
    setPayableId(id);
    const p = opts.data?.payables.find((x) => x.id === id);
    if (p) setManual((m) => ({ ...m, support_doc_number: p.document_number ?? '' }));
  }
  function setLine(i: number, patch: Partial<{ code_id: string; base: string }>) {
    setLines((ls) =>
      ls.map((l, j) => {
        if (j !== i) return l;
        const next = { ...l, ...patch };
        if (patch.code_id && !l.base) {
          const c = codes.find((x) => x.id === patch.code_id);
          const sub = payable ? payable.subtotal : Number(manual.support_subtotal || 0);
          const tax = payable ? payable.tax : Number(manual.support_tax || 0);
          next.base = String(c?.tax_kind === 'iva' ? tax : sub);
        }
        return next;
      }),
    );
  }
  const preview = lines.reduce((s, l) => {
    const c = codes.find((x) => x.id === l.code_id);
    return s + (c ? Math.round(Number(l.base || 0) * c.rate) / 100 : 0);
  }, 0);

  async function submit() {
    setSaving(true);
    try {
      const body: any = {
        issue_date: issueDate,
        support_authorization: authorization || undefined,
        support_doc_number: manual.support_doc_number,
        lines: lines.filter((l) => l.code_id).map((l) => ({ code_id: l.code_id, base: Number(l.base || 0) })),
      };
      if (payableId) body.payable_id = payableId;
      else Object.assign(body, { ...manual, support_subtotal: Number(manual.support_subtotal || 0), support_tax: Number(manual.support_tax || 0) });
      const r = await api.post('/api/sri/withholdings', body);
      reportEmit(toast, r, 'Retención');
      setPayableId('');
      setLines([{ code_id: '', base: '' }]);
      setAuthorization('');
      refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo emitir la retención.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {canManage && (
        <section className={styles.card}>
          <h3>Emitir comprobante de retención (07)</h3>
          <p className={styles.muted}>
            Se emite al proveedor dentro de los 5 días de recibida su factura. El valor retenido baja la deuda en Por pagar y queda como impuesto por pagar al SRI. Los códigos y porcentajes se mantienen en Impuestos → Retenciones.
          </p>
          <div className={styles.filters}>
            <Field label="Factura del proveedor (cuenta por pagar)">
              <Select value={payableId} onChange={(e) => pickPayable(e.target.value)}>
                <option value="">— Sin deuda registrada (escribir a mano) —</option>
                {(opts.data?.payables ?? []).map((p) => (
                  <option key={p.id} value={p.id} disabled={p.withheld}>
                    {p.supplier_name} · {p.document_number || 's/n'} · base {formatMoney(p.subtotal)} · IVA {formatMoney(p.tax)}
                    {p.withheld ? ' · ya retenida' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Fecha de emisión">
              <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </Field>
          </div>
          <div className={styles.filters}>
            {!payableId && (
              <>
                <Field label="Proveedor">
                  <Input value={manual.supplier_name} onChange={(e) => setManual((m) => ({ ...m, supplier_name: e.target.value }))} />
                </Field>
                <Field label="RUC / cédula">
                  <Input value={manual.supplier_identification} onChange={(e) => setManual((m) => ({ ...m, supplier_identification: e.target.value.trim() }))} />
                </Field>
                <Field label="Fecha de la factura">
                  <Input type="date" value={manual.support_issue_date} onChange={(e) => setManual((m) => ({ ...m, support_issue_date: e.target.value }))} />
                </Field>
                <Field label="Base imponible">
                  <Input inputMode="decimal" value={manual.support_subtotal} onChange={(e) => setManual((m) => ({ ...m, support_subtotal: e.target.value }))} />
                </Field>
                <Field label="IVA de la factura">
                  <Input inputMode="decimal" value={manual.support_tax} onChange={(e) => setManual((m) => ({ ...m, support_tax: e.target.value }))} />
                </Field>
              </>
            )}
            <Field label="N.º factura del proveedor">
              <Input placeholder="001-001-000000123" value={manual.support_doc_number} onChange={(e) => setManual((m) => ({ ...m, support_doc_number: e.target.value }))} />
            </Field>
            <Field label="Autorización de la factura (49 dígitos)">
              <Input value={authorization} onChange={(e) => setAuthorization(e.target.value.replace(/\D/g, ''))} maxLength={49} />
            </Field>
          </div>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Concepto (código SRI)</th>
                <th className={styles.num}>Base</th>
                <th className={styles.num}>%</th>
                <th className={styles.num}>Retenido</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const c = codes.find((x) => x.id === l.code_id);
                return (
                  <tr key={i}>
                    <td>
                      <Select value={l.code_id} onChange={(e) => setLine(i, { code_id: e.target.value })}>
                        <option value="">Elige…</option>
                        <optgroup label="Renta (impuesto a la renta)">
                          {codes.filter((x) => x.tax_kind === 'renta').map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.code} · {x.name} ({x.rate} %)
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="IVA">
                          {codes.filter((x) => x.tax_kind === 'iva').map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.code} · {x.name}
                            </option>
                          ))}
                        </optgroup>
                      </Select>
                    </td>
                    <td className={styles.num}>
                      <Input inputMode="decimal" value={l.base} onChange={(e) => setLine(i, { base: e.target.value })} />
                    </td>
                    <td className={styles.num}>{c ? `${c.rate} %` : '—'}</td>
                    <td className={styles.num}>{c ? formatMoney(Math.round(Number(l.base || 0) * c.rate) / 100) : '—'}</td>
                    <td>
                      {lines.length > 1 && (
                        <Button size="sm" variant="ghost" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Quitar">
                          <Trash2 size={14} aria-hidden="true" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => setLines((ls) => [...ls, { code_id: '', base: '' }])}>
              <Plus size={14} aria-hidden="true" /> Agregar concepto
            </Button>
            <strong>Total retenido: {formatMoney(preview)}</strong>
            <Button loading={saving} onClick={() => void submit()}>
              Emitir retención
            </Button>
          </div>
        </section>
      )}

      <section className={styles.card}>
        <h3>Retenciones emitidas</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Proveedor</th>
                <th>Factura</th>
                <th>Conceptos</th>
                <th className={styles.num}>Retenido</th>
                <th>SRI</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((w) => (
                <tr key={w.id}>
                  <td>{formatDate(w.issue_date)}</td>
                  <td>
                    {w.supplier_name}
                    <div className={styles.muted}>{w.supplier_identification}</div>
                  </td>
                  <td className={styles.mono}>{w.support_doc_number}</td>
                  <td>{(w.lines ?? []).map((l: any) => `${l.code} (${l.rate} %)`).join(', ')}</td>
                  <td className={styles.num}>{formatMoney(w.total_withheld)}</td>
                  <td>{w.status === 'void' ? <Badge tone="danger">Anulada</Badge> : <SriCell sri={w.sri} canManage={canManage} onDone={refresh} />}</td>
                  <td>
                    {canManage && w.status !== 'void' && (
                      <Button size="sm" variant="ghost" onClick={() => void doVoid(`/api/sri/withholdings/${w.id}/void`, 'retención')}>
                        Anular
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.loading && !(list.data?.length ?? 0) && <p className={styles.emptyRow}>Aún no hay retenciones emitidas.</p>}
        </div>
      </section>

      {canManage && <CustomerWithholdingForm options={recOpts.data ?? []} onDone={refresh} />}

      <section className={styles.card}>
        <h3>Retenciones que nos hicieron los clientes</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Cliente</th>
                <th>N.º retención</th>
                <th>Aplicada a</th>
                <th className={styles.num}>Renta</th>
                <th className={styles.num}>IVA</th>
                <th className={styles.num}>Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(received.data ?? []).map((w) => (
                <tr key={w.id}>
                  <td>{formatDate(w.issue_date)}</td>
                  <td>{w.customer}</td>
                  <td className={styles.mono}>{w.document_number}</td>
                  <td>{w.receivable_document}</td>
                  <td className={styles.num}>{formatMoney(w.renta_amount)}</td>
                  <td className={styles.num}>{formatMoney(w.iva_amount)}</td>
                  <td className={styles.num}>{formatMoney(w.total)}</td>
                  <td>
                    {w.status === 'void' ? (
                      <Badge tone="danger">Anulada</Badge>
                    ) : (
                      canManage && (
                        <Button size="sm" variant="ghost" onClick={() => void doVoid(`/api/sri/customer-withholdings/${w.id}/void`, 'retención recibida')}>
                          Anular
                        </Button>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!received.loading && !(received.data?.length ?? 0) && <p className={styles.emptyRow}>Sin retenciones recibidas.</p>}
        </div>
      </section>
    </>
  );
}

function CustomerWithholdingForm({ options, onDone }: { options: any[]; onDone: () => void }) {
  const { toast } = useFeedback();
  const [f, setF] = useState({ receivable_id: '', document_number: '', authorization_number: '', issue_date: today(), renta_code: '', renta_base: '', renta_rate: '', iva_code: '', iva_base: '', iva_rate: '' });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((c) => ({ ...c, [k]: v }));
  const rec = options.find((o) => o.id === f.receivable_id);
  const renta = Math.round(Number(f.renta_base || 0) * Number(f.renta_rate || 0)) / 100;
  const iva = Math.round(Number(f.iva_base || 0) * Number(f.iva_rate || 0)) / 100;

  async function save() {
    setSaving(true);
    try {
      const lines = [];
      if (renta > 0) lines.push({ tax_kind: 'renta', code: f.renta_code, base: Number(f.renta_base), rate: Number(f.renta_rate) });
      if (iva > 0) lines.push({ tax_kind: 'iva', code: f.iva_code, base: Number(f.iva_base), rate: Number(f.iva_rate) });
      await api.post('/api/sri/customer-withholdings', { receivable_id: f.receivable_id, document_number: f.document_number, authorization_number: f.authorization_number, issue_date: f.issue_date, lines });
      toast('Retención registrada: bajó la deuda del cliente.', 'success');
      setF((c) => ({ ...c, receivable_id: '', document_number: '', authorization_number: '', renta_base: '', iva_base: '' }));
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo registrar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.card}>
      <h3>Registrar retención recibida de un cliente</h3>
      <p className={styles.muted}>La retención que te entrega el cliente baja su deuda en Por cobrar y queda como crédito tributario (renta e IVA).</p>
      <div className={styles.filters}>
        <Field label="Factura del cliente (por cobrar)">
          <Select
            value={f.receivable_id}
            onChange={(e) => {
              const r = options.find((o) => o.id === e.target.value);
              setF((c) => ({ ...c, receivable_id: e.target.value, renta_base: r ? String(r.sale_subtotal || '') : '', iva_base: r ? String(r.sale_tax || '') : '' }));
            }}
          >
            <option value="">Elige…</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.customer} · {o.document_number} · saldo {formatMoney(o.balance)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="N.º de la retención">
          <Input placeholder="001-001-000000123" value={f.document_number} onChange={(e) => set('document_number', e.target.value)} />
        </Field>
        <Field label="Autorización">
          <Input value={f.authorization_number} onChange={(e) => set('authorization_number', e.target.value.replace(/\D/g, ''))} maxLength={49} />
        </Field>
        <Field label="Fecha">
          <Input type="date" value={f.issue_date} onChange={(e) => set('issue_date', e.target.value)} />
        </Field>
      </div>
      <div className={styles.filters}>
        <Field label="Código renta">
          <Input value={f.renta_code} onChange={(e) => set('renta_code', e.target.value)} placeholder="312" />
        </Field>
        <Field label="Base renta">
          <Input inputMode="decimal" value={f.renta_base} onChange={(e) => set('renta_base', e.target.value)} />
        </Field>
        <Field label="% renta">
          <Input inputMode="decimal" value={f.renta_rate} onChange={(e) => set('renta_rate', e.target.value)} />
        </Field>
        <Field label="Código IVA">
          <Input value={f.iva_code} onChange={(e) => set('iva_code', e.target.value)} placeholder="1" />
        </Field>
        <Field label="Base IVA">
          <Input inputMode="decimal" value={f.iva_base} onChange={(e) => set('iva_base', e.target.value)} />
        </Field>
        <Field label="% IVA">
          <Input inputMode="decimal" value={f.iva_rate} onChange={(e) => set('iva_rate', e.target.value)} />
        </Field>
      </div>
      <div className={styles.actions}>
        <strong>
          Retenido: {formatMoney(renta + iva)}
          {rec ? ` · saldo de la factura ${formatMoney(rec.balance)}` : ''}
        </strong>
        <Button loading={saving} disabled={!f.receivable_id} onClick={() => void save()}>
          Registrar retención
        </Button>
      </div>
    </section>
  );
}

// ═══ Liquidación de compra ═════════════════════════════════════════════════

type Line = { description: string; quantity: string; unit_price: string; iva_code: string };
const emptyLine = (): Line => ({ description: '', quantity: '1', unit_price: '', iva_code: '0' });

function LinesEditor({ lines, setLines }: { lines: Line[]; setLines: (fn: (l: Line[]) => Line[]) => void }) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>Descripción</th>
          <th className={styles.num}>Cantidad</th>
          <th className={styles.num}>Precio unitario</th>
          <th>IVA</th>
          <th className={styles.num}>Subtotal</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => {
          const set = (patch: Partial<Line>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          return (
            <tr key={i}>
              <td>
                <Input value={l.description} onChange={(e) => set({ description: e.target.value })} />
              </td>
              <td className={styles.num}>
                <Input inputMode="decimal" value={l.quantity} onChange={(e) => set({ quantity: e.target.value })} />
              </td>
              <td className={styles.num}>
                <Input inputMode="decimal" value={l.unit_price} onChange={(e) => set({ unit_price: e.target.value })} />
              </td>
              <td>
                <Select value={l.iva_code} onChange={(e) => set({ iva_code: e.target.value })}>
                  {IVA_OPTIONS.map((o) => (
                    <option key={o.code} value={o.code}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </td>
              <td className={styles.num}>{formatMoney(Number(l.quantity || 0) * Number(l.unit_price || 0))}</td>
              <td>
                {lines.length > 1 && (
                  <Button size="sm" variant="ghost" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Quitar">
                    <Trash2 size={14} aria-hidden="true" />
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function SettlementsTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const list = useApiQuery<any[]>('/api/sri/settlements', { staleTime: 0 });
  const doVoid = useVoid(() => void list.refresh());
  const [f, setF] = useState({ supplier_name: '', supplier_identification: '', supplier_address: '', supplier_email: '', issue_date: today(), kind: 'expense', credit_days: '0' });
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((c) => ({ ...c, [k]: v }));

  async function save() {
    setSaving(true);
    try {
      const r = await api.post('/api/sri/settlements', {
        ...f,
        credit_days: Number(f.credit_days || 0),
        lines: lines.filter((l) => l.description.trim()).map((l) => ({ ...l, quantity: Number(l.quantity), unit_price: Number(l.unit_price) })),
      });
      reportEmit(toast, r, 'Liquidación de compra');
      setLines([emptyLine()]);
      setF((c) => ({ ...c, supplier_name: '', supplier_identification: '', supplier_address: '', supplier_email: '' }));
      void list.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo emitir la liquidación.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {canManage && (
        <section className={styles.card}>
          <h3>Emitir liquidación de compra (03)</h3>
          <p className={styles.muted}>
            Para comprar a personas que no pueden darte factura (sin RUC). Crea la cuenta por pagar y su asiento (gasto o mercadería). Recuerda que puede llevar retención.
          </p>
          <div className={styles.filters}>
            <Field label="Nombre del proveedor">
              <Input value={f.supplier_name} onChange={(e) => set('supplier_name', e.target.value)} />
            </Field>
            <Field label="Cédula o pasaporte">
              <Input value={f.supplier_identification} onChange={(e) => set('supplier_identification', e.target.value.trim())} />
            </Field>
            <Field label="Dirección">
              <Input value={f.supplier_address} onChange={(e) => set('supplier_address', e.target.value)} />
            </Field>
            <Field label="Correo">
              <Input type="email" value={f.supplier_email} onChange={(e) => set('supplier_email', e.target.value)} />
            </Field>
            <Field label="Fecha">
              <Input type="date" value={f.issue_date} onChange={(e) => set('issue_date', e.target.value)} />
            </Field>
            <Field label="Se registra como">
              <Select value={f.kind} onChange={(e) => set('kind', e.target.value)}>
                <option value="expense">Gasto</option>
                <option value="inventory">Mercadería (inventario)</option>
              </Select>
            </Field>
            <Field label="Días de crédito">
              <Input inputMode="numeric" value={f.credit_days} onChange={(e) => set('credit_days', e.target.value.replace(/\D/g, ''))} />
            </Field>
          </div>
          <LinesEditor lines={lines} setLines={setLines} />
          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => setLines((ls) => [...ls, emptyLine()])}>
              <Plus size={14} aria-hidden="true" /> Agregar línea
            </Button>
            <Button loading={saving} onClick={() => void save()}>
              Emitir liquidación
            </Button>
          </div>
        </section>
      )}
      <section className={styles.card}>
        <h3>Liquidaciones de compra</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Proveedor</th>
                <th>Tipo</th>
                <th className={styles.num}>Total</th>
                <th className={styles.num}>Saldo</th>
                <th>SRI</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((s) => (
                <tr key={s.id}>
                  <td>{formatDate(s.issue_date)}</td>
                  <td>
                    {s.supplier_name}
                    <div className={styles.muted}>{s.supplier_identification}</div>
                  </td>
                  <td>{s.kind === 'inventory' ? 'Mercadería' : 'Gasto'}</td>
                  <td className={styles.num}>{formatMoney(s.total)}</td>
                  <td className={styles.num}>{s.balance !== null ? formatMoney(s.balance) : '—'}</td>
                  <td>{s.status === 'void' ? <Badge tone="danger">Anulada</Badge> : <SriCell sri={s.sri} canManage={canManage} onDone={() => void list.refresh()} />}</td>
                  <td>
                    {canManage && s.status !== 'void' && (
                      <Button size="sm" variant="ghost" onClick={() => void doVoid(`/api/sri/settlements/${s.id}/void`, 'liquidación')}>
                        Anular
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.loading && !(list.data?.length ?? 0) && <p className={styles.emptyRow}>Sin liquidaciones de compra.</p>}
        </div>
      </section>
    </>
  );
}

// ═══ Nota de débito ════════════════════════════════════════════════════════

export function DebitNotesTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const list = useApiQuery<any[]>('/api/sri/debit-notes', { staleTime: 0 });
  const opts = useApiQuery<any[]>(canManage ? '/api/sri/debit-notes/options' : null, { staleTime: 0 });
  const doVoid = useVoid(() => void list.refresh());
  const [saleId, setSaleId] = useState('');
  const [ivaCode, setIvaCode] = useState('4');
  const [dueDays, setDueDays] = useState('0');
  const [issueDate, setIssueDate] = useState(today());
  const [reasons, setReasons] = useState<Array<{ reason: string; amount: string }>>([{ reason: '', amount: '' }]);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const r = await api.post('/api/sri/debit-notes', {
        sale_id: saleId,
        iva_code: ivaCode,
        due_days: Number(dueDays || 0),
        issue_date: issueDate,
        reasons: reasons.filter((x) => x.reason.trim()).map((x) => ({ reason: x.reason, amount: Number(x.amount) })),
      });
      reportEmit(toast, r, 'Nota de débito');
      setSaleId('');
      setReasons([{ reason: '', amount: '' }]);
      void list.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo emitir la nota de débito.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {canManage && (
        <section className={styles.card}>
          <h3>Emitir nota de débito (05)</h3>
          <p className={styles.muted}>Cargo adicional sobre una factura autorizada: interés por mora, flete, recargo. Queda como deuda del cliente en Por cobrar.</p>
          <div className={styles.filters}>
            <Field label="Factura autorizada">
              <Select value={saleId} onChange={(e) => setSaleId(e.target.value)}>
                <option value="">Elige…</option>
                {(opts.data ?? []).map((o) => (
                  <option key={o.sale_id} value={o.sale_id}>
                    {o.document_number} · {o.customer} · {formatMoney(o.total)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="IVA">
              <Select value={ivaCode} onChange={(e) => setIvaCode(e.target.value)}>
                {IVA_OPTIONS.map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Fecha">
              <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </Field>
            <Field label="Días para pagar">
              <Input inputMode="numeric" value={dueDays} onChange={(e) => setDueDays(e.target.value.replace(/\D/g, ''))} />
            </Field>
          </div>
          {reasons.map((r, i) => (
            <div className={styles.filters} key={i}>
              <Field label={`Motivo ${i + 1}`}>
                <Input value={r.reason} onChange={(e) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)))} placeholder="Interés por mora" />
              </Field>
              <Field label="Valor (sin IVA)">
                <Input inputMode="decimal" value={r.amount} onChange={(e) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              </Field>
            </div>
          ))}
          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => setReasons((rs) => [...rs, { reason: '', amount: '' }])}>
              <Plus size={14} aria-hidden="true" /> Agregar motivo
            </Button>
            <Button loading={saving} disabled={!saleId} onClick={() => void save()}>
              Emitir nota de débito
            </Button>
          </div>
        </section>
      )}
      <section className={styles.card}>
        <h3>Notas de débito</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Cliente</th>
                <th>Venta</th>
                <th>Motivos</th>
                <th className={styles.num}>Total</th>
                <th>SRI</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((d) => (
                <tr key={d.id}>
                  <td>{formatDate(d.issue_date)}</td>
                  <td>{d.customer}</td>
                  <td>{d.sale_number}</td>
                  <td>{(d.reasons ?? []).map((r: any) => r.reason).join(', ')}</td>
                  <td className={styles.num}>{formatMoney(d.total)}</td>
                  <td>{d.status === 'void' ? <Badge tone="danger">Anulada</Badge> : <SriCell sri={d.sri} canManage={canManage} onDone={() => void list.refresh()} />}</td>
                  <td>
                    {canManage && d.status !== 'void' && (
                      <Button size="sm" variant="ghost" onClick={() => void doVoid(`/api/sri/debit-notes/${d.id}/void`, 'nota de débito')}>
                        Anular
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.loading && !(list.data?.length ?? 0) && <p className={styles.emptyRow}>Sin notas de débito.</p>}
        </div>
      </section>
    </>
  );
}

// ═══ Guía de remisión ══════════════════════════════════════════════════════

const emptyGuide = () => ({
  source_type: 'manual',
  source_id: '',
  departure_address: '',
  carrier_name: '',
  carrier_identification: '',
  plate: '',
  start_date: today(),
  end_date: today(),
  recipient_identification: '',
  recipient_name: '',
  recipient_address: '',
  reason: 'Venta',
  route: '',
  support_doc_number: '',
  support_authorization: '',
  support_issue_date: '',
});

export function GuidesTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const list = useApiQuery<any[]>('/api/sri/guides', { staleTime: 0 });
  const invoices = useApiQuery<any[]>(canManage ? '/api/sri/debit-notes/options' : null, { staleTime: 0 });
  const doVoid = useVoid(() => void list.refresh());
  const [g, setG] = useState(emptyGuide());
  const [items, setItems] = useState<Array<{ code: string; description: string; quantity: string }>>([{ code: '', description: '', quantity: '1' }]);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof ReturnType<typeof emptyGuide>, v: string) => setG((c) => ({ ...c, [k]: v }));

  async function loadSale(saleId: string) {
    if (!saleId) return;
    try {
      const d = await api.get<any>(`/api/sri/guides/from-sale/${saleId}`);
      setG((c) => ({
        ...c,
        source_type: 'sale',
        source_id: d.source_id,
        departure_address: d.departure_address || c.departure_address,
        recipient_identification: d.recipient_identification || '',
        recipient_name: d.recipient_name || '',
        recipient_address: d.recipient_address || '',
        reason: 'Venta',
        support_doc_number: d.support_doc_number || '',
        support_authorization: d.support_authorization || '',
        support_issue_date: d.support_issue_date || '',
      }));
      setItems((d.items ?? []).map((i: any) => ({ code: i.code || '', description: i.description, quantity: String(i.quantity) })));
    } catch (e) {
      toast(errMsg(e, 'No se pudo cargar la venta.'), 'error');
    }
  }

  async function save() {
    setSaving(true);
    try {
      const r = await api.post('/api/sri/guides', {
        ...g,
        source_id: g.source_id || undefined,
        support_doc_type: g.support_doc_number ? '01' : undefined,
        items: items.filter((i) => i.description.trim()).map((i) => ({ ...i, quantity: Number(i.quantity) })),
      });
      reportEmit(toast, r, 'Guía de remisión');
      setG(emptyGuide());
      setItems([{ code: '', description: '', quantity: '1' }]);
      void list.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo emitir la guía.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {canManage && (
        <section className={styles.card}>
          <h3>Emitir guía de remisión (06)</h3>
          <p className={styles.muted}>Acompaña el traslado de mercadería. Puedes cargar los datos desde una factura autorizada o llenarla a mano (traslado entre bodegas, consignación…).</p>
          <div className={styles.filters}>
            <Field label="Cargar desde factura autorizada">
              <Select value="" onChange={(e) => void loadSale(e.target.value)}>
                <option value="">— Opcional —</option>
                {(invoices.data ?? []).map((o) => (
                  <option key={o.sale_id} value={o.sale_id}>
                    {o.document_number} · {o.customer}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Dirección de partida">
              <Input value={g.departure_address} onChange={(e) => set('departure_address', e.target.value)} placeholder="Si se deja vacía, la de la sucursal" />
            </Field>
            <Field label="Motivo del traslado">
              <Input value={g.reason} onChange={(e) => set('reason', e.target.value)} />
            </Field>
            <Field label="Ruta">
              <Input value={g.route} onChange={(e) => set('route', e.target.value)} placeholder="Quito - Guayaquil" />
            </Field>
          </div>
          <div className={styles.filters}>
            <Field label="Transportista">
              <Input value={g.carrier_name} onChange={(e) => set('carrier_name', e.target.value)} />
            </Field>
            <Field label="RUC / cédula del transportista">
              <Input value={g.carrier_identification} onChange={(e) => set('carrier_identification', e.target.value.trim())} />
            </Field>
            <Field label="Placa">
              <Input value={g.plate} onChange={(e) => set('plate', e.target.value.toUpperCase())} />
            </Field>
            <Field label="Inicio del traslado">
              <Input type="date" value={g.start_date} onChange={(e) => set('start_date', e.target.value)} />
            </Field>
            <Field label="Fin del traslado">
              <Input type="date" value={g.end_date} onChange={(e) => set('end_date', e.target.value)} />
            </Field>
          </div>
          <div className={styles.filters}>
            <Field label="Destinatario">
              <Input value={g.recipient_name} onChange={(e) => set('recipient_name', e.target.value)} />
            </Field>
            <Field label="Identificación del destinatario">
              <Input value={g.recipient_identification} onChange={(e) => set('recipient_identification', e.target.value.trim())} />
            </Field>
            <Field label="Dirección de llegada">
              <Input value={g.recipient_address} onChange={(e) => set('recipient_address', e.target.value)} />
            </Field>
            <Field label="Factura sustento (opcional)">
              <Input value={g.support_doc_number} onChange={(e) => set('support_doc_number', e.target.value)} placeholder="001-001-000000123" />
            </Field>
          </div>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Código</th>
                <th>Descripción</th>
                <th className={styles.num}>Cantidad</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((it, i) => {
                const setIt = (patch: Partial<typeof it>) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <tr key={i}>
                    <td>
                      <Input value={it.code} onChange={(e) => setIt({ code: e.target.value })} />
                    </td>
                    <td>
                      <Input value={it.description} onChange={(e) => setIt({ description: e.target.value })} />
                    </td>
                    <td className={styles.num}>
                      <Input inputMode="decimal" value={it.quantity} onChange={(e) => setIt({ quantity: e.target.value })} />
                    </td>
                    <td>
                      {items.length > 1 && (
                        <Button size="sm" variant="ghost" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} aria-label="Quitar">
                          <Trash2 size={14} aria-hidden="true" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => setItems((xs) => [...xs, { code: '', description: '', quantity: '1' }])}>
              <Plus size={14} aria-hidden="true" /> Agregar producto
            </Button>
            <Button loading={saving} onClick={() => void save()}>
              Emitir guía
            </Button>
          </div>
        </section>
      )}
      <section className={styles.card}>
        <h3>Guías de remisión</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Destinatario</th>
                <th>Transportista</th>
                <th>Traslado</th>
                <th>SRI</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((x) => (
                <tr key={x.id}>
                  <td>{formatDate(x.issue_date)}</td>
                  <td>
                    {x.recipient_name}
                    <div className={styles.muted}>{x.recipient_address}</div>
                  </td>
                  <td>
                    {x.carrier_name} · <span className={styles.mono}>{x.plate}</span>
                  </td>
                  <td>
                    {formatDate(x.start_date)} → {formatDate(x.end_date)}
                    <div className={styles.muted}>{x.reason}</div>
                  </td>
                  <td>{x.status === 'void' ? <Badge tone="danger">Anulada</Badge> : <SriCell sri={x.sri} canManage={canManage} onDone={() => void list.refresh()} />}</td>
                  <td>
                    {canManage && x.status !== 'void' && (
                      <Button size="sm" variant="ghost" onClick={() => void doVoid(`/api/sri/guides/${x.id}/void`, 'guía')}>
                        Anular
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.loading && !(list.data?.length ?? 0) && <p className={styles.emptyRow}>Sin guías de remisión.</p>}
        </div>
      </section>
    </>
  );
}

// ═══ Contingencia ══════════════════════════════════════════════════════════

const DOC_NAMES: Record<string, string> = {
  '01': 'Factura',
  '03': 'Liquidación de compra',
  '04': 'Nota de crédito',
  '05': 'Nota de débito',
  '06': 'Guía de remisión',
  '07': 'Retención',
};

export function ContingencyTab({ canManage }: { canManage: boolean }) {
  const q = useApiQuery<{
    auto_retry: boolean;
    send_deadline_hours: number;
    overdue: number;
    at_risk: number;
    pending: Array<{ id: string; doc_type: string; document_number: string; customer_name: string | null; total_amount: number; status: string; issue_date: string; retry_count: number; next_retry_at: string | null; hours_left: number | null; sri_messages: Array<{ message: string }> }>;
  }>('/api/sri/contingency', { staleTime: 0 });
  const d = q.data;
  return (
    <>
      <section className={styles.card}>
        <h3>Contingencia: comprobantes sin autorizar</h3>
        <p className={styles.muted}>
          Si el SRI no responde, el comprobante queda firmado y el sistema lo reintenta solo (5 min, 15 min, 1 h y luego cada 3 h)
          {d ? (d.auto_retry ? '. Reintento automático: encendido' : '. Reintento automático: apagado (enciéndelo en Firma .p12 y ambiente)') : ''}. Plazo de envío configurado:{' '}
          {d?.send_deadline_hours ?? '—'} h (verifícalo con tu contador según la normativa vigente).
        </p>
        <div className={styles.kpis}>
          <div className={styles.kpi}>
            <span>Pendientes</span>
            <strong>{d?.pending.length ?? 0}</strong>
          </div>
          <div className={styles.kpi}>
            <span>Vencen en menos de 24 h</span>
            <strong>{d?.at_risk ?? 0}</strong>
          </div>
          <div className={styles.kpi}>
            <span>Fuera de plazo</span>
            <strong>{d?.overdue ?? 0}</strong>
          </div>
        </div>
      </section>
      <section className={styles.card}>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Comprobante</th>
                <th>Cliente / proveedor</th>
                <th>Emisión</th>
                <th>Estado</th>
                <th className={styles.num}>Reintentos</th>
                <th>Próximo intento</th>
                <th className={styles.num}>Horas para el plazo</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(d?.pending ?? []).map((p) => (
                <tr key={p.id}>
                  <td>
                    {DOC_NAMES[p.doc_type] ?? p.doc_type} <span className={styles.mono}>{p.document_number}</span>
                  </td>
                  <td>{p.customer_name}</td>
                  <td>{formatDate(p.issue_date)}</td>
                  <td>
                    <Badge tone={SRI_STATUS[p.status]?.tone ?? 'neutral'}>{SRI_STATUS[p.status]?.label ?? p.status}</Badge>
                    {p.sri_messages?.[0]?.message && <div className={styles.muted}>{p.sri_messages[0].message}</div>}
                  </td>
                  <td className={styles.num}>{p.retry_count}</td>
                  <td>{p.next_retry_at ? formatDateTime(p.next_retry_at) : '—'}</td>
                  <td className={styles.num}>
                    {p.hours_left === null ? '—' : <span className={p.hours_left < 0 ? styles.bad : p.hours_left < 24 ? styles.warnText : undefined}>{p.hours_left}</span>}
                  </td>
                  <td>
                    <SriCell sri={{ id: p.id, document_number: '', access_key: '', status: p.status }} canManage={canManage} onDone={() => void q.refresh()} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!q.loading && !(d?.pending.length ?? 0) && <p className={styles.emptyRow}>Todo autorizado: no hay comprobantes en contingencia.</p>}
        </div>
      </section>
    </>
  );
}
