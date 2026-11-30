-- POS separado del ERP (2026-11-29): cada cajero tiene una caja asignada y turnos de 8 horas
-- contados desde la apertura de la caja.

-- 1. Asignación: un cajero (usuario) → una caja de su empresa.
CREATE TABLE IF NOT EXISTS pos_cashier_assignments (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  terminal_id UUID NOT NULL REFERENCES pos_terminals(id) ON DELETE CASCADE,
  assigned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX IF NOT EXISTS pos_cashier_assignments_terminal_idx ON pos_cashier_assignments(terminal_id);

-- 2. Duración del turno (horas) por empresa.
ALTER TABLE pos_settings
  ADD COLUMN IF NOT EXISTS shift_hours NUMERIC(4,2) NOT NULL DEFAULT 8 CHECK (shift_hours BETWEEN 1 AND 24);

-- 3. Fin del turno de cada sesión: apertura + horas de turno vigentes al abrir.
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS shift_ends_at TIMESTAMPTZ;
-- Solo las abiertas: las cerradas son inmutables (trigger pos_guard_closed_session) y ya no lo necesitan.
UPDATE cash_sessions SET shift_ends_at = opened_at + interval '8 hours' WHERE shift_ends_at IS NULL AND status = 'open';

COMMENT ON COLUMN cash_sessions.shift_ends_at IS 'Fin del turno: desde esta hora la caja no vende y debe cerrarse.';
