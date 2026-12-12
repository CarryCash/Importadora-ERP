-- Devoluciones de clientes en el POS y notas de crédito internas (D38, 2026-12-04, aprobado por el propietario).
-- Se reutilizan returns / return_items (dirección 'customer'). El reembolso es en efectivo desde la caja
-- abierta (egreso en cash_movements) o con una nota de crédito interna (saldo a favor del cliente),
-- que se usa como forma de pago en una próxima venta. La nota de crédito electrónica del SRI llega al final.

ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS refund_method VARCHAR(20) CHECK (refund_method IN ('cash', 'credit_note')),
  ADD COLUMN IF NOT EXISTS cash_session_id UUID REFERENCES cash_sessions(id),
  ADD COLUMN IF NOT EXISTS authorized_by UUID REFERENCES users(id);
ALTER TABLE return_items ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(14, 2);

CREATE TABLE IF NOT EXISTS customer_credit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id),
  credit_number VARCHAR(30) NOT NULL,
  return_id UUID REFERENCES returns(id),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  balance NUMERIC(14, 2) NOT NULL CHECK (balance >= 0 AND balance <= amount),
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'used', 'void')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, credit_number)
);
CREATE INDEX IF NOT EXISTS customer_credit_notes_open_idx ON customer_credit_notes(company_id, customer_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS customer_credit_note_uses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id UUID NOT NULL REFERENCES customer_credit_notes(id),
  sale_id UUID NOT NULL REFERENCES sales(id),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  reverted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Pago con nota de crédito.
ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS credit_note_id UUID REFERENCES customer_credit_notes(id);
ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check
  CHECK (method = ANY (ARRAY['cash', 'card', 'transfer', 'mobile_payment', 'cheque', 'other', 'credit', 'credit_note'])) NOT VALID;

-- El supervisor también autoriza devoluciones en la caja.
ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check CHECK (action IN ('discount', 'return')) NOT VALID;

-- Anulación de pedidos de despacho desde Bodega.
ALTER TABLE fulfillment_orders
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason VARCHAR(300);
