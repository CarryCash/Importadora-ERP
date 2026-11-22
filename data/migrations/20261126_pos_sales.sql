-- Etapa 2.3 — Venta y anulación desde el POS (docs/pos/DISENO_POS.md §3).
-- Responsable, fecha y motivo de la anulación de una venta.

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

COMMENT ON COLUMN sales.void_reason IS 'Motivo de la anulación (obligatorio en el POS).';
