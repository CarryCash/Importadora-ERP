-- Ventas del POS «para entregar» (D37, 2026-12-04, aprobado por el propietario).
-- El cajero marca la venta para entrega a domicilio (con cliente registrado y dirección);
-- la venta aparece en Bodega → Despacho → Ventas por despachar y sale con guía de remisión.
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS delivery_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_address VARCHAR(300),
  ADD COLUMN IF NOT EXISTS delivery_city VARCHAR(100),
  ADD COLUMN IF NOT EXISTS delivery_phone VARCHAR(20),
  ADD COLUMN IF NOT EXISTS delivery_notes VARCHAR(300);

CREATE INDEX IF NOT EXISTS sales_delivery_pending_idx ON sales(company_id) WHERE delivery_required;
