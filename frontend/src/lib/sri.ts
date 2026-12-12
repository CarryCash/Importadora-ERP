import { api } from '@/lib/api/client';
import { ecuadorData } from '@/lib/ecuador-data';

/*
 * Consulta del RUC en el catastro público del SRI (D65), a través del servidor del ERP.
 * Una cédula solo aparece si la persona tiene RUC (cédula + 001).
 */

export type SriEstablishment = { number: string; trade_name: string | null; address: string; open: boolean; main: boolean };

export type SriTaxpayer = {
  ruc: string;
  found: boolean;
  legal_name: string | null;
  trade_name: string | null;
  status: string | null;
  active: boolean;
  taxpayer_type: string | null;
  party_type: 'natural' | 'legal' | null;
  sri_regime: 'GENERAL' | 'RIMPE_EMPRENDEDOR' | 'RIMPE_NEGOCIO_POPULAR' | null;
  regime_label: string | null;
  accounting_required: boolean | null;
  withholding_agent: boolean | null;
  special_taxpayer: boolean | null;
  ghost: boolean;
  nonexistent_transactions: boolean;
  activity: string | null;
  start_date: string | null;
  address: string | null;
  establishments: SriEstablishment[];
  establishments_total: number;
  warnings: string[];
  fetched_at: string;
  source: 'sri' | 'cache' | 'stale';
};

export const lookupTaxpayer = (number: string) =>
  api.get<SriTaxpayer>(`/api/sri/taxpayers/${encodeURIComponent(number.replace(/\D/g, ''))}`);

/** ¿Tiene sentido consultar? Cédula de 10 o RUC de 13 dígitos. */
export const canLookup = (number: string) => /^\d{10}$|^\d{13}$/.test(number.replace(/\s/g, ''));

const plain = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

/**
 * El SRI entrega la dirección como «PROVINCIA / CANTÓN / PARROQUIA / CALLE…».
 * Devuelve la provincia y el cantón con los nombres del catálogo del ERP, y la calle aparte.
 */
export function splitSriAddress(address: string | null) {
  if (!address) return { province: '', city: '', street: '' };
  const parts = address.split('/').map((p) => p.trim());
  const province = ecuadorData.provincias.find((p) => plain(p.nombre) === plain(parts[0] ?? ''));
  const city = province?.cantones.find((c) => plain(c) === plain(parts[1] ?? '')) ?? '';
  const street = province ? parts.slice(3).join(' / ') || parts.slice(2).join(' / ') : address;
  return { province: province?.nombre ?? '', city, street };
}
