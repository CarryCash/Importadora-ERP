-- D89: Recepción rápida de equipos desde la Caja (reemplaza el papelito pegado en el equipo).
--   La cajera registra nombre, teléfono (opcional), equipo, trabajo, valor y si quedó cancelado o con abono;
--   imprime la etiqueta para el equipo y el comprobante del cliente. El técnico completa la revisión en el ERP.
--   Los cobros de reparación entran a la caja (cuadre por forma de pago y efectivo esperado) y no se borran.

-- El cliente puede no dejar su número.
ALTER TABLE repair_orders ALTER COLUMN contact_phone DROP NOT NULL;

-- Dónde se recibió el equipo y la revisión que completa el técnico después (una sola vez).
ALTER TABLE repair_orders ADD COLUMN IF NOT EXISTS intake_source VARCHAR(10) NOT NULL DEFAULT 'erp';
ALTER TABLE repair_orders DROP CONSTRAINT IF EXISTS repair_orders_intake_source_check;
ALTER TABLE repair_orders ADD CONSTRAINT repair_orders_intake_source_check CHECK (intake_source IN ('erp', 'pos'));
ALTER TABLE repair_orders ADD COLUMN IF NOT EXISTS intake_reviewed_at TIMESTAMPTZ;
ALTER TABLE repair_orders ADD COLUMN IF NOT EXISTS intake_reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL;
-- Lo que falta por hacer (lo escribe el técnico; lo ve la cajera cuando el cliente pregunta).
ALTER TABLE repair_orders ADD COLUMN IF NOT EXISTS pending_work TEXT;
CREATE INDEX IF NOT EXISTS repair_orders_qr_idx ON repair_orders (qr_token);

-- Cobros de la reparación en la caja: abono al recibir y saldo al entregar.
CREATE TABLE IF NOT EXISTS repair_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('advance', 'balance')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL,
  payment_method_id UUID REFERENCES payment_methods(id) ON DELETE SET NULL,
  reference VARCHAR(120),
  bank_name VARCHAR(120),
  card_brand VARCHAR(40),
  card_last4 VARCHAR(4),
  authorization_code VARCHAR(40),
  card_batch VARCHAR(40),
  card_terminal VARCHAR(40),
  attachment_id UUID,
  tendered_amount NUMERIC(12,2),
  cash_session_id UUID REFERENCES cash_sessions(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS repair_payments_order_idx ON repair_payments (order_id, created_at);
CREATE INDEX IF NOT EXISTS repair_payments_session_idx ON repair_payments (cash_session_id);

-- Un cobro registrado no se cambia ni se borra (cuadra con la caja).
CREATE OR REPLACE FUNCTION repair_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.cash_session_id IS NULL AND OLD.cash_session_id IS NOT NULL
     AND NEW.id = OLD.id AND NEW.amount = OLD.amount AND NEW.method = OLD.method AND NEW.kind = OLD.kind THEN
    RETURN NEW; -- solo al borrar la sesión de caja (ON DELETE SET NULL)
  END IF;
  RAISE EXCEPTION 'Los cobros de servicio técnico no se pueden modificar ni borrar.';
END $$;
DROP TRIGGER IF EXISTS repair_payments_immutable ON repair_payments;
CREATE TRIGGER repair_payments_immutable BEFORE UPDATE OR DELETE ON repair_payments
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION repair_payments_guard();
