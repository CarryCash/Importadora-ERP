-- Compra nacional cuadrada con la factura del proveedor (D36, 2026-12-04, aprobado por el propietario).
-- Subtotal por tarifa de IVA, IVA y total calculados de las líneas, y el total impreso en la factura
-- (si el usuario lo escribe) para detectar diferencias. Base para lo que se le debe al proveedor.
ALTER TABLE goods_receipts
  ADD COLUMN IF NOT EXISTS supplier_invoice_subtotal_taxed NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS supplier_invoice_subtotal_zero NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS supplier_invoice_tax NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS supplier_invoice_total NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS supplier_invoice_declared_total NUMERIC(14, 2);

-- Cuarentena (D36): decisión tomada sobre cada lote retenido (liberar, devolver al proveedor o dar de baja).
CREATE TABLE IF NOT EXISTS quarantine_resolutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  inventory_id UUID NOT NULL REFERENCES inventory(id),
  batch_id UUID NOT NULL REFERENCES product_batches(id),
  product_id UUID NOT NULL REFERENCES products(id),
  action VARCHAR(20) NOT NULL CHECK (action IN ('release', 'return', 'write_off')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  target_warehouse_id UUID REFERENCES warehouses(id),
  supplier_id UUID REFERENCES suppliers(id),
  document VARCHAR(60),
  reason VARCHAR(300) NOT NULL,
  unit_cost NUMERIC(14, 4),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS quarantine_resolutions_company_idx ON quarantine_resolutions(company_id, created_at DESC);
