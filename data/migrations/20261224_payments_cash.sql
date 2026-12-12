-- Cobros, medios de pago y caja como tesorería operativa (D52, 2026-12-06, aprobado por el propietario).

-- ─── Medios de pago ─────────────────────────────────────────────────────────
-- Depósito bancario como tipo propio (banco y referencia).
ALTER TABLE payment_methods DROP CONSTRAINT IF EXISTS payment_methods_kind_check;
ALTER TABLE payment_methods ADD CONSTRAINT payment_methods_kind_check
  CHECK (kind IN ('cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other'));
ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check
  CHECK (method IN ('cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other', 'credit', 'credit_note'));
ALTER TABLE receivable_payments DROP CONSTRAINT IF EXISTS receivable_payments_method_check;
ALTER TABLE receivable_payments ADD CONSTRAINT receivable_payments_method_check
  CHECK (method IN ('cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other', 'credit_note', 'return'));

-- Comprobantes (foto o PDF de la transferencia, respaldo de un egreso). Se guardan en la base.
CREATE TABLE IF NOT EXISTS pos_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  file_name VARCHAR(160) NOT NULL,
  mime_type VARCHAR(80) NOT NULL,
  size_bytes INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Datos de la operación. De la tarjeta solo marca, últimos 4 dígitos, autorización, lote y datáfono:
-- nunca el número completo (la caja registra, no procesa pagos).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_payments', 'receivable_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS bank_name VARCHAR(80)', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS card_brand VARCHAR(30)', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS card_last4 CHAR(4) CHECK (card_last4 ~ ''^[0-9]{4}$'')', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS authorization_code VARCHAR(30)', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS card_batch VARCHAR(30)', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS card_terminal VARCHAR(40)', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS attachment_id UUID REFERENCES pos_attachments(id)', t);
  END LOOP;
END $$;

-- Una misma transferencia, depósito o autorización de tarjeta no se registra dos veces en la empresa.
CREATE TABLE IF NOT EXISTS payment_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  op_kind VARCHAR(10) NOT NULL CHECK (op_kind IN ('bank', 'card', 'cheque')),
  op_key TEXT NOT NULL,
  source_type VARCHAR(20) NOT NULL,
  source_id UUID NOT NULL,
  label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, op_kind, op_key)
);
CREATE INDEX IF NOT EXISTS payment_operations_source_idx ON payment_operations(source_id);

-- ─── Anticipos del cliente ──────────────────────────────────────────────────
-- Pago sin venta: queda como saldo a favor (nota de crédito interna) que se aplica en cobros futuros.
ALTER TABLE customer_credit_notes ADD COLUMN IF NOT EXISTS origin VARCHAR(20) NOT NULL DEFAULT 'return';
CREATE TABLE IF NOT EXISTS customer_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id),
  advance_number VARCHAR(30) NOT NULL,
  amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL CHECK (method IN ('cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other')),
  payment_method_id UUID REFERENCES payment_methods(id),
  reference VARCHAR(100),
  bank_name VARCHAR(80),
  card_brand VARCHAR(30),
  card_last4 CHAR(4) CHECK (card_last4 ~ '^[0-9]{4}$'),
  authorization_code VARCHAR(30),
  card_batch VARCHAR(30),
  card_terminal VARCHAR(40),
  attachment_id UUID REFERENCES pos_attachments(id),
  tendered_amount NUMERIC(15,2),
  notes VARCHAR(300),
  cash_session_id UUID REFERENCES cash_sessions(id),
  credit_note_id UUID NOT NULL REFERENCES customer_credit_notes(id),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, advance_number)
);
CREATE INDEX IF NOT EXISTS customer_advances_session_idx ON customer_advances(cash_session_id);

-- ─── Caja y turnos ──────────────────────────────────────────────────────────
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS opening_detail JSONB;
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS difference_reason TEXT;
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS difference_approved_by UUID;
-- Relevo: el cajero que sale entrega el efectivo contado al que entra (fondo de su apertura).
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS handover_to UUID;
ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS handover_from_session UUID REFERENCES cash_sessions(id);

-- Diferencia de cierre por encima de este valor: además de justificarla, la aprueba un supervisor.
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS difference_approval_amount NUMERIC(12,2) NOT NULL DEFAULT 5;

-- Movimientos: retiro parcial, gasto menor y pago autorizado, con respaldo y quién autorizó.
ALTER TABLE cash_movements DROP CONSTRAINT IF EXISTS cash_movements_movement_type_check;
ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_movement_type_check
  CHECK (movement_type IN ('cash_in', 'cash_out', 'withdrawal', 'expense', 'payout'));
ALTER TABLE cash_movements ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'manual';
ALTER TABLE cash_movements ADD COLUMN IF NOT EXISTS reference VARCHAR(100);
ALTER TABLE cash_movements ADD COLUMN IF NOT EXISTS authorized_by UUID;
ALTER TABLE cash_movements ADD COLUMN IF NOT EXISTS attachment_id UUID REFERENCES pos_attachments(id);
-- Los movimientos son inmutables: los antiguos (source = manual) se clasifican al leerlos por su motivo («Devolución …», «Cobro …»).

-- Arqueos parciales: se cuenta a mitad del turno y queda la diferencia de ese momento.
CREATE TABLE IF NOT EXISTS cash_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES cash_sessions(id),
  expected_cash NUMERIC(15,2) NOT NULL,
  counted_cash NUMERIC(15,2) NOT NULL CHECK (counted_cash >= 0),
  difference NUMERIC(15,2) NOT NULL,
  count_detail JSONB,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_counts_session_idx ON cash_counts(session_id);

-- Incidencias del turno.
CREATE TABLE IF NOT EXISTS cash_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES cash_sessions(id),
  description TEXT NOT NULL CHECK (length(trim(description)) > 0),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_incidents_session_idx ON cash_incidents(session_id);

-- Autorizaciones nuevas: pago autorizado desde la caja y diferencia de cierre.
ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check
  CHECK (action IN ('discount', 'return', 'credit', 'price', 'inactive', 'below_cost', 'payout', 'difference')) NOT VALID;
