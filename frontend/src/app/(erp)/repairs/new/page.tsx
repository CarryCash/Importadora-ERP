'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Save, UserPlus, X } from 'lucide-react';
import { Button, Field, Input, PageHeader, Select, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { invalidate, useApiQuery } from '@/lib/api/query';
import { shrinkPhoto, uploadPhoto, type RepairMeta } from '../_lib/repairs';
import { PhotoPicker, SignaturePad, type PendingPhoto } from '../_lib/RepairWidgets';
import styles from '../_lib/repairs.module.css';

/* Servicio técnico (D87) → Recibir equipo. Todo lo que se registra aquí queda como prueba del estado de ingreso. */

interface CustomerHit {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  identification_number: string | null;
  repairs: number;
}

const DEVICE_TYPES = [
  { value: 'celular', label: 'Celular' },
  { value: 'tablet', label: 'Tablet' },
  { value: 'laptop', label: 'Laptop' },
  { value: 'reloj', label: 'Reloj inteligente' },
  { value: 'otro', label: 'Otro' },
];

export default function NewRepairPage() {
  const router = useRouter();
  const { toast } = useFeedback();
  const meta = useApiQuery<RepairMeta>('/api/repairs/meta');

  // Cliente
  const [lookup, setLookup] = useState('');
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [newCustomer, setNewCustomer] = useState<{ name: string; phone: string; identification_number: string; privacy_notice: boolean } | null>(null);
  const [contactPhone, setContactPhone] = useState('');

  // Equipo
  const [device, setDevice] = useState({ device_type: 'celular', brand: '', model: '', imei: '', color: '', accessories: '' });
  const [reported, setReported] = useState('');
  const [checklist, setChecklist] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [values, setValues] = useState({ estimated_price: '', advance: '', warranty_days: '', technician_id: '' });
  const [signature, setSignature] = useState<string | null>(null);
  const [signedName, setSignedName] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const term = lookup.trim();
    const timer = setTimeout(() => {
      if (term.length < 3 || customer) return setHits([]);
      api.get<CustomerHit[]>(`/api/repairs/customers?q=${encodeURIComponent(term)}`).then(setHits).catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [lookup, customer]);

  const pick = (c: CustomerHit) => {
    setCustomer(c);
    setNewCustomer(null);
    setContactPhone(c.phone ?? '');
    setSignedName(c.name);
  };
  const startNew = () => {
    const digits = lookup.replace(/[\s+-]/g, '');
    const looksPhone = /^\d{9,13}$/.test(digits);
    setCustomer(null);
    setNewCustomer({ name: looksPhone ? '' : lookup.trim(), phone: looksPhone ? lookup.trim() : '', identification_number: '', privacy_notice: false });
  };

  const markAll = (value: string) => setChecklist(Object.fromEntries((meta.data?.checklist ?? []).map((c) => [c.key, value])));

  const save = async () => {
    setError(null);
    if (!customer && !newCustomer) return setError('Elija un cliente o registre uno nuevo.');
    if (!device.brand.trim() || !device.model.trim()) return setError('Indique la marca y el modelo del equipo.');
    if (!reported.trim()) return setError('Escriba la falla que reporta el cliente.');
    setSaving('Guardando la orden…');
    try {
      const created = await api.post<{ id: string; number: string; intake_finding_id: string }>('/api/repairs', {
        ...device,
        reported_issue: reported,
        intake_checklist: checklist,
        intake_notes: notes,
        estimated_price: values.estimated_price || null,
        advance: values.advance || null,
        warranty_days: values.warranty_days === '' ? undefined : Number(values.warranty_days),
        technician_id: values.technician_id || null,
        customer_id: customer?.id,
        new_customer: newCustomer ?? undefined,
        contact_phone: contactPhone || newCustomer?.phone || undefined,
        signature,
        signed_name: signedName || customer?.name || newCustomer?.name || null,
      });
      let failed = 0;
      for (let i = 0; i < photos.length; i++) {
        setSaving(`Subiendo fotos (${i + 1} de ${photos.length})…`);
        try {
          await uploadPhoto(created.id, created.intake_finding_id, await shrinkPhoto(photos[i].file));
        } catch {
          failed++;
        }
      }
      invalidate('/api/repairs');
      toast(failed ? `Orden ${created.number} guardada, pero ${failed} foto(s) no se subieron. Agréguelas desde la orden.` : `Orden ${created.number} guardada.`, failed ? 'error' : 'success');
      router.push(`/repairs/${created.id}?nueva=1`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo guardar la orden.');
      setSaving(null);
    }
  };

  const m = meta.data;
  const conditions = (m?.settings.conditions ?? '').split('\n').filter((l) => l.trim());

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        title="Recibir equipo"
        eyebrow="Servicio técnico"
        description="Registre cómo llega el equipo antes de abrirlo. Las fotos, la revisión y la firma quedan guardadas con fecha y hora y no se pueden cambiar."
        actions={<Button variant="secondary" onClick={() => router.push('/repairs')}>Cancelar</Button>}
      />

      <section className={styles.panel}>
        <h2>1. Cliente</h2>
        {customer ? (
          <div className={styles.selected}>
            <span>
              <strong>{customer.name}</strong> · {customer.code}
              {customer.repairs > 0 && <span className={styles.muted}> · {customer.repairs} orden(es) anteriores</span>}
            </span>
            <Button variant="ghost" size="sm" icon={<X size={14} />} onClick={() => { setCustomer(null); setLookup(''); }}>Cambiar</Button>
          </div>
        ) : newCustomer ? (
          <div className={styles.stack}>
            <div className={styles.grid3}>
              <Field label="Nombre completo" required>
                <Input value={newCustomer.name} onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })} autoFocus />
              </Field>
              <Field label="WhatsApp" required hint="Ej. 0991234567">
                <Input value={newCustomer.phone} onChange={(e) => { setNewCustomer({ ...newCustomer, phone: e.target.value }); setContactPhone(e.target.value); }} inputMode="tel" />
              </Field>
              <Field label="Cédula o RUC" hint="Opcional; necesario si se le factura.">
                <Input value={newCustomer.identification_number} onChange={(e) => setNewCustomer({ ...newCustomer, identification_number: e.target.value })} inputMode="numeric" />
              </Field>
            </div>
            <label className={styles.checkLine}>
              <input type="checkbox" checked={newCustomer.privacy_notice} onChange={(e) => setNewCustomer({ ...newCustomer, privacy_notice: e.target.checked })} />
              Se informó al cliente que sus datos se usan para el servicio y los avisos por WhatsApp
            </label>
            <div><Button variant="ghost" size="sm" onClick={() => setNewCustomer(null)}>Buscar un cliente existente</Button></div>
          </div>
        ) : (
          <div className={styles.stack}>
            <Field label="Buscar por WhatsApp, nombre o cédula">
              <Input value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="0991234567 o nombre" autoFocus />
            </Field>
            {hits.length > 0 && (
              <ul className={styles.customerResults}>
                {hits.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => pick(c)}>
                      <span><strong>{c.name}</strong> · {c.phone ?? 'sin teléfono'}</span>
                      <span className={styles.muted}>{c.repairs ? `${c.repairs} orden(es)` : c.code}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div>
              <Button variant="secondary" icon={<UserPlus size={16} />} onClick={startNew}>
                {lookup.trim().length >= 3 && !hits.length ? 'No está registrado: registrarlo' : 'Cliente nuevo'}
              </Button>
            </div>
          </div>
        )}
        {customer && (
          <Field label="WhatsApp para los avisos de esta orden" hint="Si el cliente da otro número para esta reparación, cámbielo aquí.">
            <Input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} inputMode="tel" />
          </Field>
        )}
      </section>

      <section className={styles.panel}>
        <h2>2. Equipo y falla</h2>
        <div className={styles.grid3}>
          <Field label="Tipo">
            <Select value={device.device_type} onChange={(e) => setDevice({ ...device, device_type: e.target.value })}>
              {DEVICE_TYPES.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </Select>
          </Field>
          <Field label="Marca" required>
            <Input value={device.brand} onChange={(e) => setDevice({ ...device, brand: e.target.value })} placeholder="Samsung, Apple, Xiaomi…" />
          </Field>
          <Field label="Modelo" required>
            <Input value={device.model} onChange={(e) => setDevice({ ...device, model: e.target.value })} placeholder="Galaxy A54" />
          </Field>
          <Field label="IMEI o serie" hint="Marque *#06# en el celular.">
            <Input value={device.imei} onChange={(e) => setDevice({ ...device, imei: e.target.value })} inputMode="numeric" />
          </Field>
          <Field label="Color">
            <Input value={device.color} onChange={(e) => setDevice({ ...device, color: e.target.value })} />
          </Field>
          <Field label="Accesorios que deja" hint="Funda, chip, memoria, cargador…">
            <Input value={device.accessories} onChange={(e) => setDevice({ ...device, accessories: e.target.value })} />
          </Field>
        </div>
        <Field label="Falla que reporta el cliente" required hint="Escriba con las palabras del cliente.">
          <Textarea rows={3} value={reported} onChange={(e) => setReported(e.target.value)} />
        </Field>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <h2>3. Revisión al recibir</h2>
          <div className={styles.actionsRow}>
            <Button variant="ghost" size="sm" onClick={() => markAll('no_verifica')}>No enciende: marcar todo «No se pudo revisar»</Button>
            <Button variant="ghost" size="sm" onClick={() => setChecklist({})}>Limpiar</Button>
          </div>
        </div>
        <table className={styles.checklist}>
          <thead>
            <tr>
              <th>Punto</th>
              {Object.entries(m?.check_values ?? {}).map(([k, label]) => <th key={k} className={styles.opt}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {(m?.checklist ?? []).map((c) => (
              <tr key={c.key}>
                <td>{c.label}</td>
                {Object.keys(m?.check_values ?? {}).map((v) => (
                  <td key={v} className={styles.opt}>
                    <input type="radio" name={`chk-${c.key}`} aria-label={`${c.label}: ${m?.check_values[v]}`} checked={checklist[c.key] === v} onChange={() => setChecklist({ ...checklist, [c.key]: v })} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <Field label="Observaciones del estado" hint="Rayones, golpes, tornillos faltantes, si ya fue abierto…">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Field label="Fotos del equipo al recibirlo" hint="Frente, reverso, bordes y cualquier daño. Se guardan reducidas para no llenar las copias.">
          <PhotoPicker photos={photos} onChange={setPhotos} />
        </Field>
      </section>

      <section className={styles.panel}>
        <h2>4. Valores y técnico</h2>
        <div className={styles.grid3}>
          <Field label="Precio estimado ($)">
            <Input type="number" min={0} step="0.01" value={values.estimated_price} onChange={(e) => setValues({ ...values, estimated_price: e.target.value })} />
          </Field>
          <Field label="Anticipo ($)" hint="Cóbrelo en la caja como venta o abono.">
            <Input type="number" min={0} step="0.01" value={values.advance} onChange={(e) => setValues({ ...values, advance: e.target.value })} />
          </Field>
          <Field label="Días de garantía">
            <Input type="number" min={0} max={365} value={values.warranty_days} placeholder={String(m?.settings.warrantyDays ?? 30)} onChange={(e) => setValues({ ...values, warranty_days: e.target.value })} />
          </Field>
          <Field label="Técnico">
            <Select value={values.technician_id} onChange={(e) => setValues({ ...values, technician_id: e.target.value })}>
              <option value="">Por asignar</option>
              {(m?.technicians ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
        </div>
      </section>

      <section className={styles.panel}>
        <h2>5. Condiciones y firma del cliente</h2>
        <ol className={styles.conditions}>
          {conditions.map((c, i) => <li key={i}>{c}</li>)}
        </ol>
        <p className={styles.muted}>Las condiciones se cambian en Servicio técnico → «Condiciones y garantía».</p>
        <div className={styles.grid2}>
          <Field label="Firma del cliente en pantalla" hint="Opcional: también puede firmar la hoja impresa.">
            <SignaturePad onChange={setSignature} />
          </Field>
          <Field label="Nombre de quien firma">
            <Input value={signedName} onChange={(e) => setSignedName(e.target.value)} placeholder={customer?.name ?? newCustomer?.name ?? ''} />
          </Field>
        </div>
      </section>

      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.footerBar}>
        <Button variant="secondary" onClick={() => router.push('/repairs')} disabled={Boolean(saving)}>Cancelar</Button>
        <Button icon={<Save size={16} />} onClick={save} loading={Boolean(saving)}>
          {saving ?? 'Guardar e imprimir orden'}
        </Button>
      </div>
    </main>
  );
}
