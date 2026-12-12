import { BadRequestException } from '@nestjs/common';
import { cleanPriority, type PriceSource } from '../pos/pos-policy.service';

/**
 * Motor de precios (D50). Decide solo el precio de cada línea, sin que el cajero elija nada:
 *
 *  1. Precio del cliente: la primera lista vigente y aprobada que tenga regla para el producto, en el orden
 *     que fija la empresa (D79; de fábrica: lista especial del cliente → lista asignada en su ficha → lista de
 *     su tipo de cliente → lista de la sucursal). Si el cajero eligió una lista a mano, esa reemplaza este paso.
 *  2. Promociones: listas tipo «promoción» vigentes; se toma la más barata.
 *  3. Cómo compiten (D79, configurable): gana el menor (de fábrica), gana la promoción o gana el precio del
 *     cliente. No se acumulan. Sin reglas: precio público.
 *
 * Dentro de una lista, la regla por producto pesa más que la de marca o categoría, y de cada una
 * se toma la de mayor cantidad mínima que alcance. La cantidad se cuenta en la unidad base.
 */
export interface PriceInput {
  product_id: string;
  /** Cantidad en la unidad base. */
  quantity: number;
  /** Unidades base por unidad vendida (1 en la caja). */
  factor?: number;
}

export interface PriceResult {
  /** Precio público de la unidad vendida (sin IVA). */
  base_price: number;
  /** Precio que se cobra por la unidad vendida (sin IVA), ya redondeado. */
  unit_price: number;
  price_list_id: string | null;
  price_rule_id: string | null;
  /** Por qué ese precio: «Precio público», «Mayorista», «Promo Navidad (−10 %)»… */
  source: string;
  is_promotion: boolean;
  /** Siguiente escalón que baja el precio: «desde 12 u. a $4.50». */
  next_tier: { min_quantity: number; unit_price: number } | null;
}

interface Ctx {
  companyId: string;
  branchId: string;
  customerId?: string | null;
  /** Lista elegida a mano por el cajero o el vendedor. */
  forcedListId?: string | null;
}

const round = (value: number, rule: string) => {
  if (rule === 'whole') return Math.round(value);
  if (rule === 'five_cents') return Math.round(value * 20) / 20;
  return Math.round((value + Number.EPSILON) * 100) / 100;
};
const pct = (n: number) => `${Number(n.toFixed(2))} %`;

/** Posición de una lista: 0 elegida a mano, 9 promoción, 1–4 según el orden de la empresa (la mejor fuente que cumpla). */
export function listRank(l: { forced?: boolean; promo?: boolean; is_customer?: boolean; is_assigned?: boolean; is_segment?: boolean; is_branch?: boolean }, priority: PriceSource[]): number | null {
  if (l.forced) return 0;
  if (l.promo) return 9;
  const flags: Record<PriceSource, boolean | undefined> = { customer: l.is_customer, assigned: l.is_assigned, segment: l.is_segment, branch: l.is_branch };
  const idx = priority.findIndex((s) => flags[s]);
  return idx < 0 ? null : idx + 1;
}

export async function resolvePrices(client: any, ctx: Ctx, items: PriceInput[]): Promise<PriceResult[]> {
  if (!items.length) return [];
  const ids = [...new Set(items.map((i) => i.product_id))];
  const products = new Map<string, any>(
    (await client.query(
      `SELECT p.id, COALESCE(p.sale_price, p.price, 0)::float base, p.brand_id,
              (WITH RECURSIVE up AS (SELECT c.id, c.parent_id, 0 depth FROM product_categories c WHERE c.id = p.category_id
                 UNION ALL SELECT c.id, c.parent_id, up.depth + 1 FROM product_categories c JOIN up ON c.id = up.parent_id WHERE up.depth < 10)
               SELECT COALESCE(array_agg(id), '{}') FROM up) categories
       FROM products p WHERE p.company_id = $1 AND p.id = ANY($2::uuid[])`,
      [ctx.companyId, ids],
    )).rows.map((r: any) => [r.id, r]),
  );

  // Listas que aplican: vigentes, aprobadas, en USD, de este cliente / tipo de cliente / sucursal, más las promociones.
  const cfg = (await client.query('SELECT price_priority, promotion_mode FROM pos_settings WHERE company_id = $1', [ctx.companyId])).rows[0];
  const priority = cleanPriority(cfg?.price_priority);
  const promotionMode: 'lowest' | 'promotion' | 'customer' = cfg?.promotion_mode === 'promotion' || cfg?.promotion_mode === 'customer' ? cfg.promotion_mode : 'lowest';
  const lists = (await client.query(
    `SELECT l.id, l.name, l.list_type, l.rounding_rule, l.id = $4 forced, l.list_type = 'promotion' promo,
            l.customer_id IS NOT NULL is_customer, l.id IS NOT DISTINCT FROM c.price_list_id is_assigned,
            l.customer_segment IS NOT NULL is_segment, l.branch_id IS NOT NULL is_branch
     FROM product_price_lists l LEFT JOIN customers c ON c.id = $2 AND c.company_id = l.company_id
     WHERE l.company_id = $1 AND l.is_active AND l.approval_status = 'approved' AND l.currency = 'USD'
       AND (l.starts_at IS NULL OR l.starts_at <= CURRENT_DATE) AND (l.ends_at IS NULL OR l.ends_at >= CURRENT_DATE)
       AND (l.customer_id IS NULL OR l.customer_id = $2) AND (l.customer_segment IS NULL OR l.customer_segment = c.customer_type)
       AND (l.branch_id IS NULL OR l.branch_id = $3)`,
    [ctx.companyId, ctx.customerId || null, ctx.branchId, ctx.forcedListId || null],
  )).rows.map((l: any) => ({ ...l, rank: listRank(l, priority) })).filter((l: any) => l.rank !== null && (!ctx.forcedListId || l.rank === 0 || l.rank === 9));
  if (ctx.forcedListId && !lists.some((l: any) => l.rank === 0)) {
    throw new BadRequestException('La lista de precios no está aprobada o no corresponde al cliente/sucursal.');
  }
  lists.sort((a: any, b: any) => a.rank - b.rank || String(a.name).localeCompare(String(b.name)));
  const listIds = lists.map((l: any) => l.id);

  const productRules = listIds.length
    ? (await client.query(
        `SELECT id, price_list_id, product_id, min_quantity::float, unit_price::float, discount_percent::float
         FROM product_price_rules WHERE company_id = $1 AND price_list_id = ANY($2::uuid[]) AND product_id = ANY($3::uuid[])
           AND (starts_at IS NULL OR starts_at <= CURRENT_DATE) AND (ends_at IS NULL OR ends_at >= CURRENT_DATE)`,
        [ctx.companyId, listIds, ids],
      )).rows
    : [];
  const groupRules = listIds.length
    ? (await client.query(
        `SELECT id, price_list_id, brand_id, category_id, min_quantity::float, discount_percent::float
         FROM product_price_group_rules WHERE company_id = $1 AND price_list_id = ANY($2::uuid[])`,
        [ctx.companyId, listIds],
      )).rows
    : [];

  return items.map((item) => {
    const p = products.get(item.product_id);
    if (!p) throw new BadRequestException('El producto no pertenece a esta empresa.');
    const factor = Number(item.factor || 1);
    const qty = Number(item.quantity);
    const base = round(Number(p.base) * factor, 'cent');

    // Precio de una lista para una cantidad: regla por producto o, si no hay, por marca o categoría.
    const priceIn = (list: any, q: number) => {
      const own = productRules
        .filter((r: any) => r.price_list_id === list.id && r.product_id === p.id && r.min_quantity <= q)
        .sort((a: any, b: any) => b.min_quantity - a.min_quantity)[0];
      if (own) {
        const price = round(Number(own.unit_price) * factor * (1 - Number(own.discount_percent) / 100), list.rounding_rule);
        return { price, rule: own, label: own.discount_percent > 0 ? `${list.name} (−${pct(own.discount_percent)})` : list.name };
      }
      const group = groupRules
        .filter((r: any) => r.price_list_id === list.id && r.min_quantity <= q && ((r.brand_id && r.brand_id === p.brand_id) || (r.category_id && p.categories.includes(r.category_id))))
        .sort((a: any, b: any) => b.min_quantity - a.min_quantity || b.discount_percent - a.discount_percent)[0];
      if (group) {
        return { price: round(Number(p.base) * factor * (1 - group.discount_percent / 100), list.rounding_rule), rule: group, label: `${list.name} (−${pct(group.discount_percent)})` };
      }
      return null;
    };

    let best: any = null;
    let regularList: any = null;
    for (const list of lists.filter((l: any) => l.rank < 9)) {
      const hit = priceIn(list, qty);
      if (hit) { best = { ...hit, list }; regularList = list; break; }
    }
    let promoBest: any = null;
    for (const list of lists.filter((l: any) => l.rank === 9)) {
      const hit = priceIn(list, qty);
      if (hit && hit.price < (promoBest ? promoBest.price : Infinity)) promoBest = { ...hit, list, promo: true };
    }
    if (promoBest) {
      if (promotionMode === 'promotion') best = promoBest;
      else if (promotionMode === 'customer') { if (!best && promoBest.price < base) best = promoBest; }
      else if (promoBest.price < (best ? best.price : base)) best = promoBest;
    }
    const unitPrice = best ? best.price : base;

    // Escalón siguiente: la menor cantidad mayor a la actual que baje el precio, en las listas que aplican.
    let nextTier: PriceResult['next_tier'] = null;
    const tierLists = lists.filter((l: any) => l.rank === 9 || l === regularList || (!regularList && l.rank < 9));
    const thresholds = [
      ...productRules.filter((r: any) => r.product_id === p.id).map((r: any) => ({ list: r.price_list_id, q: r.min_quantity })),
      ...groupRules.map((r: any) => ({ list: r.price_list_id, q: r.min_quantity })),
    ]
      .filter((t) => t.q > qty && tierLists.some((l: any) => l.id === t.list))
      .sort((a, b) => a.q - b.q);
    for (const t of thresholds) {
      const list = lists.find((l: any) => l.id === t.list);
      const hit = priceIn(list, t.q);
      if (hit && hit.price < unitPrice) { nextTier = { min_quantity: t.q / factor, unit_price: hit.price }; break; }
    }

    return {
      base_price: base,
      unit_price: unitPrice,
      price_list_id: best ? best.list.id : null,
      price_rule_id: best ? best.rule.id : null,
      source: best ? best.label : 'Precio público',
      is_promotion: Boolean(best?.promo),
      next_tier: nextTier,
    };
  });
}
