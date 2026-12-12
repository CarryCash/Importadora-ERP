-- D78: Tesorería (aprobado por el propietario el 2026-12-12, «en una etapa»).
--   1. Conciliación bancaria por cuenta de dinero (banco, procesadora, billetera): plantilla de importación por
--      banco, líneas del estado de cuenta, cuadre contra cobros, pagos, cierres de caja y depósitos, partidas que
--      solo están en el banco (comisiones, intereses, retenciones de tarjeta) y cierre mensual bloqueado.
--   2. Depósito del efectivo de caja al banco.
--   3. Flujo de caja proyectado: gastos fijos, ajustes de escenario y saldo mínimo.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('treasury.read', 'Tesorería', 'Ver conciliaciones bancarias y el flujo de caja proyectado'),
  ('treasury.manage', 'Tesorería', 'Importar estados de cuenta, cuadrar, registrar depósitos y cerrar conciliaciones')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, p.k,
       CASE WHEN p.k = 'treasury.read' THEN r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'gerente_financiero', 'contador', 'auditor')
            ELSE r.role_key IN ('admin', 'erp_admin', 'gerente_financiero', 'contador') END,
       now()
FROM company_roles r CROSS JOIN (VALUES ('treasury.read'), ('treasury.manage')) AS p(k)
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

-- Plantilla de lectura del archivo de cada banco (qué columna es qué).
CREATE TABLE IF NOT EXISTS bank_statement_templates (
  money_account_id UUID PRIMARY KEY REFERENCES money_accounts(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  mapping JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bank_statement_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  money_account_id UUID NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  file_name VARCHAR(200),
  rows_read INT NOT NULL DEFAULT 0,
  rows_added INT NOT NULL DEFAULT 0,
  rows_duplicated INT NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bank_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  money_account_id UUID NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  period CHAR(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  statement_balance NUMERIC(16,2) NOT NULL,
  book_balance NUMERIC(16,2) NOT NULL,
  pending_book NUMERIC(16,2) NOT NULL DEFAULT 0,
  pending_bank NUMERIC(16,2) NOT NULL DEFAULT 0,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(10) NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'reopened')),
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reopened_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reopened_at TIMESTAMPTZ,
  reopen_reason VARCHAR(300)
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_reconciliations_active_uq ON bank_reconciliations(money_account_id, period) WHERE status = 'closed';

-- Movimientos del estado de cuenta. amount: positivo = entra al banco (crédito), negativo = sale (débito).
CREATE TABLE IF NOT EXISTS bank_statement_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  money_account_id UUID NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  import_id UUID REFERENCES bank_statement_imports(id) ON DELETE SET NULL,
  line_date DATE NOT NULL,
  description VARCHAR(300),
  reference VARCHAR(100),
  amount NUMERIC(16,2) NOT NULL CHECK (amount <> 0),
  balance NUMERIC(16,2),
  line_hash VARCHAR(64) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'matched', 'posted', 'ignored')),
  journal_entry_id UUID REFERENCES journal_entries(id),
  note VARCHAR(300),
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (money_account_id, line_hash)
);
CREATE INDEX IF NOT EXISTS bank_statement_lines_account_idx ON bank_statement_lines(money_account_id, line_date);

-- Qué movimiento del ERP explica cada línea del banco (una línea puede juntar varios: p. ej. varios cierres de
-- tarjeta en una sola liquidación). Un movimiento del ERP se concilia una sola vez.
CREATE TABLE IF NOT EXISTS bank_line_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  line_id UUID NOT NULL REFERENCES bank_statement_lines(id) ON DELETE CASCADE,
  item_type VARCHAR(24) NOT NULL CHECK (item_type IN ('receivable_payment', 'payable_payment', 'sale_payment', 'card_close', 'cash_deposit')),
  item_id UUID NOT NULL,
  amount NUMERIC(16,2) NOT NULL,
  UNIQUE (item_type, item_id)
);
CREATE INDEX IF NOT EXISTS bank_line_matches_line_idx ON bank_line_matches(line_id);

CREATE TABLE IF NOT EXISTS cash_deposits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  money_account_id UUID NOT NULL REFERENCES money_accounts(id),
  deposit_date DATE NOT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  reference VARCHAR(100),
  notes VARCHAR(300),
  voided_at TIMESTAMPTZ,
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cash_deposits_company_idx ON cash_deposits(company_id, deposit_date);

-- ─── Flujo de caja ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cashflow_recurring (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  direction VARCHAR(3) NOT NULL CHECK (direction IN ('in', 'out')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  frequency VARCHAR(10) NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'monthly', 'yearly')),
  -- Día del mes (1–31; si el mes es más corto, el último día) o día de la semana (1 = lunes … 7 = domingo).
  day_of INT NOT NULL DEFAULT 1 CHECK (day_of BETWEEN 1 AND 31),
  start_date DATE NOT NULL DEFAULT CURRENT_DATE,
  end_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cashflow_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  direction VARCHAR(3) NOT NULL CHECK (direction IN ('in', 'out')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  flow_date DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS treasury_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  min_balance NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (min_balance >= 0),
  -- Fechas del SRI: IVA y retenciones mensuales vencen según el noveno dígito del RUC.
  sri_due_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
