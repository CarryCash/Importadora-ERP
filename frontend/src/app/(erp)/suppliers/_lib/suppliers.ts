/* Proveedores reducidos y enfocados en Ecuador: contratos de /api/supplier-admin. */

export type SupplierType = 'national' | 'international';

export interface NationalProfile {
  taxpayer_type?: string | null;
  keeps_accounting?: boolean;
  withholding_agent?: boolean;
  special_taxpayer?: boolean;
  province?: string | null;
  city?: string | null;
  address?: string | null;
  credit_days?: number | null;
  credit_limit?: number | null;
  bank_name?: string | null;
  account_type?: string | null;
  account_holder?: string | null;
}

export interface InternationalProfile {
  advance_percent?: number | null;
  production_days?: number | null;
  transit_days?: number | null;
  freight_forwarder?: string | null;
  bank_name?: string | null;
  bank_country?: string | null;
  swift_bic?: string | null;
  account_holder?: string | null;
}

export interface SupplierRow {
  id: string;
  supplier_code: string | null;
  supplier_type: SupplierType;
  name: string;
  legal_name: string | null;
  trade_name: string | null;
  tax_id: string | null;
  country: string | null;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  supplier_status: string;
  incoterm_default: string | null;
  payment_currency: string | null;
  national_profile: NationalProfile | null;
  international_profile: InternationalProfile | null;
  products: number;
  imports: number;
  fob_total: number;
  last_import: string | null;
  purchases: number;
  last_purchase: string | null;
  has_bank: boolean;
}

export interface SupplierList {
  items: SupplierRow[];
  total: number;
  page: number;
  pageSize: number;
  alerts: { no_tax_id: number; no_contact: number; no_bank: number; pending: number; national: number; international: number };
}

export interface SupplierDetail {
  supplier: SupplierRow & { shipping_port: string | null; website: string | null; created_at: string; bank: { bank_name: string; account_holder: string; account_last_four: string | null; account_type: string | null; currency: string; country_code: string | null } | null };
  products: Array<{ id: string; product_id: string; name: string; sku: string | null; supplier_product_code: string | null; quoted_unit_cost: number | null; currency: string | null; lead_time_days: number | null; is_preferred: boolean }>;
  imports: Array<{ id: string; import_date: string | null; bl_number: string | null; status: string | null; incoterm: string | null; fob_value: number; total_cost: number | null }>;
  purchases: Array<{ id: string; receipt_number: string; invoice_number: string; invoice_date: string | null; authorization: string | null; status: string; warehouse: string | null; subtotal: number; damaged: number }>;
  totals: { imports: number; fob_total: number; landed_total: number; last_import: string | null; purchase_orders: number; purchases: number; purchases_total: number; last_purchase: string | null };
}

export const TAXPAYER: Record<string, string> = {
  sociedad: 'Sociedad',
  persona_natural: 'Persona natural',
  rimpe_emprendedor: 'RIMPE emprendedor',
  rimpe_negocio_popular: 'RIMPE negocio popular',
};

export const STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  active: { label: 'Activo', tone: 'success' },
  draft: { label: 'Por activar', tone: 'warning' },
  suspended: { label: 'Suspendido', tone: 'danger' },
  blocked: { label: 'Bloqueado', tone: 'danger' },
  archived: { label: 'Archivado', tone: 'neutral' },
};

export const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];
export const CURRENCIES = ['USD', 'EUR', 'CNY', 'GBP', 'JPY', 'COP', 'PEN', 'MXN', 'BRL'];
export const PROVINCES = [
  'Azuay', 'Bolívar', 'Cañar', 'Carchi', 'Chimborazo', 'Cotopaxi', 'El Oro', 'Esmeraldas', 'Galápagos', 'Guayas', 'Imbabura', 'Loja', 'Los Ríos', 'Manabí',
  'Morona Santiago', 'Napo', 'Orellana', 'Pastaza', 'Pichincha', 'Santa Elena', 'Santo Domingo de los Tsáchilas', 'Sucumbíos', 'Tungurahua', 'Zamora Chinchipe',
];
export const BANKS_EC = [
  'Banco Pichincha', 'Banco Guayaquil', 'Banco del Pacífico', 'Produbanco', 'Banco Internacional', 'Banco Bolivariano', 'Banco del Austro', 'Banco de Machala',
  'Banco General Rumiñahui', 'Banco de Loja', 'Banco Solidario', 'Banco ProCredit', 'Banco Diners Club', 'BanEcuador', 'Cooperativa JEP', 'Cooperativa Jardín Azuayo',
];

/** Valida RUC ecuatoriano (13 dígitos, termina en 001, dígito verificador del SRI). */
export function validRuc(value: string) {
  const v = value.replace(/\D/g, '');
  if (v.length !== 13 || !v.endsWith('001')) return false;
  const province = Number(v.slice(0, 2));
  const third = Number(v[2]);
  if (province < 1 || province > 24) return false;
  if (third < 6) {
    const sum = [2, 1, 2, 1, 2, 1, 2, 1, 2].reduce((t, c, i) => {
      let d = Number(v[i]) * c;
      if (d >= 10) d -= 9;
      return t + d;
    }, 0);
    return (10 - (sum % 10)) % 10 === Number(v[9]);
  }
  const weights = third === 6 ? [3, 2, 7, 6, 5, 4, 3, 2] : third === 9 ? [4, 3, 2, 7, 6, 5, 4, 3, 2] : null;
  if (!weights) return false;
  const sum = weights.reduce((t, w, i) => t + Number(v[i]) * w, 0);
  return (11 - (sum % 11)) % 11 === Number(v[third === 6 ? 8 : 9]);
}

/** Tipo de contribuyente que se deduce del tercer dígito del RUC. */
export function taxpayerFromRuc(ruc: string) {
  const third = ruc.replace(/\D/g, '')[2];
  return third === '9' || third === '6' ? 'sociedad' : 'persona_natural';
}

/**
 * Nota referencial sobre retenciones al comprarle a este proveedor (la decide el contador
 * según el concepto y la condición de la empresa compradora).
 */
export function retentionNote(p: NationalProfile) {
  if (p.taxpayer_type === 'rimpe_negocio_popular') return 'RIMPE negocio popular: emite notas de venta sin IVA; por lo general no se le retiene IVA ni renta.';
  if (p.special_taxpayer) return 'Contribuyente especial: por regla general no se le retiene IVA (salvo que la empresa también sea contribuyente especial).';
  if (p.taxpayer_type === 'rimpe_emprendedor') return 'RIMPE emprendedor: retención de renta del 1 %; la retención de IVA depende de la condición de la empresa compradora.';
  if (p.taxpayer_type === 'persona_natural' && !p.keeps_accounting) return 'Persona natural no obligada a llevar contabilidad: las retenciones de IVA suelen ser mayores (bienes 30 %, servicios 70 %).';
  return 'La retención de renta depende del concepto de la compra y la de IVA de la condición de la empresa compradora.';
}
