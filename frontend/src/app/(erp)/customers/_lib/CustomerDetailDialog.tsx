'use client';

import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, Tabs, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { cantonsOf, idShort, money, PROVINCES, regimeLabel, type CustomerDetail } from './customers';
import { PrivacyTab } from './PrivacyTab';
import styles from './customers.module.css';

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

const PAYMENT_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  paid: { label: 'Pagada', tone: 'success' },
  partial: { label: 'Abono parcial', tone: 'warning' },
  pending: { label: 'Pendiente', tone: 'danger' },
};

/** Ficha del cliente: datos tributarios, estado de cuenta, crédito, contactos y direcciones de entrega. */
export function CustomerDetailDialog({ customerId, canWrite, canApproveCredit, canPrivacy = false, onClose, onEdit }: { customerId: string; canWrite: boolean; canApproveCredit: boolean; canPrivacy?: boolean; onClose: () => void; onEdit: () => void }) {
  const detail = useApiQuery<CustomerDetail>(`/api/customers/${customerId}`, { staleTime: 0 });
  const [tab, setTab] = useState('summary');
  const c = detail.data;

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={c ? c.business_name || c.name : 'Cliente'}
      description={c ? `${c.code} · ${idShort(c.identification_type)} ${c.identification_number ?? ''}` : undefined}
      footer={
        <>
          {canWrite && c && !c.anonymized_at && (
            <Button variant="secondary" icon={<Pencil size={16} />} onClick={onEdit}>
              Editar
            </Button>
          )}
          <Button onClick={onClose}>Cerrar</Button>
        </>
      }
    >
      {detail.loading && <Skeleton height={260} />}
      {detail.error && <p className={styles.error}>{detail.error.message}</p>}
      {c && (
        <Tabs
          value={tab}
          onChange={setTab}
          label="Secciones del cliente"
          items={[
            { id: 'summary', label: 'Resumen' },
            { id: 'statement', label: `Estado de cuenta${money(c.balance) > 0 ? ` (${formatMoney(c.balance)})` : ''}` },
            { id: 'credit', label: 'Crédito' },
            { id: 'contacts', label: `Contactos (${c.contacts.length})` },
            { id: 'addresses', label: `Direcciones (${c.addresses.length})` },
            { id: 'privacy', label: 'Protección de datos' },
          ]}
        >
          <div className={styles.tabBody}>
            {tab === 'summary' && <Summary c={c} />}
            {tab === 'statement' && <Statement c={c} />}
            {tab === 'credit' && <Credit c={c} canWrite={canWrite} canApprove={canApproveCredit} onChanged={() => void detail.refresh()} />}
            {tab === 'contacts' && <Contacts c={c} canWrite={canWrite} onChanged={() => void detail.refresh()} />}
            {tab === 'addresses' && <Addresses c={c} canWrite={canWrite} onChanged={() => void detail.refresh()} />}
            {tab === 'privacy' && <PrivacyTab customerId={c.id} canWrite={canWrite} canManage={canPrivacy} onChanged={() => void detail.refresh()} />}
          </div>
        </Tabs>
      )}
    </Dialog>
  );
}

function Summary({ c }: { c: CustomerDetail }) {
  const rows: Array<[string, React.ReactNode]> = [
    ['Identificación', `${idShort(c.identification_type)} ${c.identification_number ?? '—'} · ${c.party_type === 'legal' ? 'Persona jurídica' : 'Persona natural'}`],
    ['Nombre comercial', c.trade_name || '—'],
    ...(c.party_type === 'legal' ? ([['Representante legal', c.legal_representative || '—']] as Array<[string, React.ReactNode]>) : []),
    ['Régimen', regimeLabel(c.sri_regime) ?? '—'],
    [
      'Condición tributaria',
      <span key="tax" className={styles.badges}>
        {c.accounting_required && <Badge tone="info">Obligado a llevar contabilidad</Badge>}
        {c.withholding_agent && <Badge tone="warning">Agente de retención</Badge>}
        {c.special_taxpayer && <Badge tone="warning">Contribuyente especial {c.special_taxpayer_resolution ? `· Res. ${c.special_taxpayer_resolution}` : ''}</Badge>}
        {!c.accounting_required && !c.withholding_agent && !c.special_taxpayer && '—'}
      </span>,
    ],
    ['Correo factura electrónica', c.email || <span className={styles.warnText}>Sin correo</span>],
    ['Teléfono', c.phone || '—'],
    ['Ubicación', [c.address, c.city, c.province].filter(Boolean).join(', ') || '—'],
    ['Tipo de cliente', c.customer_type || '—'],
    ['Crédito', money(c.credit_limit) > 0 ? `${formatMoney(c.credit_limit)} a ${c.payment_terms} días` : 'Solo contado'],
    ['Última compra', c.last_order_date ? formatDate(c.last_order_date) : 'Sin compras'],
  ];
  return (
    <div className={styles.summaryLayout}>
      <dl className={styles.dl}>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.balanceBox}>
        <span>Saldo por cobrar</span>
        <strong>{formatMoney(c.balance)}</strong>
        {money(c.overdue_balance) > 0 && <span className={styles.warnText}>Vencido: {formatMoney(c.overdue_balance)}</span>}
        {c.withholding_agent && <p>Al cobrarle, descuenta las retenciones que te entregue (IVA y renta).</p>}
        {c.special_notes && <p>Notas: {c.special_notes}</p>}
      </div>
    </div>
  );
}

function Statement({ c }: { c: CustomerDetail }) {
  if (!c.sales.length) return <p className={styles.hint}>Este cliente aún no tiene compras.</p>;
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>Venta</th>
          <th>Fecha</th>
          <th>Estado de pago</th>
          <th className={styles.num}>Total</th>
        </tr>
      </thead>
      <tbody>
        {c.sales.map((s) => {
          const st = s.status === 'cancelled' ? { label: 'Anulada', tone: 'neutral' as const } : PAYMENT_STATUS[s.payment_status] ?? { label: s.payment_status, tone: 'neutral' as const };
          return (
            <tr key={s.id}>
              <td>{s.sale_number}</td>
              <td>{formatDate(s.sale_date)}</td>
              <td>
                <Badge tone={st.tone}>{st.label}</Badge>
              </td>
              <td className={styles.num}>{formatMoney(s.total_amount)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Credit({ c, canWrite, canApprove, onChanged }: { c: CustomerDetail; canWrite: boolean; canApprove: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ credit_limit: '', payment_terms: '30', reason: '' });
  const [saving, setSaving] = useState(false);
  const pending = c.credit_requests.find((r) => r.status === 'pending');

  async function request() {
    setSaving(true);
    try {
      await api.post(`/api/customers/${c.id}/credit-requests`, {
        credit_limit: Number(form.credit_limit.replace(',', '.')),
        payment_terms: Number.parseInt(form.payment_terms, 10),
        reason: form.reason.trim(),
      });
      toast('Solicitud de crédito enviada para aprobación.', 'success');
      setForm({ credit_limit: '', payment_terms: '30', reason: '' });
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo enviar la solicitud.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function review(requestId: string, decision: 'approved' | 'rejected') {
    setSaving(true);
    try {
      await api.patch(`/api/customers/${c.id}/credit-requests/${requestId}/review`, { decision });
      toast(decision === 'approved' ? 'Crédito aprobado.' : 'Solicitud rechazada.', 'success');
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo revisar la solicitud.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.stack}>
      <p className={styles.hint}>
        Condición actual: {money(c.credit_limit) > 0 ? <strong>{formatMoney(c.credit_limit)} a {c.payment_terms} días</strong> : <strong>solo contado</strong>}. El cupo
        y el plazo se cambian con una solicitud que aprueba otra persona.
      </p>
      {pending && (
        <div className={styles.notice}>
          Solicitud pendiente: {formatMoney(pending.requested_limit)} a {pending.requested_terms} días · {pending.reason}
          {canApprove && (
            <div className={styles.rowActions}>
              <Button size="sm" loading={saving} onClick={() => void review(pending.id, 'approved')}>
                Aprobar
              </Button>
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => void review(pending.id, 'rejected')}>
                Rechazar
              </Button>
            </div>
          )}
        </div>
      )}
      {canWrite && !pending && (
        <div className={styles.grid3}>
          <Field label="Cupo solicitado (USD)">
            <Input inputMode="decimal" value={form.credit_limit} onChange={(e) => setForm({ ...form, credit_limit: e.target.value })} />
          </Field>
          <Field label="Plazo (días)">
            <Select value={form.payment_terms} onChange={(e) => setForm({ ...form, payment_terms: e.target.value })}>
              {['0', '8', '15', '30', '45', '60', '90'].map((d) => (
                <option key={d} value={d}>
                  {d === '0' ? 'Contado' : `${d} días`}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Motivo">
            <Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Historial de pagos, referencias…" />
          </Field>
          <div>
            <Button loading={saving} disabled={!form.credit_limit.trim() || !form.reason.trim()} onClick={() => void request()}>
              Solicitar crédito
            </Button>
          </div>
        </div>
      )}
      {c.credit_history.length > 0 && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Cambio</th>
              <th>Motivo</th>
            </tr>
          </thead>
          <tbody>
            {c.credit_history.map((h) => (
              <tr key={h.id}>
                <td>{formatDateTime(h.created_at)}</td>
                <td>
                  {formatMoney(h.previous_limit)} / {h.previous_terms} d → <strong>{formatMoney(h.new_limit)} / {h.new_terms} d</strong>
                </td>
                <td>{h.reason || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Contacts({ c, canWrite, onChanged }: { c: CustomerDetail; canWrite: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ full_name: '', job_title: '', phone: '', email: '' });
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);

  async function add() {
    setSaving(true);
    try {
      await api.post(`/api/customers/${c.id}/contacts`, { ...form, is_primary: c.contacts.length === 0 });
      toast('Contacto agregado.', 'success');
      setForm({ full_name: '', job_title: '', phone: '', email: '' });
      setAdding(false);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo agregar el contacto.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    try {
      await api.delete(`/api/customers/${c.id}/contacts/${id}`);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo quitar el contacto.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      {c.contacts.length === 0 && <p className={styles.hint}>Sin contactos. Útil para empresas: compras, pagos, bodega.</p>}
      <ul className={styles.cards}>
        {c.contacts.map((x) => (
          <li key={x.id} className={styles.cardItem}>
            <div>
              <strong>{x.full_name}</strong> {x.is_primary && <Badge tone="info">Principal</Badge>}
              <span className={styles.muted}>{[x.job_title, x.phone, x.email].filter(Boolean).join(' · ') || 'Sin datos de contacto'}</span>
            </div>
            {canWrite && (
              <Button variant="ghost" size="sm" aria-label={`Quitar ${x.full_name}`} icon={<Trash2 size={14} />} onClick={() => void remove(x.id)} />
            )}
          </li>
        ))}
      </ul>
      {canWrite &&
        (adding ? (
          <div className={styles.grid2}>
            <Field label="Nombre">
              <Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
            </Field>
            <Field label="Cargo">
              <Input value={form.job_title} onChange={(e) => setForm({ ...form, job_title: e.target.value })} placeholder="Compras, pagos, bodega…" />
            </Field>
            <Field label="Teléfono">
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </Field>
            <Field label="Correo">
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <div className={styles.rowActions}>
              <Button loading={saving} disabled={!form.full_name.trim()} onClick={() => void add()}>
                Guardar contacto
              </Button>
              <Button variant="ghost" onClick={() => setAdding(false)}>
                Cancelar
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="secondary" icon={<Plus size={16} />} onClick={() => setAdding(true)}>
              Agregar contacto
            </Button>
          </div>
        ))}
    </div>
  );
}

function Addresses({ c, canWrite, onChanged }: { c: CustomerDetail; canWrite: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ label: '', province: c.province ?? '', canton: '', street: '', reference: '', is_delivery_default: false });
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);

  async function add() {
    setSaving(true);
    try {
      await api.post(`/api/customers/${c.id}/addresses`, {
        address_type: 'delivery',
        label: form.label.trim() || 'Entrega',
        country_code: 'EC',
        province: form.province || null,
        canton: form.canton || null,
        city: form.canton || null,
        street: form.street.trim() || null,
        reference: form.reference.trim() || null,
        is_delivery_default: form.is_delivery_default,
      });
      toast('Dirección agregada.', 'success');
      setAdding(false);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo agregar la dirección.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    try {
      await api.delete(`/api/customers/${c.id}/addresses/${id}`);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo quitar la dirección.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <ul className={styles.cards}>
        {c.addresses.map((a) => (
          <li key={a.id} className={styles.cardItem}>
            <div>
              <strong>{a.label || (a.address_type === 'main' ? 'Principal' : 'Entrega')}</strong>{' '}
              {a.is_billing_default && <Badge tone="info">Facturación</Badge>} {a.is_delivery_default && <Badge tone="success">Entrega</Badge>}
              <span className={styles.muted}>{[a.street, a.canton || a.city, a.province].filter(Boolean).join(', ') || 'Sin detalle'}</span>
              {a.reference && <span className={styles.muted}>Referencia: {a.reference}</span>}
            </div>
            {canWrite && (
              <Button variant="ghost" size="sm" aria-label="Quitar dirección" icon={<Trash2 size={14} />} onClick={() => void remove(a.id)} />
            )}
          </li>
        ))}
      </ul>
      {canWrite &&
        (adding ? (
          <div className={styles.grid2}>
            <Field label="Nombre de la dirección">
              <Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="Bodega norte, local 2…" />
            </Field>
            <Field label="Provincia">
              <Select value={form.province} onChange={(e) => setForm({ ...form, province: e.target.value, canton: '' })}>
                <option value="">Elige…</option>
                {PROVINCES.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </Select>
            </Field>
            <Field label="Cantón">
              <Select value={form.canton} onChange={(e) => setForm({ ...form, canton: e.target.value })} disabled={!form.province}>
                <option value="">Elige…</option>
                {cantonsOf(form.province).map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            </Field>
            <Field label="Calle principal, número e intersección">
              <Input value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} />
            </Field>
            <Field label="Referencia para el transportista">
              <Textarea rows={2} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            </Field>
            <label className={styles.checkInline}>
              <input type="checkbox" checked={form.is_delivery_default} onChange={(e) => setForm({ ...form, is_delivery_default: e.target.checked })} />
              Dirección de entrega principal
            </label>
            <div className={styles.rowActions}>
              <Button loading={saving} disabled={!form.street.trim()} onClick={() => void add()}>
                Guardar dirección
              </Button>
              <Button variant="ghost" onClick={() => setAdding(false)}>
                Cancelar
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="secondary" icon={<Plus size={16} />} onClick={() => setAdding(true)}>
              Agregar dirección de entrega
            </Button>
          </div>
        ))}
      <span className={styles.muted}>{formatNumber(c.addresses.length)} direcciones registradas.</span>
    </div>
  );
}
