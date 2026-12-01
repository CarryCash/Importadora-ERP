/* Inventario reorganizado: contratos de /api/inventory-admin y utilidades comunes. */

export interface Overview {
  value: number;
  units: number;
  with_stock: number;
  out_of_stock: number;
  low: number;
  expiring: number;
  expired: number;
  in_transit: number;
}

export interface Warehouse {
  id: string;
  name: string;
  code: string;
  operating_type: string | null;
  branch: string | null;
  default_location_id: string | null;
}

export interface StockRow {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  min_stock: number | null;
  net: number;
  available: number;
  in_transit: number;
  blocked: number;
  value: number;
  unit_cost: number | null;
  next_expiry: string | null;
  by_warehouse: Array<{ warehouse: string; code: string; quantity: number; status: string; type: string | null }>;
  photo_id: string | null;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReorderRow {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  min_stock: number;
  available: number;
  in_transit: number;
  sold: number;
  daily: number;
  cover: number | null;
  lead_days: number;
  lead_assumed: boolean;
  reorder_point: number;
  need: number;
  suggested: number;
  supplier: string | null;
  quoted_unit_cost: number | null;
  currency: string | null;
  minimum_order_quantity: number | null;
  estimated_cost: number | null;
}

export interface KardexRow {
  id: string;
  at: string;
  movement_type: string;
  quantity_change: number;
  notes: string | null;
  product_id: string;
  product: string;
  sku: string | null;
  warehouse: string | null;
  batch_number: string;
  unit_cost: number;
  value: number;
  actor: string | null;
}

export interface Lot {
  inventory_id: string;
  warehouse_id: string;
  warehouse: string;
  operating_type: string | null;
  batch_id: string;
  batch_number: string;
  stock_status: string;
  quantity: number;
  unit_cost: number | null;
  expiration_date: string | null;
}

export const WAREHOUSE_TYPE: Record<string, string> = {
  principal: 'Principal',
  secundaria: 'Secundaria',
  distribucion: 'Distribución',
  temporal: 'Temporal',
  transito: 'En tránsito',
  cuarentena: 'Cuarentena',
  danada: 'Dañados',
  devoluciones: 'Devoluciones',
};

export const MOVEMENT: Record<string, string> = {
  sale: 'Venta',
  return: 'Devolución',
  adjustment: 'Ajuste',
  purchase: 'Ingreso por compra',
  write_off: 'Baja',
  sample: 'Muestra',
};

/** Etiqueta legible del movimiento: el tipo y, si aplica, lo que dicen sus notas (saldo inicial, conteo…). */
export function movementLabel(type: string, notes: string | null) {
  if (notes?.startsWith('Saldo inicial')) return 'Saldo inicial';
  if (notes?.startsWith('Conteo físico')) return 'Conteo físico';
  if (notes?.startsWith('Ajuste: sobrante')) return 'Ajuste (sobrante)';
  if (notes?.startsWith('Ajuste: faltante')) return 'Ajuste (faltante)';
  return MOVEMENT[type] ?? type;
}

/** Descarga un Excel con una o varias hojas. */
export async function downloadXlsx(fileName: string, sheets: Array<{ name: string; rows: Array<Array<string | number | null>> }>) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    ws['!cols'] = (sheet.rows[0] ?? []).map((h) => ({ wch: Math.max(12, String(h ?? '').length + 4) }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
  }
  XLSX.writeFile(wb, fileName);
}

/** Fecha local de hoy (AAAA-MM-DD) en Ecuador. */
export function todayEc() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
