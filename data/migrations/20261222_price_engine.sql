-- POS, etapa 4: motor de precios (D50, 2026-12-05, aprobado por el propietario).

-- Tipo nuevo de lista: promoción o campaña. Se aplica sola a todos (dentro de sus fechas,
-- sucursal y tipo de cliente) y compite con el precio del cliente: gana el menor.
ALTER TABLE product_price_lists DROP CONSTRAINT IF EXISTS product_price_lists_list_type_check;
ALTER TABLE product_price_lists ADD CONSTRAINT product_price_lists_list_type_check
  CHECK (list_type IN ('retail', 'wholesale', 'distributor', 'special', 'promotion'));

-- Reglas por marca o categoría (incluye subcategorías): un % de descuento sobre el precio público,
-- desde una cantidad mínima. Las reglas por producto de la misma lista pesan más.
CREATE TABLE IF NOT EXISTS product_price_group_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  price_list_id UUID NOT NULL REFERENCES product_price_lists(id) ON DELETE CASCADE,
  brand_id UUID REFERENCES product_brands(id) ON DELETE CASCADE,
  category_id UUID REFERENCES product_categories(id) ON DELETE CASCADE,
  min_quantity NUMERIC(15,4) NOT NULL DEFAULT 1 CHECK (min_quantity > 0),
  discount_percent NUMERIC(5,2) NOT NULL CHECK (discount_percent > 0 AND discount_percent <= 100),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((brand_id IS NULL) <> (category_id IS NULL))
);
CREATE INDEX IF NOT EXISTS product_price_group_rules_list_idx ON product_price_group_rules(price_list_id);
CREATE UNIQUE INDEX IF NOT EXISTS product_price_group_rules_brand_key ON product_price_group_rules(price_list_id, brand_id, min_quantity) WHERE brand_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS product_price_group_rules_category_key ON product_price_group_rules(price_list_id, category_id, min_quantity) WHERE category_id IS NOT NULL;

-- Foto del precio en cada línea vendida: de qué lista y regla salió y por qué.
ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS price_list_id UUID;
ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS price_rule_id UUID;
ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS price_source VARCHAR(160);
