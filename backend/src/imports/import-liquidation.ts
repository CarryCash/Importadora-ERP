import { BadRequestException } from '@nestjs/common';

/*
 * Liquidación de una importación en Ecuador (costo de importación o "landed cost").
 * D19 (2026-11-29) y costeo completo D41 (2026-12-05, aprobado por el propietario).
 *
 *   Valor factura  = cantidad × precio unitario × tipo de cambio (FOB, o CFR/CIF según el incoterm)
 *   Flete, seguro  = se reparten por el criterio elegido: valor, peso, volumen o unidades.
 *                    Si el incoterm ya los incluye (CFR/CPT el flete; CIF/CIP/DAP/DPU/DDP ambos),
 *                    no se pueden sumar otra vez.
 *   CIF            = valor factura + flete + seguro                    (base aduanera)
 *   Ad valorem     = CIF × tarifa de la partida
 *   Arancel específico = unidades × USD por unidad (arancel mixto = ad valorem + específico)
 *   Salvaguardia   = CIF × tasa (recargo cuando lo haya)
 *   FODINFA        = CIF × tasa FODINFA
 *   ICE            = monto de la línea según la declaración aduanera
 *   ISD            = valor factura × tasa ISD (si el pago al proveedor sale del país)
 *   Gastos         = gastos locales (agente, almacenaje, transporte, demoraje, permisos…), cada uno
 *                    repartido por su propio criterio
 *   Costo          = CIF + ad valorem + específico + salvaguardia + FODINFA + ICE + ISD + gastos
 *   IVA            = (CIF + ad valorem + específico + salvaguardia + FODINFA + ICE) × tasa IVA
 *                    → crédito tributario, NO es costo
 *
 * Las tasas llegan como parámetros (tabla tax_parameters, D15); aquí no hay tarifas fijas.
 */

export type AllocationBasis = 'fob' | 'weight' | 'volume' | 'units';
export const ALLOCATION_BASES: AllocationBasis[] = ['fob', 'weight', 'volume', 'units'];
const BASIS_LABEL: Record<AllocationBasis, string> = { fob: 'valor', weight: 'peso', volume: 'volumen', units: 'unidades' };

/** Qué incluye el precio del proveedor según el incoterm. */
export function incotermIncludes(incoterm: string | null | undefined) {
  const code = String(incoterm ?? '').toUpperCase();
  return {
    freight: ['CFR', 'CPT', 'CIF', 'CIP', 'DAP', 'DPU', 'DDP'].includes(code),
    insurance: ['CIF', 'CIP', 'DAP', 'DPU', 'DDP'].includes(code),
  };
}

export interface LiquidationParams {
  fodinfa_rate: number;
  isd_rate: number;
  import_iva_rate: number;
}

export interface LiquidationInput {
  exchange_rate: number;
  incoterm?: string | null;
  /** Criterio para repartir flete y seguro. */
  allocation_basis?: AllocationBasis;
  freight_cost: number;
  insurance_cost: number;
  /** Gastos locales estimados (se usan mientras no haya gastos detallados). */
  local_costs: number;
  permit_costs: number; // ARCSA / INEN / Agrocalidad (estimado)
  /** Gastos detallados (facturas del agente, almacenaje, transporte…), cada uno con su criterio. */
  costs?: Array<{ amount: number; basis: AllocationBasis }>;
  isd_applies: boolean;
  items: Array<{
    quantity: number;
    fob_unit_price: number;
    ad_valorem_rate: number;
    weight_kg?: number;
    volume_m3?: number;
    specific_duty_unit?: number;
    safeguard_rate?: number;
    ice_amount?: number;
  }>;
}

export interface LiquidationLine {
  quantity: number;
  fob_unit_price: number;
  ad_valorem_rate: number;
  weight_kg: number;
  volume_m3: number;
  specific_duty_unit: number;
  safeguard_rate: number;
  fob_amount: number;
  freight_amount: number;
  insurance_amount: number;
  cif_amount: number;
  ad_valorem_amount: number;
  specific_duty_amount: number;
  safeguard_amount: number;
  fodinfa_amount: number;
  ice_amount: number;
  isd_amount: number;
  local_costs_amount: number;
  iva_amount: number;
  landed_total: number;
  unit_cost: number;
  /** Cuánto subió el costo sobre el valor de factura (%). */
  cost_factor_percent: number;
}

export interface LiquidationTotals {
  fob: number;
  freight: number;
  insurance: number;
  cif: number;
  ad_valorem: number;
  specific_duty: number;
  safeguard: number;
  fodinfa: number;
  ice: number;
  isd: number;
  local_costs: number;
  landed_cost: number;
  iva_credit: number;
  /** Lo que se paga en total: costo + IVA (que luego se recupera). */
  cash_out: number;
  units: number;
  weight_kg: number;
  volume_m3: number;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

/** Reparte un monto entre pesos, con centavos exactos (el residuo va a la línea de mayor peso). */
export function allocate(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total === 0 || sum === 0) return weights.map(() => 0);
  const parts = weights.map((w) => r2((total * w) / sum));
  const diff = r2(total - parts.reduce((a, b) => a + b, 0));
  if (diff !== 0) {
    const biggest = weights.indexOf(Math.max(...weights));
    parts[biggest] = r2(parts[biggest] + diff);
  }
  return parts;
}

function money(value: unknown, label: string) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${label} no es válido.`);
  return n;
}

/** Pesos de reparto de cada línea según el criterio; avisa si faltan pesos o volúmenes. */
export function basisWeights(basis: AllocationBasis, lines: Array<{ fob: number; quantity: number; weight: number; volume: number }>, what: string) {
  const weights = lines.map((l) => (basis === 'weight' ? l.weight : basis === 'volume' ? l.volume : basis === 'units' ? l.quantity : l.fob));
  if (weights.every((w) => w === 0)) {
    throw new BadRequestException(
      basis === 'fob'
        ? `Indica el precio de los productos para repartir ${what}.`
        : `Para repartir ${what} por ${BASIS_LABEL[basis]}, escribe el ${BASIS_LABEL[basis]} de los productos.`,
    );
  }
  return weights;
}

export function liquidate(input: LiquidationInput, params: LiquidationParams) {
  const exchangeRate = Number(input.exchange_rate || 1);
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) throw new BadRequestException('El tipo de cambio debe ser mayor que cero.');
  const basis: AllocationBasis = ALLOCATION_BASES.includes(input.allocation_basis as AllocationBasis) ? (input.allocation_basis as AllocationBasis) : 'fob';
  const freight = money(input.freight_cost, 'El flete');
  const insurance = money(input.insurance_cost, 'El seguro');
  const included = incotermIncludes(input.incoterm);
  const code = String(input.incoterm ?? '').toUpperCase();
  if (included.freight && freight > 0) throw new BadRequestException(`Con incoterm ${code} el flete ya viene en el precio del proveedor: deja el flete en 0.`);
  if (included.insurance && insurance > 0) throw new BadRequestException(`Con incoterm ${code} el seguro ya viene en el precio del proveedor: deja el seguro en 0.`);
  // Gastos: los detallados reemplazan al estimado.
  const detailed = (input.costs ?? []).filter((c) => Number(c.amount) > 0);
  const costs: Array<{ amount: number; basis: AllocationBasis }> = detailed.length
    ? detailed.map((c) => ({ amount: money(c.amount, 'Un gasto'), basis: ALLOCATION_BASES.includes(c.basis) ? c.basis : 'fob' }))
    : [{ amount: r2(money(input.local_costs, 'Los gastos locales') + money(input.permit_costs, 'Los permisos')), basis: 'fob' as AllocationBasis }].filter((c) => c.amount > 0);
  if (!input.items.length) throw new BadRequestException('Agrega al menos un producto.');

  const base = input.items.map((item, index) => {
    const n = index + 1;
    const quantity = Number(item.quantity);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new BadRequestException(`Línea ${n}: la cantidad debe ser un entero mayor que cero.`);
    const price = money(item.fob_unit_price, `Línea ${n}: el precio`);
    const adValorem = Number(item.ad_valorem_rate ?? 0);
    if (!Number.isFinite(adValorem) || adValorem < 0 || adValorem > 100) throw new BadRequestException(`Línea ${n}: la tarifa ad valorem debe estar entre 0 y 100 %.`);
    const safeguard = Number(item.safeguard_rate ?? 0);
    if (!Number.isFinite(safeguard) || safeguard < 0 || safeguard > 100) throw new BadRequestException(`Línea ${n}: la salvaguardia debe estar entre 0 y 100 %.`);
    return {
      quantity,
      price,
      adValorem,
      safeguard,
      weight: money(item.weight_kg, `Línea ${n}: el peso`),
      volume: money(item.volume_m3, `Línea ${n}: el volumen`),
      specific: money(item.specific_duty_unit, `Línea ${n}: el arancel específico`),
      ice: r2(money(item.ice_amount, `Línea ${n}: el ICE`)),
      fob: r2(quantity * price * exchangeRate),
    };
  });
  const freightParts = freight || insurance ? allocate(freight, basisWeights(basis, base, 'el flete y el seguro')) : base.map(() => 0);
  const insuranceParts = insurance ? allocate(insurance, basisWeights(basis, base, 'el flete y el seguro')) : base.map(() => 0);
  const localParts = base.map(() => 0);
  for (const c of costs) {
    const parts = allocate(c.amount, basisWeights(c.basis, base, 'los gastos'));
    parts.forEach((p, i) => { localParts[i] = r2(localParts[i] + p); });
  }

  const lines: LiquidationLine[] = base.map((line, i) => {
    const cif = r2(line.fob + freightParts[i] + insuranceParts[i]);
    const adValoremAmount = r2((cif * line.adValorem) / 100);
    const specificAmount = r2(line.quantity * line.specific);
    const safeguardAmount = r2((cif * line.safeguard) / 100);
    const fodinfa = r2((cif * params.fodinfa_rate) / 100);
    const isd = input.isd_applies ? r2((line.fob * params.isd_rate) / 100) : 0;
    const customsBase = cif + adValoremAmount + specificAmount + safeguardAmount + fodinfa + line.ice;
    const iva = r2((customsBase * params.import_iva_rate) / 100);
    const landed = r2(customsBase + isd + localParts[i]);
    return {
      quantity: line.quantity,
      fob_unit_price: line.price,
      ad_valorem_rate: line.adValorem,
      weight_kg: line.weight,
      volume_m3: line.volume,
      specific_duty_unit: line.specific,
      safeguard_rate: line.safeguard,
      fob_amount: line.fob,
      freight_amount: freightParts[i],
      insurance_amount: insuranceParts[i],
      cif_amount: cif,
      ad_valorem_amount: adValoremAmount,
      specific_duty_amount: specificAmount,
      safeguard_amount: safeguardAmount,
      fodinfa_amount: fodinfa,
      ice_amount: line.ice,
      isd_amount: isd,
      local_costs_amount: localParts[i],
      iva_amount: iva,
      landed_total: landed,
      unit_cost: r4(landed / line.quantity),
      cost_factor_percent: line.fob > 0 ? r2(((landed - line.fob) / line.fob) * 100) : 0,
    };
  });

  const sum = (key: keyof LiquidationLine) => r2(lines.reduce((acc, line) => acc + Number(line[key]), 0));
  const totals: LiquidationTotals = {
    fob: sum('fob_amount'),
    freight: sum('freight_amount'),
    insurance: sum('insurance_amount'),
    cif: sum('cif_amount'),
    ad_valorem: sum('ad_valorem_amount'),
    specific_duty: sum('specific_duty_amount'),
    safeguard: sum('safeguard_amount'),
    fodinfa: sum('fodinfa_amount'),
    ice: sum('ice_amount'),
    isd: sum('isd_amount'),
    local_costs: sum('local_costs_amount'),
    landed_cost: sum('landed_total'),
    iva_credit: sum('iva_amount'),
    cash_out: 0,
    units: lines.reduce((acc, line) => acc + line.quantity, 0),
    weight_kg: r4(lines.reduce((acc, line) => acc + line.weight_kg, 0)),
    volume_m3: r4(lines.reduce((acc, line) => acc + line.volume_m3, 0)),
  };
  totals.cash_out = r2(totals.landed_cost + totals.iva_credit);
  return { params, basis, incoterm_includes: included, detailed_costs: detailed.length > 0, lines, totals };
}
