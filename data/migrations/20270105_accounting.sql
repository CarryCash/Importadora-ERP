-- Etapa 5 / Contabilidad Ecuador: plan de cuentas configurable, asientos automáticos por eventos
-- (ventas, anulaciones, devoluciones, gastos, cobros y pagos) y libro diario / mayor / balance.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('accounting.read', 'Contabilidad', 'Ver plan de cuentas, libro diario, libro mayor y balance'),
  ('accounting.write', 'Contabilidad', 'Crear o editar cuentas contables, mapear cuentas y registrar o reversar asientos')
ON CONFLICT (permission_key) DO UPDATE SET
  module = EXCLUDED.module,
  description = EXCLUDED.description;

-- Asignar permisos contables por defecto a roles gerenciales y contables existentes.
INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, p.permission_key,
       CASE
         WHEN p.permission_key = 'accounting.read' THEN r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'gerente_financiero', 'contador', 'auditor')
         WHEN p.permission_key = 'accounting.write' THEN r.role_key IN ('admin', 'erp_admin', 'gerente_financiero', 'contador')
         ELSE false
       END,
       now()
FROM company_roles r
CROSS JOIN (VALUES ('accounting.read'), ('accounting.write')) AS p(permission_key)
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS accounting_accounts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(160) NOT NULL,
  account_type VARCHAR(20) NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'income', 'cost', 'expense')),
  normal_side VARCHAR(10) NOT NULL CHECK (normal_side IN ('debit', 'credit')),
  parent_code VARCHAR(32),
  is_group BOOLEAN NOT NULL DEFAULT false,
  system_key VARCHAR(40),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, code)
);

CREATE UNIQUE INDEX IF NOT EXISTS accounting_accounts_company_system_key_uq
  ON accounting_accounts(company_id, system_key)
  WHERE system_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS accounting_entry_sequences (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_year INT NOT NULL,
  last_sequence INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, document_year)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  entry_number VARCHAR(32) NOT NULL,
  entry_date DATE NOT NULL,
  source_type VARCHAR(40) NOT NULL,
  source_id UUID,
  description TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  total_debit NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_credit NUMERIC(14, 2) NOT NULL DEFAULT 0,
  reversed_entry_id UUID REFERENCES journal_entries(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, entry_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS journal_entries_company_source_uq
  ON journal_entries(company_id, source_type, source_id)
  WHERE source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS journal_entries_company_date_idx
  ON journal_entries(company_id, entry_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS journal_entry_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounting_accounts(id),
  line_order INT NOT NULL DEFAULT 1,
  description VARCHAR(240),
  debit NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (credit >= 0)
);

CREATE INDEX IF NOT EXISTS journal_entry_lines_account_idx
  ON journal_entry_lines(company_id, account_id);

-- Plan de cuentas base Ecuador (NIIF PYMES) para cada empresa existente.
INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code, is_group, system_key)
SELECT c.id, a.code, a.name, a.account_type, a.normal_side, a.parent_code, a.is_group, a.system_key
FROM companies c
CROSS JOIN (VALUES
  ('1',         'ACTIVO',                               'asset',     'debit',  NULL,      true,  NULL),
  ('1.1',       'ACTIVO CORRIENTE',                     'asset',     'debit',  '1',       true,  NULL),
  ('1.1.01',    'EFECTIVO Y EQUIVALENTES',              'asset',     'debit',  '1.1',     true,  NULL),
  ('1.1.01.01', 'Caja general / Cajas POS',             'asset',     'debit',  '1.1.01',  false, 'cash'),
  ('1.1.01.02', 'Bancos y tarjetas por acreditar',      'asset',     'debit',  '1.1.01',  false, 'bank'),
  ('1.1.02',    'CUENTAS POR COBRAR',                   'asset',     'debit',  '1.1',     true,  NULL),
  ('1.1.02.01', 'Cuentas por cobrar clientes',          'asset',     'debit',  '1.1.02',  false, 'receivables'),
  ('1.1.03',    'INVENTARIOS',                          'asset',     'debit',  '1.1',     true,  NULL),
  ('1.1.03.01', 'Inventario de mercaderías',            'asset',     'debit',  '1.1.03',  false, 'inventory'),
  ('1.1.04',    'IMPUESTOS A FAVOR',                    'asset',     'debit',  '1.1',     true,  NULL),
  ('1.1.04.01', 'IVA pagado (crédito tributario)',      'asset',     'debit',  '1.1.04',  false, 'iva_paid'),
  ('2',         'PASIVO',                               'liability', 'credit', NULL,      true,  NULL),
  ('2.1',       'PASIVO CORRIENTE',                     'liability', 'credit', '2',       true,  NULL),
  ('2.1.01',    'CUENTAS POR PAGAR',                    'liability', 'credit', '2.1',     true,  NULL),
  ('2.1.01.01', 'Proveedores y cuentas por pagar',      'liability', 'credit', '2.1.01',  false, 'payables'),
  ('2.1.02',    'OBLIGACIONES TRIBUTARIAS',             'liability', 'credit', '2.1',     true,  NULL),
  ('2.1.02.01', 'IVA cobrado en ventas por pagar',      'liability', 'credit', '2.1.02',  false, 'iva_collected'),
  ('2.1.03',    'ANTICIPOS Y VALES DE CLIENTES',        'liability', 'credit', '2.1',     true,  NULL),
  ('2.1.03.01', 'Anticipos y notas de crédito clientes','liability', 'credit', '2.1.03',  false, 'advances'),
  ('3',         'PATRIMONIO',                           'equity',    'credit', NULL,      true,  NULL),
  ('3.1.01.01', 'Capital y resultados acumulados',      'equity',    'credit', '3',       false, 'equity_capital'),
  ('4',         'INGRESOS',                             'income',    'credit', NULL,      true,  NULL),
  ('4.1.01.01', 'Ventas de mercadería',                 'income',    'credit', '4',       false, 'sales'),
  ('4.1.02.01', 'Devoluciones y descuentos en ventas',  'income',    'debit',  '4',       false, 'sales_returns'),
  ('5',         'COSTOS Y GASTOS',                      'cost',      'debit',  NULL,      true,  NULL),
  ('5.1.01.01', 'Costo de ventas',                      'cost',      'debit',  '5',       false, 'cogs'),
  ('5.2.01.01', 'Gastos operacionales del negocio',     'expense',   'debit',  '5',       false, 'expenses')
) AS a(code, name, account_type, normal_side, parent_code, is_group, system_key)
ON CONFLICT DO NOTHING;
