-- POS, Fase C: caja profesional (D59, 2026-12-06, aprobada por el propietario).
-- Cuentas de dinero, forma de pago con cuenta de destino, comisión y cuadre al cierre.

-- ─── Cuentas de dinero ──────────────────────────────────────────────────────
-- A dónde llega lo que se cobra: cuenta bancaria, procesador de tarjetas, billetera o caja fuerte.
CREATE TABLE IF NOT EXISTS money_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('bank', 'processor', 'wallet', 'vault', 'other')),
  bank_name VARCHAR(80),
  -- Número de la cuenta propia de la empresa (no de clientes ni tarjetas).
  account_number VARCHAR(40),
  notes VARCHAR(300),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);

-- ─── Forma de pago: cuenta, comisión y cuadre ──────────────────────────────
ALTER TABLE payment_methods ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES money_accounts(id);
ALTER TABLE payment_methods ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(6,3) NOT NULL DEFAULT 0
  CHECK (commission_percent >= 0 AND commission_percent <= 100);
ALTER TABLE payment_methods ADD COLUMN IF NOT EXISTS commission_fixed NUMERIC(12,2) NOT NULL DEFAULT 0
  CHECK (commission_fixed >= 0);
-- El cajero declara al cerrar cuánto dice el datáfono, la app o los comprobantes de esta forma de pago.
ALTER TABLE payment_methods ADD COLUMN IF NOT EXISTS reconcile_at_close BOOLEAN NOT NULL DEFAULT false;
-- Las tarjetas se cuadran por defecto (cierre del datáfono); el admin puede cambiarlo.
UPDATE payment_methods SET reconcile_at_close = true WHERE kind = 'card' AND reconcile_at_close = false;

-- ─── Cuadre del cierre por forma de pago ───────────────────────────────────
-- Foto de cada cierre: lo esperado según el sistema, lo declarado, la diferencia, la comisión y el neto
-- que debe llegar a la cuenta. Se guardan nombre y cuenta para que el historial no cambie si después se editan.
CREATE TABLE IF NOT EXISTS cash_session_methods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES cash_sessions(id) ON DELETE CASCADE,
  payment_method_id UUID REFERENCES payment_methods(id),
  method_name VARCHAR(60) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  operations INT NOT NULL DEFAULT 0,
  expected NUMERIC(14,2) NOT NULL DEFAULT 0,
  declared NUMERIC(14,2),
  difference NUMERIC(14,2),
  commission NUMERIC(14,2) NOT NULL DEFAULT 0,
  net NUMERIC(14,2) NOT NULL DEFAULT 0,
  account_id UUID REFERENCES money_accounts(id),
  account_name VARCHAR(80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (session_id, payment_method_id)
);
CREATE INDEX IF NOT EXISTS cash_session_methods_company_idx ON cash_session_methods (company_id, created_at);
