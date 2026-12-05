'use client';

import { useState } from 'react';
import { Calculator } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { formatDateTime, formatMoney } from '@/lib/format';
import { ALLOCATION_BASES, INCOTERMS, incotermIncludes, liquidationApi, toNumber, type AllocationBasis, type Liquidation } from './liquidation';
import { LiquidationSummary } from './LiquidationSummary';
import styles from './imports.module.css';

interface ImportItem {
  id: string;
  product_name: string;
  sku?: string;
  batch_number?: string;
  quantity: number;
  received_quantity?: number;
  weight_kg?: number;
  volume_m3?: number;
  specific_duty_unit?: number;
  specific_duty_amount?: number;
  safeguard_rate?: number;
  safeguard_amount?: number;
  ice_amount?: number;
  unit_cost: number;
  fob_unit_price: number;
  ad_valorem_rate: number;
  fob_amount: number;
  freight_amount: number;
  insurance_amount: number;
  cif_amount: number;
  ad_valorem_amount: number;
  fodinfa_amount: number;
  isd_amount: number;
  local_costs_amount: number;
  iva_amount: number;
  landed_total: number;
  tariff_subheading_snapshot?: string | null;
}

export interface ImportDetail {
  id: string;
  liquidation_method?: string;
  incoterm?: string | null;
  allocation_basis?: string | null;
  has_detailed_costs?: boolean;
  specific_duty_cost?: number | string;
  safeguard_cost?: number | string;
  ice_cost?: number | string;
  liquidated_at?: string | null;
  can_reliquidate?: boolean;
  customs_declaration_number?: string | null;
  exchange_rate: number | string;
  freight_cost: number | string;
  insurance_cost: number | string;
  local_costs: number | string;
  arcsa_taxes: number | string;
  isd_applies?: boolean;
  fodinfa_rate?: number | string;
  isd_rate?: number | string;
  import_iva_rate?: number | string;
  fob_value: number | string;
  customs_taxes: number | string;
  fodinfa_cost: number | string;
  isd_cost?: number | string;
  iva_cost: number | string;
  total_cost: number | string;
  items: ImportItem[];
}

/** Arma la liquidación guardada de una importación en el formato de LiquidationSummary. */
function storedLiquidation(details: ImportDetail): Liquidation {
  const n = (v: unknown) => toNumber(v as string);
  const lines = details.items.map((item) => ({
    quantity: n(item.quantity),
    fob_unit_price: n(item.fob_unit_price),
    ad_valorem_rate: n(item.ad_valorem_rate),
    fob_amount: n(item.fob_amount),
    freight_amount: n(item.freight_amount),
    insurance_amount: n(item.insurance_amount),
    cif_amount: n(item.cif_amount),
    ad_valorem_amount: n(item.ad_valorem_amount),
    specific_duty_amount: n(item.specific_duty_amount),
    safeguard_amount: n(item.safeguard_amount),
    ice_amount: n(item.ice_amount),
    fodinfa_amount: n(item.fodinfa_amount),
    isd_amount: n(item.isd_amount),
    local_costs_amount: n(item.local_costs_amount),
    iva_amount: n(item.iva_amount),
    landed_total: n(item.landed_total),
    unit_cost: n(item.unit_cost),
  }));
  const sum = (key: keyof (typeof lines)[number]) => Math.round(lines.reduce((acc, l) => acc + l[key], 0) * 100) / 100;
  const landed = n(details.total_cost);
  const iva = n(details.iva_cost);
  return {
    params: { fodinfa_rate: n(details.fodinfa_rate), isd_rate: n(details.isd_rate), import_iva_rate: n(details.import_iva_rate) },
    basis: (details.allocation_basis ?? 'fob') as AllocationBasis,
    detailed_costs: Boolean(details.has_detailed_costs),
    lines,
    totals: {
      fob: n(details.fob_value),
      freight: n(details.freight_cost),
      insurance: n(details.insurance_cost),
      cif: sum('cif_amount'),
      ad_valorem: n(details.customs_taxes),
      specific_duty: n(details.specific_duty_cost),
      safeguard: n(details.safeguard_cost),
      ice: n(details.ice_cost),
      fodinfa: n(details.fodinfa_cost),
      isd: n(details.isd_cost),
      local_costs: sum('local_costs_amount'),
      landed_cost: landed,
      iva_credit: iva,
      cash_out: Math.round((landed + iva) * 100) / 100,
      units: lines.reduce((acc, l) => acc + l.quantity, 0),
    },
  };
}

/** Liquidación de la importación en el detalle, con reliquidación antes de recibir. */
export function ImportLiquidationPanel({ details, onChanged }: { details: ImportDetail; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const legacy = details.liquidation_method !== 'fob_prorata';
  const names = details.items.map((item) => `${item.product_name}${item.sku ? ` · ${item.sku}` : ''}`);

  return (
    <section className={styles.card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', alignItems: 'start', flexWrap: 'wrap' }}>
        <div>
          <h2 className={styles.cardTitle}>Liquidación de la importación</h2>
          <p className={styles.cardHint} style={{ marginTop: 'var(--space-1)' }}>
            {legacy
              ? 'Registrada antes de la liquidación por valor FOB: el costo se repartió por igual entre las unidades.'
              : `Costo por producto prorrateado por valor FOB${details.liquidated_at ? ` · liquidada ${formatDateTime(details.liquidated_at)}` : ''}${details.customs_declaration_number ? ` · DAI ${details.customs_declaration_number}` : ''}.`}
          </p>
        </div>
        {details.can_reliquidate ? (
          <Button variant="secondary" icon={<Calculator size={16} />} onClick={() => setEditing(true)}>
            {legacy ? 'Liquidar por valor FOB' : 'Reliquidar'}
          </Button>
        ) : (
          <Badge tone="neutral">Recibida: costo en inventario</Badge>
        )}
      </div>

      {legacy ? (
        <p className={styles.notice}>
          Costo unitario actual: {formatMoney(details.items[0]?.unit_cost ?? 0)} para todas las líneas (incluye el IVA de importación).
          {details.can_reliquidate ? ' Pulsa «Liquidar por valor FOB» e indica el precio de cada producto para corregirlo.' : ''}
        </p>
      ) : (
        <LiquidationSummary liquidation={storedLiquidation(details)} names={names} />
      )}

      {editing && <ReliquidateDialog details={details} legacy={legacy} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />}
    </section>
  );
}

function ReliquidateDialog({ details, legacy, onClose, onSaved }: { details: ImportDetail; legacy: boolean; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    customs_declaration_number: details.customs_declaration_number ?? '',
    exchange_rate: String(toNumber(details.exchange_rate as string) || 1),
    freight_cost: String(toNumber(details.freight_cost as string)),
    insurance_cost: String(toNumber(details.insurance_cost as string)),
    local_costs: String(toNumber(details.local_costs as string)),
    arcsa_taxes: String(toNumber(details.arcsa_taxes as string)),
    isd_applies: details.isd_applies !== false,
    incoterm: details.incoterm ?? 'FOB',
    allocation_basis: (details.allocation_basis ?? 'fob') as AllocationBasis,
  });
  const included = incotermIncludes(form.incoterm);
  const [items, setItems] = useState(
    details.items.map((item) => ({
      id: item.id, name: item.product_name, quantity: item.quantity, fob_unit_price: String(item.fob_unit_price || ''), ad_valorem_rate: String(item.ad_valorem_rate ?? 0),
      weight_kg: String(toNumber(item.weight_kg as number) || ''), volume_m3: String(toNumber(item.volume_m3 as number) || ''),
      specific_duty_unit: String(toNumber(item.specific_duty_unit as number) || ''), safeguard_rate: String(toNumber(item.safeguard_rate as number) || ''),
      ice_amount: String(toNumber(item.ice_amount as number) || ''),
    })),
  );
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  async function save() {
    if (items.some((item) => toNumber(item.fob_unit_price) <= 0)) {
      toast('Escribe el precio unitario de la factura de cada producto.', 'error');
      return;
    }
    setSaving(true);
    try {
      await liquidationApi.update(details.id, {
        customs_declaration_number: form.customs_declaration_number,
        exchange_rate: toNumber(form.exchange_rate) || 1,
        freight_cost: included.freight ? 0 : toNumber(form.freight_cost),
        insurance_cost: included.insurance ? 0 : toNumber(form.insurance_cost),
        local_costs: toNumber(form.local_costs),
        arcsa_taxes: toNumber(form.arcsa_taxes),
        isd_applies: form.isd_applies,
        incoterm: form.incoterm,
        allocation_basis: form.allocation_basis,
        items: items.map((item) => ({
          id: item.id, fob_unit_price: toNumber(item.fob_unit_price), ad_valorem_rate: toNumber(item.ad_valorem_rate),
          weight_kg: toNumber(item.weight_kg), volume_m3: toNumber(item.volume_m3), specific_duty_unit: toNumber(item.specific_duty_unit),
          safeguard_rate: toNumber(item.safeguard_rate), ice_amount: toNumber(item.ice_amount),
        })),
      });
      toast('Liquidación actualizada: los costos unitarios se recalcularon.', 'success');
      onSaved();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo reliquidar.', 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={legacy ? 'Liquidar por valor FOB' : 'Reliquidar importación'}
      description="Usa los valores de la declaración aduanera y de las facturas del agente. Solo es posible antes de recibir la mercadería."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Recalcular costos
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
        <div className={styles.grid}>
          <Field label="Declaración aduanera (DAI)">
            <Input value={form.customs_declaration_number} onChange={(e) => set({ customs_declaration_number: e.target.value })} />
          </Field>
          <Field label="Tipo de cambio (USD por unidad)">
            <Input inputMode="decimal" value={form.exchange_rate} onChange={(e) => set({ exchange_rate: e.target.value })} />
          </Field>
          <Field label="Incoterm">
            <Select value={form.incoterm} onChange={(e) => set({ incoterm: e.target.value })}>
              {INCOTERMS.map((i) => <option key={i.code} value={i.code}>{i.label}</option>)}
            </Select>
          </Field>
          <Field label="Flete internacional" hint={included.freight ? `Incluido en el precio (${form.incoterm}).` : undefined}>
            <Input inputMode="decimal" disabled={included.freight} value={included.freight ? '' : form.freight_cost} onChange={(e) => set({ freight_cost: e.target.value })} />
          </Field>
          <Field label="Seguro" hint={included.insurance ? `Incluido en el precio (${form.incoterm}).` : undefined}>
            <Input inputMode="decimal" disabled={included.insurance} value={included.insurance ? '' : form.insurance_cost} onChange={(e) => set({ insurance_cost: e.target.value })} />
          </Field>
          <Field label="Repartir flete y seguro" hint={ALLOCATION_BASES.find((b) => b.code === form.allocation_basis)?.hint}>
            <Select value={form.allocation_basis} onChange={(e) => set({ allocation_basis: e.target.value as AllocationBasis })}>
              {ALLOCATION_BASES.map((b) => <option key={b.code} value={b.code}>{b.label}</option>)}
            </Select>
          </Field>
          <Field label="Gastos locales estimados" hint={details.has_detailed_costs ? 'No se usa: la importación ya tiene gastos registrados.' : 'Se reemplaza al registrar los gastos reales.'}>
            <Input inputMode="decimal" disabled={Boolean(details.has_detailed_costs)} value={form.local_costs} onChange={(e) => set({ local_costs: e.target.value })} />
          </Field>
          <Field label="Permisos estimados (ARCSA, INEN…)">
            <Input inputMode="decimal" disabled={Boolean(details.has_detailed_costs)} value={form.arcsa_taxes} onChange={(e) => set({ arcsa_taxes: e.target.value })} />
          </Field>
        </div>
        <label className={styles.check}>
          <input type="checkbox" checked={form.isd_applies} onChange={(e) => set({ isd_applies: e.target.checked })} />
          El pago al proveedor sale del país (aplica ISD)
        </label>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Producto</th>
              <th className={styles.num}>Cantidad</th>
              <th>Precio unitario factura</th>
              <th>Ad valorem %</th>
              <th>Peso (kg)</th>
              <th>Volumen (m³)</th>
              <th>Específico c/u</th>
              <th>Salvaguardia %</th>
              <th>ICE (USD)</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={item.id}>
                <td>{item.name}</td>
                <td className={styles.num}>{item.quantity}</td>
                <td>
                  <Input
                    aria-label={`Precio de ${item.name}`}
                    inputMode="decimal"
                    value={item.fob_unit_price}
                    onChange={(e) => setItems((current) => current.map((it, i) => (i === index ? { ...it, fob_unit_price: e.target.value } : it)))}
                  />
                </td>
                <td>
                  <Input
                    aria-label={`Ad valorem de ${item.name}`}
                    inputMode="decimal"
                    value={item.ad_valorem_rate}
                    onChange={(e) => setItems((current) => current.map((it, i) => (i === index ? { ...it, ad_valorem_rate: e.target.value } : it)))}
                  />
                </td>
                {(['weight_kg', 'volume_m3', 'specific_duty_unit', 'safeguard_rate', 'ice_amount'] as const).map((k) => (
                  <td key={k}>
                    <Input
                      aria-label={`${k} de ${item.name}`}
                      inputMode="decimal"
                      value={item[k]}
                      onChange={(e) => setItems((current) => current.map((it, i) => (i === index ? { ...it, [k]: e.target.value } : it)))}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
