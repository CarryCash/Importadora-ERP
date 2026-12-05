-- Importaciones rehechas (D40, 2026-12-05, aprobado por el propietario): estados con orden fijo,
-- anulación con motivo, notas, y el seguimiento del embarque (antes «Embarques y aduana», pantalla
-- aparte) dentro de la importación. Se reutiliza logistics_import_expeditions (uno por importación),
-- con sus eventos y documentos.
ALTER TABLE imports
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason VARCHAR(300);

CREATE INDEX IF NOT EXISTS imports_company_status_idx ON imports(company_id, status);
