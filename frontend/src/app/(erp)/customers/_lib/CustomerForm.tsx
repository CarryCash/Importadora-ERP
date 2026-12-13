'use client';

import { useState } from 'react';
import { Button, Dialog, Field, Input, Select, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { validateEcuadorianID } from '@/lib/ecuador-id-validator';
import { SriLookup } from '@/components/SriLookup';
import { splitSriAddress, type SriTaxpayer } from '@/lib/sri';
import {
  cantonsOf,
  CUSTOMER_TYPES,
  ID_TYPES,
  identificationError,
  isLegalRuc,
  PROVINCES,
  REGIMES,
  type Customer,
  type IdentificationType,
} from './customers';
import styles from './customers.module.css';

interface PriceList {
  id: string;
  name: string;
  is_active: boolean;
  approval_status: string;
}

/** Alta o edición de un cliente con los datos que pide una factura en Ecuador. */
export function CustomerForm({ customer, onClose, onSaved }: { customer: Customer | null; onClose: () => void; onSaved: (saved: Customer) => void }) {
  const { toast } = useFeedback();
  const priceLists = useApiQuery<PriceList[]>('/api/product-pricing/lists');
  const lists = (priceLists.data ?? []).filter((l) => l.is_active && l.approval_status === 'approved');

  const [form, setForm] = useState({
    identification_type: (customer?.identification_type ?? 'CEDULA') as IdentificationType,
    identification_number: customer?.identification_number ?? '',
    name: customer?.business_name || customer?.name || '',
    trade_name: customer?.trade_name ?? '',
    legal_representative: customer?.legal_representative ?? '',
    email: customer?.email ?? '',
    phone: customer?.phone ?? '',
    province: customer?.province ?? '',
    city: customer?.city ?? '',
    address: customer?.address ?? '',
    sri_regime: (customer?.sri_regime as string) || 'GENERAL',
    accounting_required: customer?.accounting_required ?? false,
    withholding_agent: customer?.withholding_agent ?? false,
    special_taxpayer: customer?.special_taxpayer ?? false,
    special_taxpayer_resolution: customer?.special_taxpayer_resolution ?? '',
    customer_type: customer?.customer_type || 'Minorista',
    price_list_id: customer?.price_list_id ?? '',
    special_notes: customer?.special_notes ?? '',
    // D80: solo al registrar; después se cambia en la ficha → Protección de datos.
    privacy_notice: false,
    marketing_consent: false,
  });
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const isRuc = form.identification_type === 'RUC';
  const legal = isLegalRuc(form.identification_type, form.identification_number);
  const idError = identificationError(form.identification_type, form.identification_number);
  const idUnverified = !idError && isRuc && validateEcuadorianID(form.identification_number.trim()).unverified === true;
  const nameError = form.name.trim().length < 3 ? (legal ? 'Escribe la razón social.' : 'Escribe nombres y apellidos.') : null;
  const emailError = form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim()) ? 'Correo no válido.' : null;
  const emailMissing = isRuc && !form.email.trim() ? 'Para facturar a un RUC hace falta el correo donde llega la factura electrónica.' : null;
  const resolutionError = form.special_taxpayer && !form.special_taxpayer_resolution.trim() ? 'Escribe el número de resolución.' : null;
  const provinceError = form.identification_type !== 'OTHER' && !form.province ? 'Elige la provincia.' : null;
  const errors = [idError, nameError, emailError, emailMissing, resolutionError, provinceError].filter(Boolean);

  function changeIdentification(type: IdentificationType, number: string) {
    const clean = type === 'CEDULA' || type === 'RUC' ? number.replace(/\D/g, '') : number.toUpperCase();
    const patch: Partial<typeof form> = { identification_type: type, identification_number: clean };
    // Sociedades: obligadas a llevar contabilidad por defecto.
    if (isLegalRuc(type, clean) && !isLegalRuc(form.identification_type, form.identification_number)) patch.accounting_required = true;
    set(patch);
  }

  /** Copia lo que trae el SRI (D65); el usuario puede corregir antes de guardar. */
  function fillFromSri(t: SriTaxpayer) {
    const place = splitSriAddress(t.address);
    const patch: Partial<typeof form> = {};
    if (t.legal_name) patch.name = t.legal_name;
    if (form.identification_type === 'RUC') {
      if (t.trade_name) patch.trade_name = t.trade_name;
      if (t.sri_regime) patch.sri_regime = t.sri_regime;
      if (t.accounting_required !== null) patch.accounting_required = t.accounting_required;
      if (t.withholding_agent !== null) patch.withholding_agent = t.withholding_agent;
      if (t.special_taxpayer !== null) patch.special_taxpayer = t.special_taxpayer;
      if (place.province) patch.province = place.province;
      if (place.city) patch.city = place.city;
      if (place.street) patch.address = place.street;
    }
    set(patch);
  }

  async function save() {
    setTouched(true);
    if (errors.length) return;
    setSaving(true);
    const body = {
      identification_type: form.identification_type,
      identification_number: form.identification_number.trim(),
      party_type: legal ? 'legal' : 'natural',
      name: form.name.trim(),
      business_name: legal ? form.name.trim() : null,
      trade_name: form.trade_name.trim() || null,
      legal_representative: legal ? form.legal_representative.trim() || null : null,
      email: form.email.trim() || null,
      phone: form.phone.trim() || null,
      province: form.province || null,
      city: form.city || null,
      address: form.address.trim() || null,
      country_code: form.identification_type === 'OTHER' ? 'XX' : 'EC',
      sri_regime: form.sri_regime,
      accounting_required: form.accounting_required,
      withholding_agent: form.withholding_agent,
      special_taxpayer: form.special_taxpayer,
      special_taxpayer_resolution: form.special_taxpayer ? form.special_taxpayer_resolution.trim() : null,
      customer_type: form.customer_type,
      price_list_id: form.price_list_id || null,
      special_notes: form.special_notes.trim() || null,
      ...(customer ? {} : { privacy_notice: form.privacy_notice, marketing_consent: form.marketing_consent, consent_channel: 'erp' }),
    };
    try {
      const saved = customer ? await api.patch<Customer>(`/api/customers/${customer.id}`, body) : await api.post<Customer>('/api/customers', body);
      toast(customer ? 'Cliente actualizado.' : 'Cliente registrado.', 'success');
      onSaved(saved);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo guardar el cliente.', 'error');
      setSaving(false);
    }
  }

  const show = (error: string | null) => (touched && error ? error : undefined);

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={customer ? `Editar ${customer.code}` : 'Nuevo cliente'}
      description="Datos para facturar en Ecuador. El cupo de crédito se solicita después, desde la ficha del cliente."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            {customer ? 'Guardar cambios' : 'Registrar cliente'}
          </Button>
        </>
      }
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className={styles.fieldset}>
          <legend>Identificación</legend>
          <div className={styles.grid3}>
            <Field label="Tipo">
              <Select value={form.identification_type} onChange={(e) => changeIdentification(e.target.value as IdentificationType, form.identification_number)}>
                {ID_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Número"
              error={show(idError) ?? (form.identification_number.length >= (isRuc ? 13 : 10) && idError ? idError : undefined)}
              hint={!idError ? `✓ Válido${isRuc ? (legal ? ' · sociedad' : ' · persona natural') : ''}${idUnverified ? ' · se confirmará con el SRI al guardar' : ''}` : undefined}
            >
              <Input
                value={form.identification_number}
                inputMode={form.identification_type === 'CEDULA' || isRuc ? 'numeric' : 'text'}
                maxLength={isRuc ? 13 : form.identification_type === 'CEDULA' ? 10 : 20}
                onChange={(e) => changeIdentification(form.identification_type, e.target.value)}
                data-autofocus
              />
            </Field>
            <Field label="Tipo de cliente">
              <Select value={form.customer_type} onChange={(e) => set({ customer_type: e.target.value })}>
                {CUSTOMER_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
            </Field>
          </div>
          {(form.identification_type === 'CEDULA' || isRuc) && (
            <SriLookup key={form.identification_number} number={idError ? '' : form.identification_number} onFound={fillFromSri} />
          )}
          <div className={styles.grid2}>
            <Field label={legal ? 'Razón social' : 'Nombres y apellidos'} required error={show(nameError)}>
              <Input value={form.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Nombre comercial (opcional)">
              <Input value={form.trade_name} onChange={(e) => set({ trade_name: e.target.value })} />
            </Field>
            {legal && (
              <Field label="Representante legal">
                <Input value={form.legal_representative} onChange={(e) => set({ legal_representative: e.target.value })} />
              </Field>
            )}
          </div>
        </fieldset>

        {form.identification_type !== 'OTHER' && (
          <fieldset className={styles.fieldset}>
            <legend>Datos tributarios (SRI)</legend>
            <div className={styles.grid2}>
              <Field label="Régimen" hint={REGIMES.find((r) => r.value === form.sri_regime)?.hint}>
                <Select value={form.sri_regime} onChange={(e) => set({ sri_regime: e.target.value })}>
                  {REGIMES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className={styles.checks}>
                <label>
                  <input type="checkbox" checked={form.accounting_required} onChange={(e) => set({ accounting_required: e.target.checked })} />
                  Obligado a llevar contabilidad
                </label>
                <label>
                  <input type="checkbox" checked={form.withholding_agent} onChange={(e) => set({ withholding_agent: e.target.checked })} />
                  Agente de retención (nos retiene IVA/renta al pagar)
                </label>
                <label>
                  <input type="checkbox" checked={form.special_taxpayer} onChange={(e) => set({ special_taxpayer: e.target.checked })} />
                  Contribuyente especial
                </label>
              </div>
              {form.special_taxpayer && (
                <Field label="N.º de resolución de contribuyente especial" error={show(resolutionError)}>
                  <Input value={form.special_taxpayer_resolution} onChange={(e) => set({ special_taxpayer_resolution: e.target.value })} />
                </Field>
              )}
            </div>
          </fieldset>
        )}

        <fieldset className={styles.fieldset}>
          <legend>Contacto y dirección</legend>
          <div className={styles.grid2}>
            <Field label="Correo para la factura electrónica" required={isRuc} error={show(emailError ?? emailMissing)} hint={!isRuc ? 'Recomendado: ahí llega el comprobante.' : undefined}>
              <Input value={form.email} inputMode="email" onChange={(e) => set({ email: e.target.value })} />
            </Field>
            <Field label="Teléfono / WhatsApp">
              <Input value={form.phone} inputMode="tel" onChange={(e) => set({ phone: e.target.value })} placeholder="09…" />
            </Field>
            {form.identification_type !== 'OTHER' && (
              <>
                <Field label="Provincia" required error={show(provinceError)}>
                  <Select value={form.province} onChange={(e) => set({ province: e.target.value, city: '' })}>
                    <option value="">Elige…</option>
                    {PROVINCES.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Cantón">
                  <Select value={form.city} onChange={(e) => set({ city: e.target.value })} disabled={!form.province}>
                    <option value="">Elige…</option>
                    {cantonsOf(form.province).map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                    {form.city && !cantonsOf(form.province).includes(form.city) && <option>{form.city}</option>}
                  </Select>
                </Field>
              </>
            )}
          </div>
          <Field label="Dirección (calle principal, número, intersección)">
            <Input value={form.address} onChange={(e) => set({ address: e.target.value })} />
          </Field>
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend>Condiciones comerciales</legend>
          <div className={styles.grid2}>
            <Field label="Lista de precios" hint={lists.length ? 'Se propone sola en el POS al elegir este cliente.' : 'Las listas se crean en Productos → Listas de precios.'}>
              <Select value={form.price_list_id} onChange={(e) => set({ price_list_id: e.target.value })}>
                <option value="">Precio de venta (público)</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Notas internas">
              <Textarea rows={2} value={form.special_notes} onChange={(e) => set({ special_notes: e.target.value })} />
            </Field>
          </div>
        </fieldset>
        {!customer && (
          <fieldset className={styles.fieldset}>
            <legend>Protección de datos</legend>
            <div className={styles.checks}>
              <label>
                <input type="checkbox" checked={form.privacy_notice} onChange={(e) => set({ privacy_notice: e.target.checked })} />
                Se informó al cliente el aviso de privacidad
              </label>
              <label>
                <input type="checkbox" checked={form.marketing_consent} onChange={(e) => set({ marketing_consent: e.target.checked })} />
                Acepta recibir promociones y comunicaciones comerciales
              </label>
            </div>
          </fieldset>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
