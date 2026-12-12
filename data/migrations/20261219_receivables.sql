-- Finanzas, etapa 2: ventas a crédito y cuentas por cobrar (D47, 2026-12-06, aprobado por el propietario).
-- Se enciende por empresa (Configuración → «Vendo a crédito», company_settings.settings.creditSales);
-- viene apagado: un negocio que solo vende al contado no ve nada de esto.

-- Una deuda por cada venta a crédito: la parte de la venta que el cliente no pagó en la caja.
CREATE TABLE IF NOT EXISTS receivables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id),
  customer_id UUID NOT NULL REFERENCES customers(id),
  sale_id UUID NOT NULL UNIQUE REFERENCES sales(id),
  document_number VARCHAR(40) NOT NULL,
  document_date DATE NOT NULL,
  due_date DATE NOT NULL,
  total NUMERIC(14, 2) NOT NULL CHECK (total > 0),
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'void')),
  authorized_by UUID REFERENCES users(id),
  voided_at TIMESTAMPTZ,
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS receivables_company_status_idx ON receivables(company_id, status, due_date);
CREATE INDEX IF NOT EXISTS receivables_customer_idx ON receivables(customer_id) WHERE status IN ('open', 'partial');

-- Cobros (abonos) y lo que baja la deuda por devoluciones. Los cobros en efectivo en la caja
-- entran al arqueo como ingreso de la sesión (cash_movements).
CREATE TABLE IF NOT EXISTS receivable_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id),
  receivable_id UUID NOT NULL REFERENCES receivables(id),
  payment_number VARCHAR(30) NOT NULL,
  payment_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL CHECK (method IN ('cash', 'card', 'transfer', 'mobile_payment', 'cheque', 'other', 'credit_note', 'return')),
  payment_method_id UUID REFERENCES payment_methods(id),
  reference VARCHAR(100),
  notes VARCHAR(300),
  cash_session_id UUID REFERENCES cash_sessions(id),
  return_id UUID REFERENCES returns(id),
  voided_at TIMESTAMPTZ,
  voided_by UUID REFERENCES users(id),
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, payment_number)
);
CREATE INDEX IF NOT EXISTS receivable_payments_receivable_idx ON receivable_payments(receivable_id);
CREATE INDEX IF NOT EXISTS receivable_payments_date_idx ON receivable_payments(company_id, payment_date) WHERE voided_at IS NULL;

-- El supervisor autoriza en la caja una venta que pasa el cupo o de un cliente con deudas vencidas.
ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check CHECK (action IN ('discount', 'return', 'credit')) NOT VALID;

-- Una devolución de una venta a crédito puede bajar la deuda en vez de devolver dinero.
ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_refund_method_check;
ALTER TABLE returns ADD CONSTRAINT returns_refund_method_check CHECK (refund_method IN ('cash', 'credit_note', 'receivable')) NOT VALID;
