-- Costeo ecuatoriano completo de importaciones (D41, 2026-12-05, aprobado por el propietario).

-- Criterio de reparto del flete y el seguro, y datos de la declaración aduanera.
ALTER TABLE imports
  ADD COLUMN IF NOT EXISTS allocation_basis VARCHAR(10) NOT NULL DEFAULT 'fob' CHECK (allocation_basis IN ('fob', 'weight', 'volume', 'units')),
  ADD COLUMN IF NOT EXISTS specific_duty_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS safeguard_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ice_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customs_regime VARCHAR(10),
  ADD COLUMN IF NOT EXISTS inspection_channel VARCHAR(20) CHECK (inspection_channel IN ('automatic', 'electronic', 'documentary', 'physical')),
  ADD COLUMN IF NOT EXISTS senae_liquidation_number VARCHAR(60),
  ADD COLUMN IF NOT EXISTS taxes_paid_at DATE,
  ADD COLUMN IF NOT EXISTS post_receipt_costs NUMERIC(14, 2) NOT NULL DEFAULT 0;

-- Peso, volumen y tributos por línea.
ALTER TABLE import_items
  ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(14, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS volume_m3 NUMERIC(14, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS specific_duty_unit NUMERIC(14, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS specific_duty_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS safeguard_rate NUMERIC(6, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS safeguard_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ice_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS post_receipt_amount NUMERIC(14, 2) NOT NULL DEFAULT 0;

-- Gastos de la importación, uno por factura: agente de aduana, almacenaje, transporte, demoraje…
-- Antes de recibir se suman a la liquidación; después de recibir ajustan el costo de lo recibido.
CREATE TABLE IF NOT EXISTS import_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  import_id UUID NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  concept VARCHAR(30) NOT NULL,
  description VARCHAR(300),
  supplier_id UUID REFERENCES suppliers(id),
  supplier_name VARCHAR(200),
  invoice_number VARCHAR(40),
  invoice_date DATE,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  iva_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  iva_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  basis VARCHAR(10) NOT NULL DEFAULT 'fob' CHECK (basis IN ('fob', 'weight', 'volume', 'units')),
  after_receipt BOOLEAN NOT NULL DEFAULT false,
  sold_share NUMERIC(14, 2),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS import_costs_import_idx ON import_costs(import_id);
