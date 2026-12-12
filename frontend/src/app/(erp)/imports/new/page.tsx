'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { Button, Field, Input, PageHeader, Select, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { ALLOCATION_BASES, INCOTERMS, incotermIncludes, liquidationApi, toNumber, type AllocationBasis, type Liquidation, type LiquidationRequest } from '../_lib/liquidation';
import { LiquidationSummary } from '../_lib/LiquidationSummary';
import styles from '../_lib/imports.module.css';

/*
 * Nueva importación con liquidación ecuatoriana en vivo: el costo unitario de cada producto
 * se calcula en el backend (POST /api/imports/liquidation/preview), con las tasas vigentes.
 */

interface Supplier {
  id: string;
  name: string;
  supplier_type?: string;
  country?: string;
  incoterm_default?: string | null;
}

interface Product {
  id: string;
  name: string;
  sku?: string;
  ad_valorem_rate?: number | string;
  tariff_code?: string | null;
  has_expiry?: boolean;
}

interface Line {
  key: string;
  product_id: string;
  quantity: string;
  fob_unit_price: string;
  ad_valorem_rate: string;
  batch_number: string;
  expiration_date: string;
  weight_kg: string;
  volume_m3: string;
  specific_duty_unit: string;
  safeguard_rate: string;
  ice_amount: string;
}

const listOf = <T,>(data: unknown): T[] =>
  Array.isArray(data) ? (data as T[]) : Array.isArray((data as { data?: unknown })?.data) ? ((data as { data: T[] }).data) : Array.isArray((data as { items?: unknown })?.items) ? ((data as { items: T[] }).items) : [];

const today = () => new Date().toISOString().slice(0, 10);
const newLine = (): Line => ({
  key: crypto.randomUUID(),
  product_id: '',
  quantity: '',
  fob_unit_price: '',
  ad_valorem_rate: '0',
  batch_number: '',
  expiration_date: '',
  weight_kg: '',
  volume_m3: '',
  specific_duty_unit: '',
  safeguard_rate: '',
  ice_amount: '',
});

/** Peso, volumen y tributos extra de una línea, como números. */
const lineExtras = (line: Line) => ({
  weight_kg: toNumber(line.weight_kg),
  volume_m3: toNumber(line.volume_m3),
  specific_duty_unit: toNumber(line.specific_duty_unit),
  safeguard_rate: toNumber(line.safeguard_rate),
  ice_amount: toNumber(line.ice_amount),
});

export default function NewImportPage() {
  const router = useRouter();
  const { toast } = useFeedback();
  // Solo proveedores del exterior activos: los suspendidos o archivados no reciben importaciones nuevas.
  const suppliersQuery = useApiQuery<unknown>('/api/supplier-admin/suppliers?type=international&status=active&pageSize=100');
  const productsQuery = useApiQuery<unknown>('/api/products');
  const suppliers = listOf<Supplier>(suppliersQuery.data);
  const products = listOf<Product>(productsQuery.data);

  const [header, setHeader] = useState({
    supplier_id: '',
    supplier_invoice_number: '',
    incoterm: 'FOB',
    country: '',
    courier: '',
    bl_number: '',
    tracking_number: '',
    import_date: today(),
    estimated_arrival: '',
    customs_declaration_number: '',
    currency: 'USD',
    exchange_rate: '1',
    freight_cost: '',
    insurance_cost: '',
    local_costs: '',
    arcsa_taxes: '',
    isd_applies: true,
    allocation_basis: 'fob' as AllocationBasis,
  });
  // Peso, volumen y tributos menos comunes (arancel específico, salvaguardia, ICE): se muestran a pedido.
  const [showMore, setShowMore] = useState(false);
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [liquidation, setLiquidation] = useState<Liquidation | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const set = (patch: Partial<typeof header>) => setHeader((current) => ({ ...current, ...patch }));
  const setLine = (key: string, patch: Partial<Line>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const incoterm = INCOTERMS.find((i) => i.code === header.incoterm);
  const included = incotermIncludes(header.incoterm);
  const basis = ALLOCATION_BASES.find((b) => b.code === header.allocation_basis);
  const validLines = lines.filter((line) => line.product_id && toNumber(line.quantity) > 0);

  const request: LiquidationRequest = {
    import_date: header.import_date,
    incoterm: header.incoterm,
    allocation_basis: header.allocation_basis,
    exchange_rate: header.currency === 'USD' ? 1 : toNumber(header.exchange_rate) || 1,
    freight_cost: included.freight ? 0 : toNumber(header.freight_cost),
    insurance_cost: included.insurance ? 0 : toNumber(header.insurance_cost),
    local_costs: toNumber(header.local_costs),
    arcsa_taxes: toNumber(header.arcsa_taxes),
    isd_applies: header.isd_applies,
    items: validLines.map((line) => ({
      quantity: Math.round(toNumber(line.quantity)),
      fob_unit_price: toNumber(line.fob_unit_price),
      ad_valorem_rate: toNumber(line.ad_valorem_rate),
      ...lineExtras(line),
    })),
  };
  // Clave estable: el efecto solo se dispara cuando cambian los datos que afectan al cálculo.
  const requestKey = JSON.stringify(request);

  // Liquidación en vivo (el cálculo vive en el backend; aquí solo se muestra).
  useEffect(() => {
    const body = JSON.parse(requestKey) as LiquidationRequest;
    if (!body.items.length) return;
    const timer = setTimeout(async () => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      try {
        setLiquidation(await liquidationApi.preview(body, controller.signal));
        setPreviewError(null);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setPreviewError(error instanceof ApiError ? error.message : 'No se pudo calcular la liquidación.');
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [requestKey]);

  const showLiquidation = request.items.length > 0 && liquidation && liquidation.lines.length === request.items.length;
  const lineNames = validLines.map((line) => products.find((p) => p.id === line.product_id)?.name ?? '');

  async function save() {
    if (!header.supplier_id) return toast('Elige el proveedor.', 'error');
    for (const [index, line] of lines.entries()) {
      const n = index + 1;
      if (!line.product_id) return toast(`Línea ${n}: elige el producto.`, 'error');
      if (!Number.isInteger(toNumber(line.quantity)) || toNumber(line.quantity) <= 0) return toast(`Línea ${n}: la cantidad debe ser un entero mayor que cero.`, 'error');
      if (toNumber(line.fob_unit_price) <= 0) return toast(`Línea ${n}: escribe el precio unitario de la factura.`, 'error');
    }
    setSaving(true);
    try {
      const created = await api.post<{ id: string }>('/api/imports', {
        ...request,
        supplier_id: header.supplier_id,
        supplier_invoice_number: header.supplier_invoice_number,
        incoterm: header.incoterm,
        country: header.country,
        courier: header.courier,
        bl_number: header.bl_number,
        tracking_number: header.tracking_number,
        estimated_arrival: header.estimated_arrival,
        customs_declaration_number: header.customs_declaration_number,
        status: 'IN_TRANSIT',
        items: lines.map((line) => ({
          product_id: line.product_id,
          quantity: Math.round(toNumber(line.quantity)),
          fob_unit_price: toNumber(line.fob_unit_price),
          ad_valorem_rate: toNumber(line.ad_valorem_rate),
          ...lineExtras(line),
          // Lote y vencimiento son opcionales aquí (se pueden poner al recibir) y solo si el producto vence (D45).
          batch_number: line.batch_number.trim() || undefined,
          expiration_date: products.find((p) => p.id === line.product_id)?.has_expiry ? line.expiration_date || undefined : undefined,
          warehouse_location: 'Central',
        })),
      });
      toast('Importación registrada con su liquidación. Recíbela desde Bodega → Recepción cuando llegue.', 'success');
      router.push(created?.id ? `/imports/${created.id}` : '/imports');
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo guardar la importación.', 'error');
      setSaving(false);
    }
  }

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Importaciones"
        title="Nueva importación"
        description="Registra el embarque y su liquidación: el costo unitario de cada producto queda listo para el inventario."
        actions={
          <Button variant="ghost" icon={<ArrowLeft size={16} />} onClick={() => router.push('/imports')}>
            Volver
          </Button>
        }
      />

      <section className={styles.card}>
        <h2 className={styles.cardTitle}>1. Proveedor y embarque</h2>
        <div className={styles.grid}>
          <Field label="Proveedor del exterior" required>
            {suppliersQuery.loading ? (
              <Skeleton height={38} />
            ) : (
              <Select
                value={header.supplier_id}
                onChange={(e) => {
                  const supplier = suppliers.find((s) => s.id === e.target.value);
                  set({
                    supplier_id: e.target.value,
                    country: header.country || supplier?.country || '',
                    ...(supplier?.incoterm_default && INCOTERMS.some((i) => i.code === supplier.incoterm_default) ? { incoterm: supplier.incoterm_default } : {}),
                  });
                }}
              >
                <option value="">Elige…</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="N.º de factura del proveedor">
            <Input value={header.supplier_invoice_number} onChange={(e) => set({ supplier_invoice_number: e.target.value })} />
          </Field>
          <Field label="Incoterm" hint={incoterm?.hint}>
            <Select value={header.incoterm} onChange={(e) => set({ incoterm: e.target.value })}>
              {INCOTERMS.map((i) => (
                <option key={i.code} value={i.code}>
                  {i.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="País de origen">
            <Input value={header.country} onChange={(e) => set({ country: e.target.value })} placeholder="China, EE. UU.…" />
          </Field>
          <Field label="Naviera / courier">
            <Input value={header.courier} onChange={(e) => set({ courier: e.target.value })} />
          </Field>
          <Field label="BL / AWB">
            <Input value={header.bl_number} onChange={(e) => set({ bl_number: e.target.value })} />
          </Field>
          <Field label="Contenedor / tracking">
            <Input value={header.tracking_number} onChange={(e) => set({ tracking_number: e.target.value })} />
          </Field>
          <Field label="Fecha de embarque">
            <Input type="date" value={header.import_date} onChange={(e) => set({ import_date: e.target.value })} />
          </Field>
          <Field label="Llegada estimada (ETA)">
            <Input type="date" value={header.estimated_arrival} onChange={(e) => set({ estimated_arrival: e.target.value })} />
          </Field>
          <Field label="Declaración aduanera (DAI)" hint="Si ya la tienes; también se puede poner al reliquidar.">
            <Input value={header.customs_declaration_number} onChange={(e) => set({ customs_declaration_number: e.target.value })} placeholder="028-2026-10-00012345" />
          </Field>
        </div>
      </section>

      <section className={styles.card}>
        <h2 className={styles.cardTitle}>2. Productos de la factura</h2>
        <p className={styles.cardHint}>
          Precio unitario tal como figura en la factura del proveedor. La tarifa ad valorem es la de la partida arancelaria del producto
          (consúltala en el arancel del SENAE o con tu agente de aduana).
        </p>
        <div className={styles.lines}>
          {lines.map((line, index) => (
            <div key={line.key} className={styles.lineRow}>
              <Field label={`Producto ${index + 1}`}>
                <Select
                  value={line.product_id}
                  onChange={(e) => {
                    // El ad valorem habitual de la subpartida del producto se propone solo (se puede cambiar).
                    const chosen = products.find((p) => p.id === e.target.value);
                    setLine(line.key, { product_id: e.target.value, ...(chosen?.ad_valorem_rate !== undefined ? { ad_valorem_rate: String(Number(chosen.ad_valorem_rate) || 0) } : {}) });
                  }}
                >
                  <option value="">Elige…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.sku ? ` · ${p.sku}` : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Cantidad">
                <Input inputMode="numeric" value={line.quantity} onChange={(e) => setLine(line.key, { quantity: e.target.value.replace(/[^\d]/g, '') })} />
              </Field>
              <Field label={`Precio unit. (${header.currency})`}>
                <Input inputMode="decimal" value={line.fob_unit_price} onChange={(e) => setLine(line.key, { fob_unit_price: e.target.value })} />
              </Field>
              <Field label="Ad valorem %">
                <Input inputMode="decimal" value={line.ad_valorem_rate} onChange={(e) => setLine(line.key, { ad_valorem_rate: e.target.value })} />
              </Field>
              {products.find((p) => p.id === line.product_id)?.has_expiry && (
                <>
                  <Field label="Lote (opcional)">
                    <Input value={line.batch_number} onChange={(e) => setLine(line.key, { batch_number: e.target.value })} />
                  </Field>
                  <Field label="Vencimiento (opcional)" hint="Si aún no lo sabes, se pide al recibir.">
                    <Input type="date" value={line.expiration_date} onChange={(e) => setLine(line.key, { expiration_date: e.target.value })} />
                  </Field>
                </>
              )}
              {showMore && (
                <>
                  <Field label="Peso total (kg)">
                    <Input inputMode="decimal" value={line.weight_kg} onChange={(e) => setLine(line.key, { weight_kg: e.target.value })} />
                  </Field>
                  <Field label="Volumen total (m³)">
                    <Input inputMode="decimal" value={line.volume_m3} onChange={(e) => setLine(line.key, { volume_m3: e.target.value })} />
                  </Field>
                  <Field label="Arancel específico (USD c/u)">
                    <Input inputMode="decimal" value={line.specific_duty_unit} onChange={(e) => setLine(line.key, { specific_duty_unit: e.target.value })} />
                  </Field>
                  <Field label="Salvaguardia %">
                    <Input inputMode="decimal" value={line.safeguard_rate} onChange={(e) => setLine(line.key, { safeguard_rate: e.target.value })} />
                  </Field>
                  <Field label="ICE de la línea (USD)">
                    <Input inputMode="decimal" value={line.ice_amount} onChange={(e) => setLine(line.key, { ice_amount: e.target.value })} />
                  </Field>
                </>
              )}
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Quitar producto ${index + 1}`}
                icon={<Trash2 size={16} />}
                disabled={lines.length === 1}
                onClick={() => setLines((current) => current.filter((l) => l.key !== line.key))}
              />
            </div>
          ))}
        </div>
        <div>
          <Button variant="secondary" icon={<Plus size={16} />} onClick={() => setLines((current) => [...current, newLine()])}>
            Agregar producto
          </Button>
          <label className={styles.check}>
            <input type="checkbox" checked={showMore} onChange={(e) => setShowMore(e.target.checked)} />
            Peso, volumen y otros tributos (arancel específico, salvaguardia, ICE)
          </label>
        </div>
      </section>

      <section className={styles.card}>
        <h2 className={styles.cardTitle}>3. Costos del embarque</h2>
        <p className={styles.cardHint}>
          El flete y el seguro se reparten según el criterio que elijas. Los gastos locales son un estimado: cuando lleguen las facturas
          del agente, del almacenaje o del transporte, regístralas en la importación (pestaña Gastos) y reemplazan al estimado.
        </p>
        <div className={styles.grid}>
          <Field label="Moneda de la factura">
            <Select value={header.currency} onChange={(e) => set({ currency: e.target.value, exchange_rate: e.target.value === 'USD' ? '1' : header.exchange_rate })}>
              <option value="USD">USD (dólar)</option>
              <option value="EUR">EUR (euro)</option>
              <option value="CNY">CNY (yuan)</option>
              <option value="OTRA">Otra</option>
            </Select>
          </Field>
          {header.currency !== 'USD' && (
            <Field label={`USD por 1 ${header.currency}`} hint="Tipo de cambio del día del pago.">
              <Input inputMode="decimal" value={header.exchange_rate} onChange={(e) => set({ exchange_rate: e.target.value })} />
            </Field>
          )}
          <Field label="Flete internacional (USD)" hint={included.freight ? `Incluido en el precio (${header.incoterm}).` : undefined}>
            <Input inputMode="decimal" disabled={included.freight} value={included.freight ? '' : header.freight_cost} onChange={(e) => set({ freight_cost: e.target.value })} />
          </Field>
          <Field label="Seguro (USD)" hint={included.insurance ? `Incluido en el precio (${header.incoterm}).` : undefined}>
            <Input inputMode="decimal" disabled={included.insurance} value={included.insurance ? '' : header.insurance_cost} onChange={(e) => set({ insurance_cost: e.target.value })} />
          </Field>
          <Field label="Repartir flete y seguro" hint={basis?.hint}>
            <Select value={header.allocation_basis} onChange={(e) => { set({ allocation_basis: e.target.value as AllocationBasis }); if (e.target.value === 'weight' || e.target.value === 'volume') setShowMore(true); }}>
              {ALLOCATION_BASES.map((b) => <option key={b.code} value={b.code}>{b.label}</option>)}
            </Select>
          </Field>
          <Field label="Gastos locales estimados (USD)" hint="Agente de aduana, transporte interno, bodegaje, demoraje.">
            <Input inputMode="decimal" value={header.local_costs} onChange={(e) => set({ local_costs: e.target.value })} />
          </Field>
          <Field label="Permisos (USD)" hint="ARCSA, INEN, Agrocalidad u otros de control previo.">
            <Input inputMode="decimal" value={header.arcsa_taxes} onChange={(e) => set({ arcsa_taxes: e.target.value })} />
          </Field>
        </div>
        <label className={styles.check}>
          <input type="checkbox" checked={header.isd_applies} onChange={(e) => set({ isd_applies: e.target.checked })} />
          El pago al proveedor sale del país (aplica ISD
          {liquidation ? ` del ${liquidation.params.isd_rate} %` : ''})
        </label>
      </section>

      <section className={styles.card}>
        <h2 className={styles.cardTitle}>4. Liquidación</h2>
        {!request.items.length && <p className={styles.cardHint}>Agrega productos con cantidad para ver el costo de cada uno.</p>}
        {previewError && <p className={styles.error}>{previewError}</p>}
        {showLiquidation && <LiquidationSummary liquidation={liquidation} names={lineNames} />}
      </section>

      <div className={styles.actions}>
        <Button variant="secondary" onClick={() => router.push('/imports')} disabled={saving}>
          Cancelar
        </Button>
        <Button onClick={() => void save()} loading={saving}>
          Registrar importación
        </Button>
      </div>
    </main>
  );
}
