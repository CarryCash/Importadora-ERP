'use client';

import { useState } from 'react';
import { Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import styles from '../register.module.css';

/*
 * Dirección del cliente en la caja (D79). El cliente puede tener varias (facturación, entregas, sucursales):
 * el cajero elige una o agrega otra sin salir de la venta. La elegida queda en la venta, la factura y, si
 * hay despacho, en la guía de remisión. Sin elegir, se usa la dirección de la ficha.
 */

export interface CustomerAddress {
  id: string;
  address_type: string;
  label: string | null;
  text: string | null;
  is_billing_default: boolean;
  is_delivery_default: boolean;
}

const TYPE_LABELS: Record<string, string> = { billing: 'Facturación', delivery: 'Entrega', other: 'Otra' };

const describe = (a: CustomerAddress) =>
  [a.label || TYPE_LABELS[a.address_type] || 'Dirección', a.text ?? ''].filter(Boolean).join(' · ') + (a.is_billing_default ? ' (principal)' : '');

export function AddressPicker({ customerId, value, onChange, disabled }: { customerId: string; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { toast } = useFeedback();
  const data = useApiQuery<{ addresses: CustomerAddress[]; main_address: string | null }>(disabled ? null : `/api/pos/customers/${customerId}/addresses`, { staleTime: 60_000 });
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ address_type: 'delivery', label: '', street: '', street_number: '', intersection: '', city: '', reference: '' });
  const [saving, setSaving] = useState(false);
  const list = data.data?.addresses ?? [];

  async function save() {
    setSaving(true);
    try {
      const created = await api.post<CustomerAddress>(`/api/pos/customers/${customerId}/addresses`, form);
      await data.refresh();
      onChange(created.id);
      setAdding(false);
      setForm({ address_type: 'delivery', label: '', street: '', street_number: '', intersection: '', city: '', reference: '' });
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo guardar la dirección.', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={`${styles.field} ${styles.fieldWide}`}>
      <span>Dirección</span>
      <span className={styles.pickRow}>
        <select aria-label="Dirección del cliente" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">{data.data?.main_address ? `De la ficha · ${data.data.main_address}` : 'La de la ficha del cliente'}</option>
          {list.map((a) => (
            <option key={a.id} value={a.id}>{describe(a)}</option>
          ))}
        </select>
        <button type="button" className={styles.tool} disabled={disabled} onClick={() => setAdding(true)} title="Agregar una dirección al cliente">
          + Nueva
        </button>
      </span>
      {adding && (
        <Dialog
          open
          onClose={() => setAdding(false)}
          title="Nueva dirección del cliente"
          description="Queda guardada en la ficha del cliente y elegida para esta venta."
          footer={
            <>
              <Button variant="ghost" onClick={() => setAdding(false)}>Cancelar</Button>
              <Button loading={saving} disabled={form.street.trim().length < 3 || !form.city.trim()} onClick={() => void save()}>Guardar y usar</Button>
            </>
          }
        >
          <div className={styles.stack}>
            <Field label="Tipo">
              <Select value={form.address_type} onChange={(e) => setForm({ ...form, address_type: e.target.value })}>
                <option value="delivery">Entrega</option>
                <option value="billing">Facturación</option>
                <option value="other">Otra</option>
              </Select>
            </Field>
            <Field label="Nombre (opcional)" hint="Ej.: Bodega norte, Casa">
              <Input value={form.label} maxLength={120} onChange={(e) => setForm({ ...form, label: e.target.value })} />
            </Field>
            <Field label="Calle principal" required>
              <Input value={form.street} maxLength={180} onChange={(e) => setForm({ ...form, street: e.target.value })} data-autofocus />
            </Field>
            <Field label="Número">
              <Input value={form.street_number} maxLength={40} onChange={(e) => setForm({ ...form, street_number: e.target.value })} />
            </Field>
            <Field label="Intersección">
              <Input value={form.intersection} maxLength={180} onChange={(e) => setForm({ ...form, intersection: e.target.value })} />
            </Field>
            <Field label="Ciudad" required>
              <Input value={form.city} maxLength={100} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </Field>
            <Field label="Referencia">
              <Input value={form.reference} maxLength={500} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            </Field>
          </div>
        </Dialog>
      )}
    </div>
  );
}
