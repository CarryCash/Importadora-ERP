-- Ventas suspendidas, devoluciones y anulaciones (D53, 2026-12-06, aprobado por el propietario).

-- ─── Ventas en espera ───────────────────────────────────────────────────────
-- Se guardan en el servidor: las ve cualquier cajero de la sucursal, con número, cliente,
-- observaciones, quién la suspendió y vencimiento. Nunca se borran: cambian de estado.
CREATE TABLE IF NOT EXISTS pos_held_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES branches(id),
  terminal_id UUID REFERENCES pos_terminals(id),
  hold_number VARCHAR(30) NOT NULL,
  customer_id UUID REFERENCES customers(id),
  cart JSONB NOT NULL,
  discount NUMERIC(9,6) NOT NULL DEFAULT 0,
  price_list_id UUID,
  notes VARCHAR(500),
  units NUMERIC(14,3) NOT NULL DEFAULT 0,
  estimated_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  status VARCHAR(12) NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'resumed', 'sold', 'discarded', 'expired')),
  reserves_stock BOOLEAN NOT NULL DEFAULT false,
  held_by UUID NOT NULL REFERENCES users(id),
  held_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  resumed_by UUID REFERENCES users(id),
  resumed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id),
  closed_at TIMESTAMPTZ,
  close_reason VARCHAR(300),
  sale_id UUID REFERENCES sales(id),
  UNIQUE (company_id, hold_number)
);
CREATE INDEX IF NOT EXISTS pos_held_sales_open_idx ON pos_held_sales (company_id, branch_id, status);

-- Mercadería apartada por una venta en espera (solo si la empresa lo activa). Reserva lógica:
-- mientras la venta siga en espera y no venza, esas unidades no se pueden vender a otro cliente.
CREATE TABLE IF NOT EXISTS pos_held_sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  held_sale_id UUID NOT NULL REFERENCES pos_held_sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS pos_held_sale_items_product_idx ON pos_held_sale_items (product_id);

ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS hold_hours NUMERIC(6,2) NOT NULL DEFAULT 24;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS hold_reserve_stock BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_settings DROP CONSTRAINT IF EXISTS pos_settings_hold_hours_check;
ALTER TABLE pos_settings ADD CONSTRAINT pos_settings_hold_hours_check CHECK (hold_hours > 0 AND hold_hours <= 720);

-- ─── Motivos configurables ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS pos_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('return', 'void')),
  label VARCHAR(120) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, kind, label)
);

-- ─── Devoluciones ───────────────────────────────────────────────────────────
-- Reembolso por el mismo medio del pago original (reverso en tarjeta, transferencia al cliente).
ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_refund_method_check;
ALTER TABLE returns ADD CONSTRAINT returns_refund_method_check
  CHECK (refund_method IN ('cash', 'credit_note', 'receivable', 'card', 'transfer')) NOT VALID;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS reason_id UUID REFERENCES pos_reasons(id);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS refund_reference VARCHAR(100);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS refund_bank VARCHAR(80);
-- La venta tuvo factura: la devolución necesitará nota de crédito electrónica (se emite en la etapa SRI).
ALTER TABLE returns ADD COLUMN IF NOT EXISTS requires_electronic_credit_note BOOLEAN NOT NULL DEFAULT false;

-- ─── Anulaciones ────────────────────────────────────────────────────────────
-- Solicitud del cajero, aprobación de un supervisor (su clave en la caja o la bandeja del ERP).
CREATE TABLE IF NOT EXISTS pos_void_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES sales(id),
  session_id UUID REFERENCES cash_sessions(id),
  reason_id UUID REFERENCES pos_reasons(id),
  reason VARCHAR(500) NOT NULL,
  card_reversal_reference VARCHAR(100),
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by UUID NOT NULL REFERENCES users(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by UUID REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_notes VARCHAR(300)
);
CREATE UNIQUE INDEX IF NOT EXISTS pos_void_requests_one_pending ON pos_void_requests (sale_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS pos_void_requests_status_idx ON pos_void_requests (company_id, status);

ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check
  CHECK (action IN ('discount', 'return', 'credit', 'price', 'inactive', 'below_cost', 'payout', 'difference', 'void')) NOT VALID;

