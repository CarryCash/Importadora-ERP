/**
 * Margen mínimo (D79). El admin fija un margen mínimo sobre el costo para la empresa y, si hace falta,
 * por categoría o marca (gana el más exigente de los que apliquen; la categoría cuenta con sus categorías
 * padre). Se revisa solo en las líneas cuyo precio movió una lista, una promoción, un combo o un
 * descuento: el precio público lo decide el admin en la ficha del producto.
 * Según la empresa, la caja pide la clave de quien pueda vender bajo costo o no deja vender.
 */
export interface MarginIssue {
  product_id: string;
  name: string;
  margin_percent: number;
  min_percent: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Mínimo exigido para un producto: el mayor entre empresa, su marca y su categoría más cercana con regla. */
export function requiredMargin(base: number, brandRule: number | null, categoryRule: number | null): number {
  const rules = [brandRule, categoryRule].filter((x): x is number => x !== null && Number.isFinite(x));
  return rules.length ? Math.max(...rules) : base;
}

/** Margen sobre el costo, en %. */
export const marginOnCost = (net: number, cost: number) => (cost > 0 ? ((net - cost) / cost) * 100 : Infinity);

export async function marginIssues(client: any, companyId: string, saleId: string, generalDiscount: number): Promise<MarginIssue[]> {
  const settings = (await client.query('SELECT min_margin_percent FROM pos_settings WHERE company_id = $1', [companyId])).rows[0];
  const base = Number(settings?.min_margin_percent ?? 0);
  const rules = (await client.query('SELECT category_id, brand_id, min_percent::float min_percent FROM pos_min_margin_rules WHERE company_id = $1', [companyId])).rows;
  if (base <= 0 && !rules.length) return [];
  const rows = (await client.query(
    `SELECT p.id product_id, p.name, p.brand_id,
            (WITH RECURSIVE up AS (SELECT c.id, c.parent_id, 0 depth FROM product_categories c WHERE c.id = p.category_id
               UNION ALL SELECT c.id, c.parent_id, up.depth + 1 FROM product_categories c JOIN up ON c.id = up.parent_id WHERE up.depth < 10)
             SELECT COALESCE(array_agg(id ORDER BY depth), '{}') FROM up) categories,
            SUM(si.total_amount)::float net, SUM(si.quantity * pb.unit_cost)::float cost,
            bool_or(si.discount > 0 OR si.price_authorized_by IS NOT NULL OR si.price_list_id IS NOT NULL) adjusted
     FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
     WHERE si.sale_id = $1 GROUP BY p.id, p.name, p.brand_id, p.category_id`,
    [saleId],
  )).rows;
  const byBrand = new Map<string, number>(rules.filter((r: any) => r.brand_id).map((r: any) => [r.brand_id, Number(r.min_percent)]));
  const byCategory = new Map<string, number>(rules.filter((r: any) => r.category_id).map((r: any) => [r.category_id, Number(r.min_percent)]));
  const out: MarginIssue[] = [];
  for (const r of rows) {
    if (!(r.adjusted || generalDiscount > 0) || !(Number(r.cost) > 0)) continue;
    const category = (r.categories as string[]).find((c) => byCategory.has(c));
    const min = requiredMargin(base, r.brand_id && byBrand.has(r.brand_id) ? byBrand.get(r.brand_id)! : null, category ? byCategory.get(category)! : null);
    if (min <= 0) continue;
    const net = Number(r.net) * (1 - generalDiscount / 100);
    const margin = marginOnCost(net, Number(r.cost));
    if (margin < min - 0.005) out.push({ product_id: r.product_id, name: r.name, margin_percent: round1(margin), min_percent: min });
  }
  return out;
}

export const marginText = (m: MarginIssue) => `${m.name} (margen ${m.margin_percent} %, mínimo ${m.min_percent} %)`;
