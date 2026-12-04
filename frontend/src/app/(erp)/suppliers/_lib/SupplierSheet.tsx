'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Archive, Pencil, Power } from 'lucide-react';
import { Badge, Button, Dialog, Pagination, Skeleton, paginate, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { STATUS, TAXPAYER, retentionNote, type SupplierDetail } from './suppliers';
import styles from './suppliers.module.css';

/** Ficha del proveedor: datos tributarios, contacto, banco, productos que suministra, compras nacionales e importaciones. */
export function SupplierSheet({ id, canWrite, onEdit, onClose, onChanged }: { id: string; canWrite: boolean; onEdit: (d: SupplierDetail) => void; onClose: () => void; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const q = useApiQuery<SupplierDetail>(`/api/supplier-admin/suppliers/${id}`, { staleTime: 0 });
  const [pPage, setPPage] = useState(1);
  const [iPage, setIPage] = useState(1);
  const [cPage, setCPage] = useState(1);
  const d = q.data;
  const s = d?.supplier;
  const national = s?.supplier_type === 'national';
  const np = s?.national_profile ?? {};
  const ip = s?.international_profile ?? {};

  async function status(next: 'active' | 'suspended' | 'archived') {
    if (next !== 'active') {
      const ok = await confirm({
        title: next === 'archived' ? `Archivar ${s?.name}` : `Suspender ${s?.name}`,
        message: next === 'archived' ? 'Sale de la lista. Sus importaciones y productos se conservan.' : 'No se podrá elegir en nuevas importaciones hasta reactivarlo.',
        confirmLabel: next === 'archived' ? 'Archivar' : 'Suspender',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.post(`/api/supplier-admin/suppliers/${id}/status`, { status: next });
      toast(next === 'active' ? 'Proveedor activo.' : next === 'archived' ? 'Proveedor archivado.' : 'Proveedor suspendido.', 'success');
      void q.refresh();
      onChanged();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo cambiar el estado.', 'error');
    }
  }

  const st = STATUS[s?.supplier_status ?? 'active'] ?? STATUS.active;
  const fact = (label: string, value: React.ReactNode) => (
    <div><dt>{label}</dt><dd>{value === null || value === undefined || value === '' ? <span className={styles.missing}>Sin registrar</span> : value}</dd></div>
  );

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={s?.name ?? 'Proveedor'}
      description={s ? `${national ? 'Proveedor nacional' : `Proveedor del exterior · ${s.country ?? ''}`} · ${s.supplier_code ?? ''}` : undefined}
      footer={
        s && canWrite ? (
          <>
            {s.supplier_status !== 'archived' && <Button variant="ghost" icon={<Archive size={16} />} onClick={() => void status('archived')} className={styles.left}>Archivar</Button>}
            {s.supplier_status === 'active' ? (
              <Button variant="secondary" icon={<Power size={16} />} onClick={() => void status('suspended')}>Suspender</Button>
            ) : (
              <Button variant="secondary" icon={<Power size={16} />} onClick={() => void status('active')}>Activar</Button>
            )}
            <Button icon={<Pencil size={16} />} onClick={() => d && onEdit(d)}>Editar</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
        )
      }
    >
      {!d || !s ? (
        q.error ? <p className={styles.error}>{q.error.message}</p> : <Skeleton height={320} />
      ) : (
        <div className={styles.sheet}>
          <div className={styles.badges}>
            <Badge tone={st.tone}>{st.label}</Badge>
            {national && <Badge tone="info">{TAXPAYER[np.taxpayer_type ?? ''] ?? 'Contribuyente'}</Badge>}
            {national && np.special_taxpayer && <Badge tone="neutral">Contribuyente especial</Badge>}
            {national && np.withholding_agent && <Badge tone="neutral">Agente de retención</Badge>}
            {!national && s.incoterm_default && <Badge tone="info">{s.incoterm_default}{s.shipping_port ? ` ${s.shipping_port}` : ''}</Badge>}
          </div>

          {national ? (
            <div className={styles.kpis}>
              <div><span>Facturas de compra</span><strong>{formatNumber(d.totals.purchases)}</strong></div>
              <div><span>Total comprado (sin IVA)</span><strong>{formatMoney(d.totals.purchases_total)}</strong></div>
              <div><span>Productos que suministra</span><strong>{formatNumber(d.products.length)}</strong></div>
              <div><span>Última compra</span><strong>{d.totals.last_purchase ? formatDate(d.totals.last_purchase) : '—'}</strong></div>
            </div>
          ) : (
            <div className={styles.kpis}>
              <div><span>Importaciones</span><strong>{formatNumber(d.totals.imports)}</strong></div>
              <div><span>Total FOB</span><strong>{formatMoney(d.totals.fob_total)}</strong></div>
              <div><span>Costo nacionalizado</span><strong>{formatMoney(d.totals.landed_total)}</strong></div>
              <div><span>Productos que suministra</span><strong>{formatNumber(d.products.length)}</strong></div>
              <div><span>Última importación</span><strong>{d.totals.last_import ? formatDate(d.totals.last_import) : '—'}</strong></div>
            </div>
          )}

          <div className={styles.columns}>
            <section className={styles.card}>
              <h3>{national ? 'Datos tributarios (SRI)' : 'Empresa'}</h3>
              <dl className={styles.facts}>
                {fact(national ? 'RUC' : 'Identificación fiscal', s.tax_id && <span className={styles.mono}>{s.tax_id}</span>)}
                {fact('Razón social', s.legal_name)}
                {fact('Nombre comercial', s.trade_name)}
                {national && fact('Obligado a llevar contabilidad', np.keeps_accounting ? 'Sí' : 'No')}
                {!national && fact('País', s.country)}
                {!national && fact('Moneda', s.payment_currency)}
              </dl>
              {national && <p className={styles.note}>{retentionNote(np)}</p>}
            </section>
            <section className={styles.card}>
              <h3>Contacto y condiciones</h3>
              <dl className={styles.facts}>
                {fact('Contacto', s.contact_person)}
                {fact('Teléfono', s.phone && <a href={`tel:${s.phone}`}>{s.phone}</a>)}
                {fact('Correo', s.email && <a href={`mailto:${s.email}`}>{s.email}</a>)}
                {national && fact('Ubicación', [np.city, np.province].filter(Boolean).join(', '))}
                {national && fact('Crédito', np.credit_days ? `${np.credit_days} días${np.credit_limit ? ` · cupo ${formatMoney(np.credit_limit)}` : ''}` : 'Contado')}
                {!national && fact('Anticipo', ip.advance_percent != null ? `${formatNumber(ip.advance_percent)} % · saldo contra BL` : null)}
                {!national && fact('Plazo', ip.production_days != null || ip.transit_days != null ? `${ip.production_days ?? '—'} días de producción + ${ip.transit_days ?? '—'} de tránsito` : null)}
                {!national && fact('Agente de carga', ip.freight_forwarder)}
                {fact('Cuenta', s.bank ? `${s.bank.bank_name}${s.bank.account_type && s.bank.account_type !== 'swift' ? ` · ${s.bank.account_type}` : ''} ••••${s.bank.account_last_four ?? ''}${!national && ip.swift_bic ? ` · SWIFT ${ip.swift_bic}` : ''}` : null)}
              </dl>
            </section>
          </div>

          <section className={styles.card}>
            <h3>Productos que suministra</h3>
            {d.products.length === 0 ? (
              <p className={styles.hint}>Aún no tiene productos. Se asocian desde la ficha del producto → Proveedores.</p>
            ) : (
              <>
                <table className={styles.table}>
                  <thead><tr><th>Producto</th><th>Código del proveedor</th><th className={styles.num}>Costo cotizado</th><th>Entrega</th></tr></thead>
                  <tbody>
                    {paginate(d.products, pPage, 8).map((p) => (
                      <tr key={p.id}>
                        <td><Link href={`/products/${p.product_id}`}>{p.name}</Link> {p.is_preferred && <Badge tone="success">Preferido</Badge>}<span className={styles.muted}>{p.sku}</span></td>
                        <td className={styles.mono}>{p.supplier_product_code ?? '—'}</td>
                        <td className={styles.num}>{p.quoted_unit_cost !== null ? `${formatNumber(p.quoted_unit_cost)} ${p.currency ?? ''}` : '—'}</td>
                        <td>{p.lead_time_days ? `${p.lead_time_days} días` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Pagination page={pPage} pageSize={8} total={d.products.length} onPage={setPPage} noun="productos" />
              </>
            )}
          </section>

          {(national || d.purchases.length > 0) && (
            <section className={styles.card}>
              <h3>Compras nacionales</h3>
              {d.purchases.length === 0 ? (
                <p className={styles.hint}>Sin compras registradas. Las facturas de este proveedor se registran al recibir la mercadería en <Link href="/receiving">Bodega → Recepción</Link>.</p>
              ) : (
                <>
                  <table className={styles.table}>
                    <thead><tr><th>Fecha</th><th>Factura</th><th>Recepción</th><th>Bodega</th><th>Estado</th><th className={styles.num}>Subtotal sin IVA</th></tr></thead>
                    <tbody>
                      {paginate(d.purchases, cPage, 8).map((c) => (
                        <tr key={c.id}>
                          <td>{c.invoice_date ? formatDate(c.invoice_date) : '—'}</td>
                          <td className={styles.mono}>{c.invoice_number}{c.authorization && <span className={styles.muted}>Aut. {c.authorization.length > 12 ? `…${c.authorization.slice(-10)}` : c.authorization}</span>}</td>
                          <td className={styles.mono}>{c.receipt_number}</td>
                          <td>{c.warehouse ?? '—'}</td>
                          <td>
                            {c.status === 'cancelled' ? <Badge tone="neutral">Anulada</Badge> : c.status === 'closed' ? <Badge tone="success">Recibida</Badge> : <Badge tone="warning">Abierta</Badge>}
                            {c.damaged > 0 && <span className={styles.muted}>{formatNumber(c.damaged)} dañados</span>}
                          </td>
                          <td className={styles.num}>{c.status === 'cancelled' ? <s>{formatMoney(c.subtotal)}</s> : formatMoney(c.subtotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Pagination page={cPage} pageSize={8} total={d.purchases.length} onPage={setCPage} noun="facturas" />
                </>
              )}
            </section>
          )}

          {(!national || d.imports.length > 0) && (
          <section className={styles.card}>
            <h3>Importaciones</h3>
            {d.imports.length === 0 ? (
              <p className={styles.hint}>Sin importaciones registradas.</p>
            ) : (
              <>
                <table className={styles.table}>
                  <thead><tr><th>Fecha</th><th>BL</th><th>Incoterm</th><th>Estado</th><th className={styles.num}>FOB</th><th className={styles.num}>Costo total</th></tr></thead>
                  <tbody>
                    {paginate(d.imports, iPage, 8).map((i) => (
                      <tr key={i.id}>
                        <td><Link href={`/imports/${i.id}`}>{i.import_date ? formatDate(i.import_date) : '—'}</Link></td>
                        <td className={styles.mono}>{i.bl_number ?? '—'}</td>
                        <td>{i.incoterm ?? '—'}</td>
                        <td>{i.status ?? '—'}</td>
                        <td className={styles.num}>{formatMoney(i.fob_value)}</td>
                        <td className={styles.num}>{i.total_cost !== null ? formatMoney(i.total_cost) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Pagination page={iPage} pageSize={8} total={d.imports.length} onPage={setIPage} noun="importaciones" />
              </>
            )}
          </section>
          )}
        </div>
      )}
    </Dialog>
  );
}
