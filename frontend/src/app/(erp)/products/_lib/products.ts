import { api } from '@/lib/api/client';

/* Productos enfocados en Ecuador: contratos de /api/product-admin. */

export interface IvaTariff {
  code: string;
  name: string;
  rate: number;
  is_active: boolean;
  source: string | null;
}

export interface ProductRow {
  id: string;
  name: string;
  commercial_name: string | null;
  sku: string | null;
  barcode: string | null;
  category_id: string | null;
  category_name: string | null;
  iva_code: string | null;
  iva_rate: number;
  iva_name: string | null;
  iva_active: boolean;
  tariff_code: string | null;
  ad_valorem_rate: number;
  sale_price: number;
  cost_price: number | null;
  last_cost: number | null;
  min_stock: number | null;
  available: number;
  pvp: number;
  margin_percent: number | null;
  is_active: boolean;
  archived_at: string | null;
  photo_id?: string | null;
}

export interface ProductList {
  items: ProductRow[];
  total: number;
  page: number;
  pageSize: number;
  alerts: { no_price: number; iva_invalid: number; no_barcode: number; no_tariff: number };
}

export interface Category {
  id: string;
  name: string;
  target_margin_percent?: number | string | null;
}

export const productApi = {
  create: (body: Record<string, unknown>) => api.post<{ id: string }>('/api/product-admin/products', body),
  update: (id: string, body: Record<string, unknown>) => api.patch<{ id: string }>(`/api/product-admin/products/${id}`, body),
  bulkPrice: (body: Record<string, unknown>) => api.post<{ updated: number; skipped: number }>('/api/product-admin/bulk-price', body),
  bulkIva: (body: Record<string, unknown>) => api.post<{ updated: number }>('/api/product-admin/bulk-iva', body),
};

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const toNum = (v: string) => {
  const n = Number(String(v).replace(',', '.'));
  return v.trim() === '' || !Number.isFinite(n) ? NaN : n;
};
/** Precio sin IVA para lograr un margen (sobre el precio) dado un costo: costo / (1 − margen). */
export const priceForMargin = (cost: number, marginPercent: number) => r2(cost / (1 - marginPercent / 100));
