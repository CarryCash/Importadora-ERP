-- Bodega reducida y enfocada en Ecuador (2026-12-01, aprobado por el propietario).

-- Factura del proveedor nacional en la recepción (respaldo de la compra y del crédito tributario de IVA).
ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS supplier_invoice_number VARCHAR(17);
ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS supplier_invoice_date DATE;
ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS supplier_invoice_authorization VARCHAR(49);

-- Dirección de la bodega: punto de partida de la guía de remisión.
ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS address TEXT;

-- Guía de remisión (SRI): acompaña el traslado de mercadería por despacho a clientes o transferencia
-- entre bodegas. La numeración es por establecimiento y punto de emisión (001-001-000000001).
CREATE TABLE IF NOT EXISTS remission_guides (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  guide_number VARCHAR(17) NOT NULL,
  source_type VARCHAR(16) NOT NULL CHECK (source_type IN ('dispatch', 'transfer')),
  source_id UUID NOT NULL,
  reason VARCHAR(40) NOT NULL,
  carrier_name VARCHAR(160) NOT NULL,
  carrier_id_type VARCHAR(10) NOT NULL CHECK (carrier_id_type IN ('RUC', 'CEDULA', 'PASAPORTE')),
  carrier_id VARCHAR(20) NOT NULL,
  vehicle_plate VARCHAR(10) NOT NULL,
  origin_address TEXT NOT NULL,
  destination_address TEXT NOT NULL,
  recipient_name VARCHAR(180),
  recipient_id VARCHAR(20),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reference VARCHAR(60),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, guide_number),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS remission_guides_source_idx ON remission_guides(company_id, source_type, source_id);
