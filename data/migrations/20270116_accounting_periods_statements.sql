-- D77: Contabilidad completa (aprobado por el propietario el 2026-12-12, «en una etapa»).
--   1. Períodos: cierre de mes (bloquea fechas), reapertura con motivo, cierre de año.
--   2. Centros de costo en las líneas de los asientos (por defecto el de la sucursal).
--   3. Cuenta contable por forma de pago (a través de su banco o procesadora).
--   4. Revisión de Mercadería en tránsito (cierre de diferencias de importaciones antiguas).

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('accounting.close', 'Contabilidad', 'Cerrar y reabrir meses, y cerrar el año contable')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'accounting.close', r.role_key IN ('admin', 'erp_admin', 'gerente_financiero', 'contador'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

-- ─── Períodos ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS accounting_periods (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period CHAR(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status VARCHAR(10) NOT NULL DEFAULT 'closed' CHECK (status IN ('open', 'closed')),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reopened_at TIMESTAMPTZ,
  reopened_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reopen_reason VARCHAR(300),
  PRIMARY KEY (company_id, period)
);

CREATE TABLE IF NOT EXISTS accounting_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  -- Qué pasa con un movimiento automático (venta, pago…) fechado en un mes cerrado:
  --   next_open: se contabiliza el primer día del primer mes abierto (y se guarda la fecha original);
  --   reject:    la operación se rechaza.
  -- Los asientos manuales en un mes cerrado siempre se rechazan.
  closed_period_policy VARCHAR(10) NOT NULL DEFAULT 'next_open' CHECK (closed_period_policy IN ('next_open', 'reject')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fiscal_year_closings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  fiscal_year INT NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  entry_id UUID REFERENCES journal_entries(id),
  net_result NUMERIC(16,2) NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'reverted')),
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reverted_at TIMESTAMPTZ,
  reverted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  revert_reason VARCHAR(300)
);
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_year_closings_active_uq ON fiscal_year_closings(company_id, fiscal_year) WHERE status = 'closed';

ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS original_date DATE;

-- ─── Centros de costo (la tabla cost_centers ya existe y se administra en Finanzas) ──
ALTER TABLE journal_entry_lines ADD COLUMN IF NOT EXISTS cost_center_id UUID REFERENCES cost_centers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS journal_entry_lines_cc_idx ON journal_entry_lines(company_id, cost_center_id) WHERE cost_center_id IS NOT NULL;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS cost_center_id UUID REFERENCES cost_centers(id) ON DELETE SET NULL;

-- ─── Cuenta contable por forma de pago ───────────────────────────────────────
-- Cada forma de pago ya apunta a su cuenta de dinero (payment_methods.account_id → money_accounts, D59:
-- banco, procesadora de tarjetas, billetera). Esa cuenta de dinero recibe ahora su cuenta contable.
ALTER TABLE money_accounts ADD COLUMN IF NOT EXISTS ledger_account_id UUID REFERENCES accounting_accounts(id) ON DELETE SET NULL;
ALTER TABLE payable_payments ADD COLUMN IF NOT EXISTS payment_method_id UUID REFERENCES payment_methods(id) ON DELETE SET NULL;

-- ─── Cuenta de resultado del ejercicio ───────────────────────────────────────
INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code, is_group, system_key)
SELECT c.id, '3.1.02.01', 'Utilidad o pérdida del ejercicio', 'equity', 'credit', '3', false, 'period_result'
FROM companies c
WHERE EXISTS (SELECT 1 FROM accounting_accounts x WHERE x.company_id = c.id)
ON CONFLICT DO NOTHING;
