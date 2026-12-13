import { validateEcuadorianID } from '@/lib/ecuador-id-validator';
import { ecuadorData } from '@/lib/ecuador-data';

/* Cartera de clientes enfocada en Ecuador: tipos, catálogos y validaciones compartidas. */

export type IdentificationType = 'CEDULA' | 'RUC' | 'PASAPORTE' | 'OTHER';
export type SriRegime = 'GENERAL' | 'RIMPE_EMPRENDEDOR' | 'RIMPE_NEGOCIO_POPULAR';

export interface Customer {
  id: string;
  code: string;
  name: string;
  trade_name: string | null;
  business_name: string | null;
  legal_representative: string | null;
  party_type: 'natural' | 'legal';
  identification_type: IdentificationType;
  identification_number: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  province: string | null;
  city: string | null;
  customer_type: string | null;
  sri_regime: SriRegime | string | null;
  special_taxpayer: boolean;
  special_taxpayer_resolution: string | null;
  withholding_agent: boolean;
  accounting_required: boolean;
  price_list_id: string | null;
  credit_limit: number | string;
  payment_terms: number;
  special_notes: string | null;
  is_active: boolean;
  anonymized_at?: string | null;
  balance: number | string;
  overdue_count?: number;
  last_order_date: string | null;
  created_at: string;
}

export interface CustomerDetail extends Customer {
  overdue_balance?: number | string;
  contacts: Array<{ id: string; full_name: string; job_title: string | null; phone: string | null; email: string | null; is_primary: boolean }>;
  addresses: Array<{ id: string; address_type: string; label: string | null; province: string | null; canton: string | null; city: string | null; street: string | null; reference: string | null; is_billing_default: boolean; is_delivery_default: boolean }>;
  credit_requests: Array<{ id: string; status: string; previous_limit: number | string; requested_limit: number | string; previous_terms: number; requested_terms: number; reason: string; requested_at: string; review_note: string | null }>;
  credit_history: Array<{ id: string; previous_limit: number | string; new_limit: number | string; previous_terms: number; new_terms: number; reason: string | null; created_at: string }>;
  sales: Array<{ id: string; sale_number: string; sale_date: string; status: string; payment_status: string; total_amount: number | string }>;
}

export interface CustomerList {
  items: Customer[];
  total: number;
  page: number;
  pageSize: number;
}

export const ID_TYPES: Array<{ value: IdentificationType; label: string; short: string }> = [
  { value: 'CEDULA', label: 'Cédula', short: 'CI' },
  { value: 'RUC', label: 'RUC', short: 'RUC' },
  { value: 'PASAPORTE', label: 'Pasaporte', short: 'PAS' },
  { value: 'OTHER', label: 'Identificación del exterior', short: 'EXT' },
];

export const REGIMES: Array<{ value: SriRegime; label: string; hint: string }> = [
  { value: 'GENERAL', label: 'Régimen general', hint: 'Declara IVA mensual; puede ser agente de retención.' },
  { value: 'RIMPE_EMPRENDEDOR', label: 'RIMPE · Emprendedor', hint: 'Emite facturas; no es agente de retención (salvo designación).' },
  { value: 'RIMPE_NEGOCIO_POPULAR', label: 'RIMPE · Negocio popular', hint: 'Emite notas de venta.' },
];

export const CUSTOMER_TYPES = ['Minorista', 'Mayorista', 'Distribuidor', 'Empresa', 'Sector público'];

export const PROVINCES = ecuadorData.provincias.map((p) => p.nombre);
export const cantonsOf = (province: string | null | undefined) =>
  ecuadorData.provincias.find((p) => p.nombre === province)?.cantones ?? [];

export const regimeLabel = (value: string | null | undefined) => REGIMES.find((r) => r.value === value)?.label ?? null;
export const idShort = (value: string | null | undefined) => ID_TYPES.find((t) => t.value === value)?.short ?? value ?? '';

/** Valida la identificación según su tipo; null si es válida. */
export function identificationError(type: IdentificationType, raw: string) {
  const value = raw.trim();
  if (!value) return type === 'OTHER' || type === 'PASAPORTE' ? 'Escribe el número.' : 'Escribe la cédula o el RUC.';
  if (type === 'PASAPORTE' || type === 'OTHER') return value.length < 4 ? 'Número demasiado corto.' : null;
  if (type === 'CEDULA' && value.length !== 10) return 'La cédula tiene 10 dígitos.';
  if (type === 'RUC' && value.length !== 13) return 'El RUC tiene 13 dígitos y termina en 001.';
  const result = validateEcuadorianID(value);
  return result.isValid ? null : result.error ?? 'No pasa la validación del dígito verificador.';
}

/** RUC de sociedad (tercer dígito 9) o de entidad pública (6) → persona jurídica. */
export const isLegalRuc = (type: IdentificationType, value: string) => type === 'RUC' && ['6', '9'].includes(value.trim()[2] ?? '');

export const money = (value: unknown) => Number(value ?? 0) || 0;
