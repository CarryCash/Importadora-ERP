-- POS: fondo fijo por caja y apertura con conteo a ciegas (D64, 2026-12-06).
-- opening_fund: lo que el administrador deja en cada caja para dar vuelto (NULL = sin fondo fijo).
-- Al abrir, el cajero cuenta sin ver cuánto debería haber; se guarda lo esperado y la diferencia.
-- Con diferencia, la apertura la aprueba un supervisor con su clave (opening_approved_by).
ALTER TABLE pos_terminals ADD COLUMN IF NOT EXISTS opening_fund NUMERIC(12,2);
ALTER TABLE pos_terminals DROP CONSTRAINT IF EXISTS pos_terminals_opening_fund_check;
ALTER TABLE pos_terminals ADD CONSTRAINT pos_terminals_opening_fund_check CHECK (opening_fund IS NULL OR opening_fund >= 0);

ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS expected_opening NUMERIC(12,2);
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS opening_difference NUMERIC(12,2);
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS opening_approved_by UUID REFERENCES users(id);
