-- El administrador configura desde la UI (D22): datos tributarios de la empresa,
-- sucursales con su código de establecimiento SRI y formas de pago (2026-11-29).

-- 1. Datos tributarios de la empresa (los que exige un comprobante en Ecuador).
ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS sri_regime VARCHAR(30) NOT NULL DEFAULT 'GENERAL'
    CHECK (sri_regime IN ('GENERAL', 'RIMPE_EMPRENDEDOR', 'RIMPE_NEGOCIO_POPULAR')),
  ADD COLUMN IF NOT EXISTS accounting_required BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS special_taxpayer BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS special_taxpayer_resolution VARCHAR(40),
  ADD COLUMN IF NOT EXISTS withholding_agent_resolution VARCHAR(40),
  ADD COLUMN IF NOT EXISTS main_address TEXT,
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS email VARCHAR(160);

COMMENT ON COLUMN companies.withholding_agent_resolution IS 'Resolución de agente de retención (NAC-DNCRASC20-…), si la empresa fue designada.';

-- 2. Sucursales: código de establecimiento del SRI (3 dígitos) y teléfono.
ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS establishment_code CHAR(3) CHECK (establishment_code ~ '^[0-9]{3}$'),
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40);
WITH numbered AS (
  SELECT id, lpad((row_number() OVER (PARTITION BY company_id ORDER BY (code = 'MATRIZ') DESC, created_at))::text, 3, '0') code
  FROM branches WHERE establishment_code IS NULL
)
UPDATE branches b SET establishment_code = n.code FROM numbered n WHERE n.id = b.id
  AND NOT EXISTS (SELECT 1 FROM branches x WHERE x.company_id = b.company_id AND x.establishment_code = n.code);
CREATE UNIQUE INDEX IF NOT EXISTS branches_company_establishment_uq ON branches(company_id, establishment_code) WHERE establishment_code IS NOT NULL;

-- 3. Formas de pago configurables. `kind` decide la lógica (el efectivo cuenta en el arqueo);
--    `sri_code` es la forma de pago del comprobante electrónico (tabla del SRI).
CREATE TABLE IF NOT EXISTS payment_methods (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('cash', 'card', 'transfer', 'mobile_payment', 'cheque', 'other')),
  sri_code CHAR(2) NOT NULL CHECK (sri_code ~ '^[0-9]{2}$'),
  requires_reference BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_methods_company_name_uq ON payment_methods(company_id, lower(name));
-- Una sola forma de pago en efectivo por empresa (el arqueo de caja la usa).
CREATE UNIQUE INDEX IF NOT EXISTS payment_methods_one_cash ON payment_methods(company_id) WHERE kind = 'cash';

INSERT INTO payment_methods(company_id, name, kind, sri_code, requires_reference, sort_order)
SELECT c.id, m.name, m.kind, m.sri_code, m.requires_reference, m.sort_order
FROM companies c CROSS JOIN (VALUES
  ('Efectivo', 'cash', '01', false, 10),
  ('Tarjeta de débito', 'card', '16', true, 20),
  ('Tarjeta de crédito', 'card', '19', true, 30),
  ('Transferencia bancaria', 'transfer', '20', true, 40),
  ('DeUna / pago móvil', 'mobile_payment', '20', true, 50),
  ('Cheque', 'cheque', '20', true, 60)
) AS m(name, kind, sri_code, requires_reference, sort_order)
ON CONFLICT DO NOTHING;

-- 4. Cada pago guarda la forma de pago elegida; `method` sigue siendo el tipo (para el arqueo y reportes).
ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS payment_method_id UUID REFERENCES payment_methods(id) ON DELETE SET NULL;
ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check
  CHECK (method IN ('cash', 'card', 'transfer', 'mobile_payment', 'cheque', 'other', 'credit'));
