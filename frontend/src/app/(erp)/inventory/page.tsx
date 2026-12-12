'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Boxes, PackagePlus } from 'lucide-react';
import { Button, PageHeader, Tabs } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import type { Overview, Warehouse } from './_lib/inventory';
import { StockTab } from './_lib/StockTab';
import { ReorderTab } from './_lib/ReorderTab';
import { AdjustTab } from './_lib/AdjustTab';
import { CountTab } from './_lib/CountTab';
import { KardexTab } from './_lib/KardexTab';
import { ValuationTab } from './_lib/ValuationTab';
import styles from './_lib/inventory.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Inventario (reorganizado el 2026-12-01): existencias, reposición, ajustes, conteo físico,
 * kardex y valoración. Bodegas, ubicaciones y transferencias están en el módulo Bodega; el
 * detalle de cada producto, en su ficha. Lee el mismo stock que el POS, Recepción y Ventas.
 */

type TabId = 'stock' | 'reorder' | 'adjust' | 'count' | 'kardex' | 'valuation';

export default function InventoryPage() {
  return (
    <Suspense fallback={null}>
      <InventoryView />
    </Suspense>
  );
}

function InventoryView() {
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canAdjust = isAdmin || Boolean(user?.permissions?.includes('inventory.adjust'));
  // Enlace del buscador (D66): /inventory?tab=reorder|adjust|count|kardex|valuation.
  const askedTab = useSearchParams().get('tab') as TabId | null;
  const knownTabs: string[] = ['stock', 'reorder', 'adjust', 'count', 'kardex', 'valuation'];
  const [tab, setTab] = useState<TabId>(askedTab && knownTabs.includes(askedTab) ? askedTab : 'stock');
  useOnChange(askedTab, (t) => {
    if (t && knownTabs.includes(t)) setTab(t);
  });
  const [stockState, setStockState] = useState('');
  const overview = useApiQuery<Overview>('/api/inventory-admin/overview', { staleTime: 0 });
  const warehouses = useApiQuery<Warehouse[]>('/api/inventory-admin/warehouses');
  const o = overview.data;
  const refreshAll = () => void overview.refresh();

  const kpi = (label: string, value: string, hint: string, tone: string, onClick?: () => void) => (
    <button type="button" className={`${styles.kpi} ${styles[`tone_${tone}`] ?? ''}`} onClick={onClick} disabled={!onClick}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{hint}</small>
    </button>
  );
  const goStock = (state: string) => {
    setStockState(state);
    setTab('stock');
  };

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Gestión empresarial"
        title="Inventario"
        description="Cuánto hay, dónde está, cuánto vale y qué hay que pedir. Bodegas, ubicaciones y transferencias se manejan en Bodega."
        actions={canAdjust && <Button icon={<PackagePlus size={16} />} onClick={() => router.push('/inventory/opening')}>Cargar saldo inicial</Button>}
      />

      <section className={styles.kpis} aria-label="Resumen del inventario">
        {kpi('Valor del inventario', o ? formatMoney(o.value) : '—', o ? `${formatNumber(o.units)} unidades a costo` : 'Calculando…', 'neutral', () => setTab('valuation'))}
        {kpi('Productos con stock', o ? formatNumber(o.with_stock) : '—', o?.in_transit ? `${formatNumber(o.in_transit)} u. en tránsito` : 'Disponibles para vender', 'success', () => goStock('with_stock'))}
        {kpi('Agotados', o ? formatNumber(o.out_of_stock) : '—', 'Sin unidades disponibles', o?.out_of_stock ? 'danger' : 'neutral', () => goStock('out'))}
        {kpi('Bajo el mínimo', o ? formatNumber(o.low) : '—', 'Conviene reponer', o?.low ? 'warning' : 'neutral', () => setTab('reorder'))}
        {kpi('Por vencer (60 días)', o ? formatNumber(o.expiring) : '—', o?.expired ? `${formatNumber(o.expired)} con lotes vencidos` : 'Lotes con fecha de vencimiento', o?.expiring || o?.expired ? 'warning' : 'neutral', () => goStock('expiring'))}
      </section>

      {o && o.with_stock === 0 && o.units === 0 && (
        <div className={styles.empty}>
          <Boxes size={28} aria-hidden="true" />
          <div>
            <strong>Todavía no hay stock registrado.</strong>
            <p>Registra lo que ya tienes en bodega con «Cargar saldo inicial» (a mano o desde Excel). Lo que llegue por importaciones entra desde Bodega → Recepción.</p>
          </div>
          {canAdjust && <Button variant="secondary" onClick={() => router.push('/inventory/opening')}>Cargar saldo inicial</Button>}
        </div>
      )}

      <Tabs
        value={tab}
        onChange={(t) => setTab(t as TabId)}
        label="Secciones del inventario"
        items={[
          { id: 'stock', label: 'Existencias' },
          { id: 'reorder', label: `Reposición${o?.low ? ` (${o.low})` : ''}` },
          { id: 'adjust', label: 'Ajustes' },
          { id: 'count', label: 'Conteo físico' },
          { id: 'kardex', label: 'Kardex' },
          { id: 'valuation', label: 'Valoración' },
        ]}
      >
        {tab === 'stock' && <StockTab key={stockState} initialState={stockState} warehouses={warehouses.data ?? []} />}
        {tab === 'reorder' && <ReorderTab />}
        {tab === 'adjust' && <AdjustTab canAdjust={canAdjust} onChanged={refreshAll} />}
        {tab === 'count' && <CountTab canAdjust={canAdjust} warehouses={warehouses.data ?? []} onChanged={refreshAll} />}
        {tab === 'kardex' && <KardexTab warehouses={warehouses.data ?? []} />}
        {tab === 'valuation' && <ValuationTab />}
      </Tabs>
    </main>
  );
}
