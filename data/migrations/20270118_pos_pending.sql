-- D79: Pendientes menores del POS (aprobado por el propietario el 2026-12-12, «en una etapa»).
--   22. Atajos de teclado configurables (empresa y, si hace falta, por caja).
--   23. Historial visible de cambios de configuración (permiso settings.history).
--   24. Dirección del cliente elegida en la caja (queda en la venta, la factura y la guía).
--   25. Margen mínimo como regla de precio y orden de prioridad de precios configurable.
--   26. Sin conexión ampliado: crédito, vales, series y apertura de la caja sin servidor.
--   27. Varios adquirentes por tarjeta: enrutamiento por marca, tipo y plazo.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('settings.history', 'Configuración', 'Ver el historial de cambios de configuración')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'settings.history', r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'auditor'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

-- 22. Atajos: {"charge": "F9", ...}. Vacío = los de fábrica. En la caja, null = los de la empresa.
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS shortcuts JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pos_terminals ADD COLUMN IF NOT EXISTS shortcuts JSONB;

-- 24. Dirección de la venta.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_address_id UUID REFERENCES customer_addresses(id);

-- 25. Margen mínimo (sobre el costo) y orden de los precios.
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS min_margin_percent NUMERIC(6,2) NOT NULL DEFAULT 0;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS min_margin_action VARCHAR(10) NOT NULL DEFAULT 'authorize';
ALTER TABLE pos_settings DROP CONSTRAINT IF EXISTS pos_settings_min_margin_action_check;
ALTER TABLE pos_settings ADD CONSTRAINT pos_settings_min_margin_action_check CHECK (min_margin_action IN ('authorize', 'block'));
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS price_priority JSONB NOT NULL DEFAULT '["customer", "assigned", "segment", "branch"]'::jsonb;
-- lowest: gana el menor entre el precio del cliente y la promoción (como hasta ahora).
-- promotion: si hay promoción, gana la promoción. customer: si el cliente tiene precio propio, gana ese.
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS promotion_mode VARCHAR(10) NOT NULL DEFAULT 'lowest';
ALTER TABLE pos_settings DROP CONSTRAINT IF EXISTS pos_settings_promotion_mode_check;
ALTER TABLE pos_settings ADD CONSTRAINT pos_settings_promotion_mode_check CHECK (promotion_mode IN ('lowest', 'promotion', 'customer'));

CREATE TABLE IF NOT EXISTS pos_min_margin_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  category_id UUID REFERENCES product_categories(id) ON DELETE CASCADE,
  brand_id UUID REFERENCES product_brands(id) ON DELETE CASCADE,
  min_percent NUMERIC(6,2) NOT NULL CHECK (min_percent >= 0 AND min_percent <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((category_id IS NULL) <> (brand_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS pos_min_margin_rules_category_uq ON pos_min_margin_rules(company_id, category_id) WHERE category_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pos_min_margin_rules_brand_uq ON pos_min_margin_rules(company_id, brand_id) WHERE brand_id IS NOT NULL;

-- La autorización «bajo el margen» usa el mismo flujo que «bajo el costo».

-- 26. Sin conexión ampliado (todo apagado por defecto: lo enciende el admin).
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_credit_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_vouchers_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_serials_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_open_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_open_hours INTEGER NOT NULL DEFAULT 72;
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS opened_offline BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS offline_synced_at TIMESTAMPTZ;

-- 27. Enrutamiento de tarjetas: la primera regla activa (por prioridad) que coincide decide el adquirente.
CREATE TABLE IF NOT EXISTS pos_card_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  priority INTEGER NOT NULL DEFAULT 100,
  -- null = cualquiera
  card_brand VARCHAR(20) CHECK (card_brand IS NULL OR card_brand IN ('visa', 'mastercard', 'diners', 'discover', 'amex', 'other')),
  card_type VARCHAR(10) CHECK (card_type IS NULL OR card_type IN ('credit', 'debit')),
  credit_mode VARCHAR(10) CHECK (credit_mode IS NULL OR credit_mode IN ('current', 'deferred')),
  provider VARCHAR(20) NOT NULL CHECK (provider IN ('simulator', 'datafast', 'medianet')),
  -- Forma de pago con la que queda la venta (su cuenta de dinero y comisión cuadran la liquidación).
  payment_method_id UUID REFERENCES payment_methods(id),
  deferred_months INTEGER[] NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pos_card_routes_company_idx ON pos_card_routes(company_id, priority);

ALTER TABLE pos_card_intents ADD COLUMN IF NOT EXISTS route_id UUID REFERENCES pos_card_routes(id) ON DELETE SET NULL;
ALTER TABLE pos_card_intents ADD COLUMN IF NOT EXISTS payment_method_id UUID REFERENCES payment_methods(id);
ALTER TABLE pos_card_intents ADD COLUMN IF NOT EXISTS requested_brand VARCHAR(20);
ALTER TABLE pos_card_intents ADD COLUMN IF NOT EXISTS requested_card_type VARCHAR(10);

-- 24. Texto de una dirección del cliente (factura, guía y despacho usan la elegida en la venta).
CREATE OR REPLACE FUNCTION customer_address_text(a customer_addresses) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT NULLIF(concat_ws(', ',
    NULLIF(trim(concat_ws(' ', a.street, a.street_number, CASE WHEN COALESCE(a.intersection, '') <> '' THEN 'y ' || a.intersection END)), ''),
    NULLIF(a.city, ''), NULLIF(a.province, '')), '')
$$;
