-- POS: datáfono integrado (D67, 2026-12-07, aprobado por el propietario; con Datafast y Medianet).
-- Cada cobro con tarjeta en una caja con datáfono es un «intento»: el servidor lo crea, el agente
-- local lo manda al datáfono y él mismo informa la respuesta firmada con el secreto del dispositivo.
-- La venta solo acepta un pago con tarjeta si su intento quedó aprobado, por el mismo monto y sin usar.
-- El número de la tarjeta nunca llega al ERP: solo marca, últimos 4, autorización, referencia y lote.

CREATE TABLE IF NOT EXISTS pos_card_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  cash_session_id UUID NOT NULL REFERENCES cash_sessions(id),
  terminal_id UUID NOT NULL REFERENCES pos_terminals(id),
  device_id UUID NOT NULL REFERENCES pos_devices(id),
  -- Datáfono dentro de la caja (una caja puede tener uno de Datafast y otro de Medianet).
  card_terminal_key VARCHAR(20) NOT NULL,
  card_terminal_label VARCHAR(60) NOT NULL,
  provider VARCHAR(20) NOT NULL CHECK (provider IN ('simulator', 'datafast', 'medianet')),
  environment VARCHAR(12) NOT NULL CHECK (environment IN ('test', 'production')),
  -- sale: cobro; void: anulación (mismo día, antes del cierre de lote) o reverso de un cobro.
  kind VARCHAR(10) NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale', 'void')),
  parent_id UUID REFERENCES pos_card_intents(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  -- Corriente o diferido (con o sin intereses) a N meses.
  credit_type VARCHAR(24) NOT NULL DEFAULT 'current' CHECK (credit_type IN ('current', 'deferred_interest', 'deferred_no_interest')),
  months INTEGER NOT NULL DEFAULT 0 CHECK (months BETWEEN 0 AND 48),
  status VARCHAR(12) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'declined', 'cancelled', 'error', 'unknown', 'reversed', 'voided')),
  response_code VARCHAR(20),
  response_message VARCHAR(200),
  authorization_code VARCHAR(30),
  reference VARCHAR(60),
  batch VARCHAR(30),
  card_brand VARCHAR(30),
  card_last4 VARCHAR(4) CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  card_type VARCHAR(10) CHECK (card_type IS NULL OR card_type IN ('credit', 'debit')),
  -- Cómo se autenticó el cliente: PIN, firma, sin contacto sin verificación.
  cvm VARCHAR(12) CHECK (cvm IS NULL OR cvm IN ('pin', 'signature', 'none')),
  acquirer VARCHAR(40),
  -- Texto del voucher que devuelve el datáfono (para imprimir y reimprimir).
  receipt_lines JSONB,
  sale_id UUID REFERENCES sales(id),
  used_at TIMESTAMPTZ,
  -- Quién reversó o anuló y por qué (reverso automático si la venta no se registró).
  reversal_reason VARCHAR(200),
  requested_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pos_card_intents_company ON pos_card_intents(company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_card_intents_session ON pos_card_intents(cash_session_id);
CREATE INDEX IF NOT EXISTS idx_pos_card_intents_sale ON pos_card_intents(sale_id);
-- Una sola anulación aprobada por cobro.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_card_intents_void ON pos_card_intents(parent_id) WHERE kind = 'void' AND status = 'approved';

-- Cada pago con tarjeta dice de dónde vino: del datáfono integrado o registrado a mano (contingencia).
ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS card_intent_id UUID REFERENCES pos_card_intents(id);
ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS card_source VARCHAR(12);
ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS sale_payments_card_source_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_card_source_check CHECK (card_source IS NULL OR card_source IN ('integrated', 'manual'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_payments_card_intent ON sale_payments(card_intent_id) WHERE card_intent_id IS NOT NULL;
-- Registro manual en una caja con datáfono: supervisor que lo autorizó y motivo.
ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS manual_authorization_id UUID REFERENCES pos_authorizations(id);
ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS manual_reason VARCHAR(200);

-- Autorización de supervisor para registrar una tarjeta a mano cuando el datáfono no funciona.
ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check
  CHECK (action IN ('discount', 'return', 'credit', 'price', 'inactive', 'below_cost', 'payout', 'difference', 'void', 'card_manual'));
