import { BadRequestException } from '@nestjs/common';

/*
 * Liquidación de una importación en Ecuador (costo de importación o "landed cost").
 *
 *   FOB línea      = cantidad × precio unitario de la factura × tipo de cambio
 *   Flete, seguro  = se prorratean por el valor FOB de cada línea
 *   CIF            = FOB + flete + seguro                    (base aduanera)
 *   Ad valorem     = CIF × tarifa de la partida arancelaria de la línea
 *   FODINFA        = CIF × tasa FODINFA
 *   ISD            = FOB × tasa ISD (si el pago al proveedor sale del país)
 *   Gastos locales = agente, transporte interno, bodegaje, permisos: por valor FOB
 *   Costo          = CIF + ad valorem + FODINFA + ISD + gastos locales
 *   IVA            = (CIF + ad valorem + FODINFA) × tasa IVA → crédito tributario, NO es costo
 *
 * Las tasas llegan como parámetros (tabla tax_parameters, D15); aquí no hay tarifas fijas.
 */

export interface LiquidationParams {
  fodinfa_rate: number;
  isd_rate: number;
  import_iva_rate: number;
}

export interface LiquidationInput {
  exchange_rate: number;
  freight_cost: number;
  insurance_cost: number;
  local_costs: number;
  permit_costs: number; // ARCSA / INEN / Agrocalidad
  isd_applies: boolean;
  items: Array<{ quantity: number; fob_unit_price: number; ad_valorem_rate: number }>;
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
  /** Cuánto subió el costo sobre el FOB (%). */
  cost_factor_percent: number;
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
  /** Lo que se paga en total: costo + IVA (que luego se recupera). */
  cash_out: number;
  units: number;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

/** Reparte un monto entre pesos, con centavos exactos (el residuo va a la línea de mayor peso). */
function allocate(total: number, weights: number[]) {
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

export function liquidate(input: LiquidationInput, params: LiquidationParams) {
  const exchangeRate = Number(input.exchange_rate || 1);
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) throw new BadRequestException('El tipo de cambio debe ser mayor que cero.');
  const freight = money(input.freight_cost, 'El flete');
  const insurance = money(input.insurance_cost, 'El seguro');
  const local = r2(money(input.local_costs, 'Los gastos locales') + money(input.permit_costs, 'Los permisos'));
  if (!input.items.length) throw new BadRequestException('Agrega al menos un producto.');

  const base = input.items.map((item, index) => {
    const quantity = Number(item.quantity);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new BadRequestException(`Línea ${index + 1}: la cantidad debe ser un entero mayor que cero.`);
    const price = money(item.fob_unit_price, `Línea ${index + 1}: el precio FOB`);
    const adValorem = Number(item.ad_valorem_rate ?? 0);
    if (!Number.isFinite(adValorem) || adValorem < 0 || adValorem > 100) throw new BadRequestException(`Línea ${index + 1}: la tarifa ad valorem debe estar entre 0 y 100 %.`);
    return { quantity, price, adValorem, fob: r2(quantity * price * exchangeRate) };
  });
  const weights = base.map((line) => line.fob);
  if (weights.every((w) => w === 0) && (freight || insurance || local)) {
    throw new BadRequestException('Indica el precio FOB de los productos para prorratear flete, seguro y gastos.');
  }
  const freightParts = allocate(freight, weights);
  const insuranceParts = allocate(insurance, weights);
  const localParts = allocate(local, weights);

  const lines: LiquidationLine[] = base.map((line, i) => {
    const cif = r2(line.fob + freightParts[i] + insuranceParts[i]);
    const adValoremAmount = r2((cif * line.adValorem) / 100);
    const fodinfa = r2((cif * params.fodinfa_rate) / 100);
    const isd = input.isd_applies ? r2((line.fob * params.isd_rate) / 100) : 0;
    const iva = r2(((cif + adValoremAmount + fodinfa) * params.import_iva_rate) / 100);
    const landed = r2(cif + adValoremAmount + fodinfa + isd + localParts[i]);
    return {
      quantity: line.quantity,
      fob_unit_price: line.price,
      ad_valorem_rate: line.adValorem,
      fob_amount: line.fob,
      freight_amount: freightParts[i],
      insurance_amount: insuranceParts[i],
      cif_amount: cif,
      ad_valorem_amount: adValoremAmount,
      fodinfa_amount: fodinfa,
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
    fodinfa: sum('fodinfa_amount'),
    isd: sum('isd_amount'),
    local_costs: sum('local_costs_amount'),
    landed_cost: sum('landed_total'),
    iva_credit: sum('iva_amount'),
    cash_out: 0,
    units: lines.reduce((acc, line) => acc + line.quantity, 0),
  };
  totals.cash_out = r2(totals.landed_cost + totals.iva_credit);
  return { params, lines, totals };
}
