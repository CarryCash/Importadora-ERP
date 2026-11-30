import { api } from '@/lib/api/client';

/* Contratos de la liquidación de importación (backend/src/imports/import-liquidation.ts). */

export interface LiquidationParams {
  fodinfa_rate: number;
  isd_rate: number;
  import_iva_rate: number;
}

export interface LiquidationLine {
  quantity: number;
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
  unit_cost: number;
  cost_factor_percent?: number;
}

export interface LiquidationTotals {
  fob: number;
  freight: number;
  insurance: number;
  cif: number;
  ad_valorem: number;
  fodinfa: number;
  isd: number;
  local_costs: number;
  landed_cost: number;
  iva_credit: number;
  cash_out: number;
  units: number;
}

export interface Liquidation {
  params: LiquidationParams;
  lines: LiquidationLine[];
  totals: LiquidationTotals;
}

export interface LiquidationRequest {
  import_date?: string;
  exchange_rate: number;
  freight_cost: number;
  insurance_cost: number;
  local_costs: number;
  arcsa_taxes: number;
  isd_applies: boolean;
  items: Array<{ quantity: number; fob_unit_price: number; ad_valorem_rate: number }>;
}

export const liquidationApi = {
  preview: (body: LiquidationRequest, signal?: AbortSignal) =>
    api.post<Liquidation>('/api/imports/liquidation/preview', body, { signal }),
  update: (id: string, body: Partial<Omit<LiquidationRequest, 'items'>> & { items?: Array<{ id: string; fob_unit_price: number; ad_valorem_rate: number }>; customs_declaration_number?: string }) =>
    api.put(`/api/imports/${id}/liquidation`, body),
};

export const INCOTERMS: Array<{ code: string; label: string; hint: string }> = [
  { code: 'FOB', label: 'FOB · Libre a bordo', hint: 'El precio no incluye flete ni seguro: regístralos abajo.' },
  { code: 'EXW', label: 'EXW · En fábrica', hint: 'Suma al flete el transporte hasta el puerto de origen.' },
  { code: 'FCA', label: 'FCA · Franco transportista', hint: 'El precio llega hasta el transportista: flete y seguro aparte.' },
  { code: 'CFR', label: 'CFR · Costo y flete', hint: 'El precio ya incluye el flete: deja el flete en 0 y registra el seguro.' },
  { code: 'CIF', label: 'CIF · Costo, seguro y flete', hint: 'El precio ya incluye flete y seguro: déjalos en 0.' },
  { code: 'DAP', label: 'DAP · Entregado en lugar', hint: 'El proveedor paga el transporte; los tributos de importación los pagas tú.' },
  { code: 'DDP', label: 'DDP · Entregado con derechos pagados', hint: 'El proveedor paga tributos: ad valorem 0 y sin ISD si no hay pago al exterior.' },
];

export const toNumber = (value: string | number | null | undefined) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : 0;
};
