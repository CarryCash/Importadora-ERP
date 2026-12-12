-- POS, Fase E: posventa y comercial (D60, 2026-12-06, aprobada por el propietario).
-- Cambio de producto con vale, producto defectuoso a su bodega, cupones, combos e historial del cliente.

-- ─── Vale de cambio ─────────────────────────────────────────────────────────
-- Una devolución «por cambio» deja un vale (nota de crédito interna de origen 'exchange') que paga
-- la venta nueva. Si la venta original fue a consumidor final, el vale es al portador: se usa con su
-- número hasta su vencimiento. Con cliente, solo lo usa ese cliente.
ALTER TABLE customer_credit_notes ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE customer_credit_notes ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE customer_credit_notes DROP CONSTRAINT IF EXISTS customer_credit_notes_bearer_check;
ALTER TABLE customer_credit_notes ADD CONSTRAINT customer_credit_notes_bearer_check
  CHECK (customer_id IS NOT NULL OR origin = 'exchange');
-- Días de validez del vale de cambio (lo configura el admin en Cajas → Configuración).
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS exchange_voucher_days INT NOT NULL DEFAULT 30
  CHECK (exchange_voucher_days BETWEEN 1 AND 365);
ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_refund_method_check;
ALTER TABLE returns ADD CONSTRAINT returns_refund_method_check
  CHECK (refund_method IN ('cash', 'credit_note', 'receivable', 'card', 'transfer', 'exchange'));

-- ─── Cupones ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS pos_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code VARCHAR(30) NOT NULL,
  name VARCHAR(120) NOT NULL,
  -- percent: % del total; amount: $ menos del total a pagar.
  discount_type VARCHAR(8) NOT NULL CHECK (discount_type IN ('percent', 'amount')),
  value NUMERIC(12,2) NOT NULL CHECK (value > 0),
  min_purchase NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (min_purchase >= 0),
  starts_on DATE,
  ends_on DATE,
  max_uses INT CHECK (max_uses IS NULL OR max_uses > 0),
  max_uses_per_customer INT CHECK (max_uses_per_customer IS NULL OR max_uses_per_customer > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (discount_type <> 'percent' OR value <= 100),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS pos_coupons_code_idx ON pos_coupons (company_id, upper(code));

-- ─── Combos ─────────────────────────────────────────────────────────────────
-- «Café + sánduche por $3,00»: si el carrito tiene el juego completo, ese juego se cobra al precio del combo
-- (sin IVA, como los precios de los productos).
CREATE TABLE IF NOT EXISTS pos_combos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  price NUMERIC(12,2) NOT NULL CHECK (price > 0),
  starts_on DATE,
  ends_on DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, name),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);
CREATE TABLE IF NOT EXISTS pos_combo_items (
  combo_id UUID NOT NULL REFERENCES pos_combos(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (combo_id, product_id)
);

-- ─── Promociones aplicadas a cada venta ────────────────────────────────────
-- Cupón o combo, con el ahorro que dio. Al anular la venta se marca revertida (el cupón vuelve a contar libre).
CREATE TABLE IF NOT EXISTS pos_sale_promotions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  kind VARCHAR(8) NOT NULL CHECK (kind IN ('coupon', 'combo')),
  coupon_id UUID REFERENCES pos_coupons(id),
  combo_id UUID REFERENCES pos_combos(id),
  customer_id UUID REFERENCES customers(id),
  name VARCHAR(160) NOT NULL,
  times NUMERIC(14,3) NOT NULL DEFAULT 1,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  reverted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pos_sale_promotions_coupon_idx ON pos_sale_promotions (coupon_id) WHERE reverted_at IS NULL;
CREATE INDEX IF NOT EXISTS pos_sale_promotions_sale_idx ON pos_sale_promotions (sale_id);
