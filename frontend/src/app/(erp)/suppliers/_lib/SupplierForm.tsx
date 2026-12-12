'use client';

import { useState } from 'react';
import { CheckCircle2, Info, XCircle } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { BANKS_EC, CURRENCIES, INCOTERMS, PROVINCES, TAXPAYER, retentionNote, taxpayerFromRuc, validRuc, type SupplierDetail, type SupplierType } from './suppliers';
import styles from './suppliers.module.css';
import { SriLookup } from '@/components/SriLookup';
import { splitSriAddress, type SriTaxpayer } from '@/lib/sri';

/*
 * Formulario corto del proveedor. Nacional: RUC validado y perfil tributario SRI.
 * Del exterior: país, Incoterm, puerto, moneda, plazos, anticipo y banco (SWIFT/IBAN).
 * El número de cuenta se guarda cifrado; al editar, vacío = se conserva el registrado.
 */

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export function SupplierForm({ type, detail, onClose, onSaved }: { type: SupplierType; detail: SupplierDetail | null; onClose: () => void; onSaved: (id: string) => void }) {
  const { toast } = useFeedback();
  const s = detail?.supplier;
  const np = s?.national_profile ?? {};
  const ip = s?.international_profile ?? {};
  const national = type === 'national';
  const [form, setForm] = useState({
    tax_id: s?.tax_id ?? '',
    legal_name: s?.legal_name ?? s?.name ?? '',
    trade_name: s?.trade_name ?? '',
    contact_person: s?.contact_person ?? '',
    email: s?.email ?? '',
    phone: s?.phone ?? '',
    website: s?.website ?? '',
    country: s?.country && s.country !== 'Ecuador' ? s.country : '',
    incoterm_default: s?.incoterm_default ?? 'FOB',
    shipping_port: s?.shipping_port ?? '',
    payment_currency: s?.payment_currency ?? 'USD',
    // Nacional
    taxpayer_type: np.taxpayer_type ?? '',
    keeps_accounting: Boolean(np.keeps_accounting),
    withholding_agent: Boolean(np.withholding_agent),
    special_taxpayer: Boolean(np.special_taxpayer),
    province: np.province ?? '',
    city: np.city ?? '',
    address: np.address ?? '',
    credit_days: np.credit_days != null ? String(np.credit_days) : '',
    credit_limit: np.credit_limit != null ? String(np.credit_limit) : '',
    account_type: np.account_type ?? 'corriente',
    // Exterior
    advance_percent: ip.advance_percent != null ? String(ip.advance_percent) : '30',
    production_days: ip.production_days != null ? String(ip.production_days) : '',
    transit_days: ip.transit_days != null ? String(ip.transit_days) : '',
    freight_forwarder: ip.freight_forwarder ?? '',
    bank_country: ip.bank_country ?? '',
    swift_bic: ip.swift_bic ?? '',
    // Banco (ambos)
    bank_name: (national ? np.bank_name : ip.bank_name) ?? '',
    account_holder: (national ? np.account_holder : ip.account_holder) ?? '',
    account_number: '',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const rucDigits = form.tax_id.replace(/\D/g, '');
  const rucOk = rucDigits.length === 13 ? validRuc(rucDigits) : null;
  const bank = s?.bank;

  /** Copia lo que trae el SRI (D65); se puede corregir antes de guardar. */
  function fillFromSri(t: SriTaxpayer) {
    const place = splitSriAddress(t.address);
    const taxpayer = t.sri_regime === 'RIMPE_EMPRENDEDOR' ? 'rimpe_emprendedor' : t.sri_regime === 'RIMPE_NEGOCIO_POPULAR' ? 'rimpe_negocio_popular' : t.party_type === 'legal' ? 'sociedad' : t.party_type === 'natural' ? 'persona_natural' : '';
    set({
      ...(t.legal_name ? { legal_name: t.legal_name } : {}),
      ...(t.trade_name ? { trade_name: t.trade_name } : {}),
      ...(taxpayer ? { taxpayer_type: taxpayer } : {}),
      ...(t.accounting_required !== null ? { keeps_accounting: t.accounting_required } : {}),
      ...(t.withholding_agent !== null ? { withholding_agent: t.withholding_agent } : {}),
      ...(t.special_taxpayer !== null ? { special_taxpayer: t.special_taxpayer } : {}),
      ...(place.province ? { province: place.province } : {}),
      ...(place.city ? { city: place.city } : {}),
      ...(place.street ? { address: place.street } : {}),
    });
  }

  async function save() {
    if (national && !validRuc(rucDigits)) return toast('Revisa el RUC: debe tener 13 dígitos, terminar en 001 y pasar la verificación del SRI.', 'error');
    setSaving(true);
    const profile = national
      ? {
          taxpayer_type: form.taxpayer_type || taxpayerFromRuc(rucDigits),
          keeps_accounting: form.keeps_accounting,
          withholding_agent: form.withholding_agent,
          special_taxpayer: form.special_taxpayer,
          province: form.province,
          city: form.city,
          address: form.address,
          credit_days: form.credit_days,
          credit_limit: form.credit_limit,
          bank_name: form.bank_name,
          account_type: form.account_type,
          account_holder: form.account_holder,
          account_number: form.account_number,
        }
      : {
          advance_percent: form.advance_percent,
          production_days: form.production_days,
          transit_days: form.transit_days,
          freight_forwarder: form.freight_forwarder,
          bank_name: form.bank_name,
          bank_country: form.bank_country,
          swift_bic: form.swift_bic,
          account_holder: form.account_holder,
          account_number: form.account_number,
        };
    const body = {
      supplier_type: type,
      tax_id: national ? rucDigits : form.tax_id,
      legal_name: form.legal_name,
      trade_name: form.trade_name,
      contact_person: form.contact_person,
      email: form.email,
      phone: form.phone,
      website: form.website,
      ...(national ? {} : { country: form.country, incoterm_default: form.incoterm_default, shipping_port: form.shipping_port, payment_currency: form.payment_currency }),
      profile,
    };
    try {
      const saved = s ? await api.patch<{ id: string }>(`/api/supplier-admin/suppliers/${s.id}`, body) : await api.post<{ id: string }>('/api/supplier-admin/suppliers', body);
      toast(s ? 'Proveedor actualizado.' : 'Proveedor registrado y activo.', 'success');
      onSaved(saved.id);
    } catch (error) {
      toast(message(error, 'No se pudo guardar el proveedor.'), 'error');
      setSaving(false);
    }
  }

  const note = national ? retentionNote({ taxpayer_type: form.taxpayer_type || (rucOk ? taxpayerFromRuc(rucDigits) : ''), keeps_accounting: form.keeps_accounting, special_taxpayer: form.special_taxpayer }) : null;

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={s ? `Editar ${s.name}` : national ? 'Nuevo proveedor nacional' : 'Nuevo proveedor del exterior'}
      description={national ? 'Datos del RUC y condiciones de compra en Ecuador.' : 'Datos para cotizar, importar y pagar al exterior.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={form.legal_name.trim().length < 2 || (national ? rucOk !== true : !form.country.trim())} onClick={() => void save()}>
            {s ? 'Guardar cambios' : 'Registrar proveedor'}
          </Button>
        </>
      }
    >
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className={styles.fieldset}>
          <legend>{national ? 'Datos del RUC (SRI)' : 'Empresa'}</legend>
          <div className={styles.grid3}>
            {national ? (
              <Field label="RUC" required hint="13 dígitos, termina en 001.">
                <div className={styles.inline}>
                  <Input
                    inputMode="numeric"
                    maxLength={13}
                    value={form.tax_id}
                    onChange={(e) => {
                      const v = e.target.value.replace(/\D/g, '');
                      set({ tax_id: v, ...(v.length === 13 && !form.taxpayer_type && validRuc(v) ? { taxpayer_type: taxpayerFromRuc(v) } : {}) });
                    }}
                    data-autofocus
                  />
                  {rucOk === true && <CheckCircle2 size={18} className={styles.ok} aria-label="RUC válido" />}
                  {rucOk === false && <XCircle size={18} className={styles.bad} aria-label="RUC no válido" />}
                </div>
              </Field>
            ) : (
              <Field label="País" required>
                <Input value={form.country} placeholder="China, Estados Unidos, Colombia…" onChange={(e) => set({ country: e.target.value })} data-autofocus />
              </Field>
            )}
            <Field label="Razón social" required>
              <Input value={form.legal_name} maxLength={200} onChange={(e) => set({ legal_name: e.target.value })} />
            </Field>
            <Field label="Nombre comercial">
              <Input value={form.trade_name} maxLength={200} onChange={(e) => set({ trade_name: e.target.value })} />
            </Field>
            {!national && (
              <Field label="Identificación fiscal" hint="Tax ID, NIT, USCC…">
                <Input value={form.tax_id} maxLength={40} onChange={(e) => set({ tax_id: e.target.value })} />
              </Field>
            )}
          </div>
          {national && <SriLookup key={rucDigits} number={rucOk ? rucDigits : ''} onFound={fillFromSri} />}
          {national && (
            <>
              <div className={styles.grid3}>
                <Field label="Tipo de contribuyente">
                  <Select value={form.taxpayer_type} onChange={(e) => set({ taxpayer_type: e.target.value })}>
                    <option value="">Según el RUC</option>
                    {Object.entries(TAXPAYER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </Select>
                </Field>
                <div className={styles.checks}>
                  <label><input type="checkbox" checked={form.keeps_accounting} onChange={(e) => set({ keeps_accounting: e.target.checked })} /> Obligado a llevar contabilidad</label>
                  <label><input type="checkbox" checked={form.withholding_agent} onChange={(e) => set({ withholding_agent: e.target.checked })} /> Agente de retención</label>
                  <label><input type="checkbox" checked={form.special_taxpayer} onChange={(e) => set({ special_taxpayer: e.target.checked })} /> Contribuyente especial</label>
                </div>
              </div>
              {note && <p className={styles.note}><Info size={15} aria-hidden="true" /> {note} <em>Referencial: confírmalo con tu contador.</em></p>}
            </>
          )}
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend>Contacto</legend>
          <div className={styles.grid3}>
            <Field label="Persona de contacto"><Input value={form.contact_person} maxLength={100} onChange={(e) => set({ contact_person: e.target.value })} /></Field>
            <Field label="Teléfono" hint={national ? 'Celular 09… o fijo 02…' : 'Con código de país, p. ej. +86…'}><Input value={form.phone} maxLength={20} onChange={(e) => set({ phone: e.target.value })} /></Field>
            <Field label="Correo"><Input type="email" value={form.email} maxLength={100} onChange={(e) => set({ email: e.target.value })} /></Field>
            {national ? (
              <>
                <Field label="Provincia">
                  <Select value={form.province} onChange={(e) => set({ province: e.target.value })}>
                    <option value="">—</option>
                    {PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
                  </Select>
                </Field>
                <Field label="Ciudad"><Input value={form.city} onChange={(e) => set({ city: e.target.value })} /></Field>
                <Field label="Dirección"><Input value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
              </>
            ) : (
              <Field label="Sitio web"><Input value={form.website} onChange={(e) => set({ website: e.target.value })} /></Field>
            )}
          </div>
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend>{national ? 'Condiciones de compra' : 'Importación y pago'}</legend>
          {national ? (
            <div className={styles.grid3}>
              <Field label="Días de crédito" hint="0 = de contado."><Input inputMode="numeric" value={form.credit_days} onChange={(e) => set({ credit_days: e.target.value })} /></Field>
              <Field label="Cupo de crédito (USD)"><Input inputMode="decimal" value={form.credit_limit} onChange={(e) => set({ credit_limit: e.target.value })} /></Field>
            </div>
          ) : (
            <>
              <div className={styles.grid3}>
                <Field label="Incoterm habitual">
                  <Select value={form.incoterm_default} onChange={(e) => set({ incoterm_default: e.target.value })}>
                    {INCOTERMS.map((i) => <option key={i} value={i}>{i}</option>)}
                  </Select>
                </Field>
                <Field label="Puerto de embarque"><Input value={form.shipping_port} placeholder="Shanghái, Ningbo, Miami…" onChange={(e) => set({ shipping_port: e.target.value })} /></Field>
                <Field label="Moneda de pago">
                  <Select value={form.payment_currency} onChange={(e) => set({ payment_currency: e.target.value })}>
                    {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </Select>
                </Field>
                <Field label="Anticipo (%)" hint="El saldo, contra copia del BL."><Input inputMode="decimal" value={form.advance_percent} onChange={(e) => set({ advance_percent: e.target.value })} /></Field>
                <Field label="Producción (días)"><Input inputMode="numeric" value={form.production_days} onChange={(e) => set({ production_days: e.target.value })} /></Field>
                <Field label="Tránsito a Ecuador (días)" hint="Hasta Guayaquil o el puerto de llegada."><Input inputMode="numeric" value={form.transit_days} onChange={(e) => set({ transit_days: e.target.value })} /></Field>
                <Field label="Agente de carga habitual"><Input value={form.freight_forwarder} onChange={(e) => set({ freight_forwarder: e.target.value })} /></Field>
              </div>
            </>
          )}
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend>Cuenta para pagos</legend>
          {!national && <p className={styles.note}><Info size={15} aria-hidden="true" /> Las transferencias al exterior pagan ISD del 5 %, que se suma al costo de la importación en la liquidación.</p>}
          <div className={styles.grid3}>
            <Field label="Banco">
              {national ? (
                <Select value={form.bank_name} onChange={(e) => set({ bank_name: e.target.value })}>
                  <option value="">—</option>
                  {[...BANKS_EC, ...(form.bank_name && !BANKS_EC.includes(form.bank_name) ? [form.bank_name] : [])].map((b) => <option key={b} value={b}>{b}</option>)}
                </Select>
              ) : (
                <Input value={form.bank_name} onChange={(e) => set({ bank_name: e.target.value })} />
              )}
            </Field>
            {national ? (
              <Field label="Tipo de cuenta">
                <Select value={form.account_type} onChange={(e) => set({ account_type: e.target.value })}>
                  <option value="corriente">Corriente</option>
                  <option value="ahorros">Ahorros</option>
                </Select>
              </Field>
            ) : (
              <>
                <Field label="País del banco"><Input value={form.bank_country} onChange={(e) => set({ bank_country: e.target.value })} /></Field>
                <Field label="SWIFT / BIC"><Input value={form.swift_bic} maxLength={11} onChange={(e) => set({ swift_bic: e.target.value.toUpperCase() })} /></Field>
              </>
            )}
            <Field label="Titular"><Input value={form.account_holder} onChange={(e) => set({ account_holder: e.target.value })} /></Field>
            <Field label={national ? 'Número de cuenta' : 'Cuenta o IBAN'} hint={bank?.account_last_four ? `Registrada: ••••${bank.account_last_four}. Vacío = se conserva.` : 'Se guarda cifrado.'}>
              <Input value={form.account_number} autoComplete="off" onChange={(e) => set({ account_number: e.target.value })} />
            </Field>
          </div>
        </fieldset>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
