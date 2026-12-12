-- D76: SRI completo (aprobado por el propietario el 2026-12-10, «todo en una etapa»).
--   1. IVA con vigencia: historial de tarifas y cambios programados.
--   2. ICE e impuestos por línea.
--   3. Retenciones emitidas (07) y recibidas de clientes.
--   4. Liquidación de compra (03), nota de débito (05) y guía de remisión (06).
--   5. Contingencia: reintentos automáticos y plazo de envío.
-- Los catálogos (tarifas, códigos de retención, ICE) los mantiene el administrador desde Impuestos.

-- ─── 1. IVA con vigencia ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS iva_tariff_periods (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  code VARCHAR(2) NOT NULL REFERENCES iva_tariffs(code),
  rate NUMERIC(5,2) NOT NULL CHECK (rate BETWEEN 0 AND 100),
  valid_from DATE NOT NULL,
  valid_to DATE,
  note TEXT,
  applied_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  UNIQUE (code, valid_from)
);
CREATE INDEX IF NOT EXISTS iva_tariff_periods_code_idx ON iva_tariff_periods(code, valid_from DESC);

-- Historial conocido (ya aplicado: no vuelve a cambiar productos).
INSERT INTO iva_tariff_periods (code, rate, valid_from, valid_to, note, applied_at) VALUES
  ('2', 12, '2000-01-01', '2024-03-31', 'IVA general 12 % hasta marzo de 2024.', now()),
  ('3', 14, '2016-06-01', '2017-05-31', 'IVA temporal 14 % (Ley de Solidaridad).', now()),
  ('4', 15, '2024-04-01', NULL, 'IVA general 15 % desde abril de 2024.', now()),
  ('5', 5, '2024-04-01', NULL, 'Tarifa reducida 5 %.', now()),
  ('0', 0, '2000-01-01', NULL, 'Tarifa 0 %.', now()),
  ('6', 0, '2000-01-01', NULL, 'No objeto de IVA.', now()),
  ('7', 0, '2000-01-01', NULL, 'Exento de IVA.', now())
ON CONFLICT (code, valid_from) DO NOTHING;

-- ─── 2. ICE ──────────────────────────────────────────────────────────────────
-- Códigos de la tabla de ICE de la ficha técnica del SRI. Sin datos de fábrica: el administrador
-- registra los que use (código, tarifa ad valorem y/o valor específico por unidad).
CREATE TABLE IF NOT EXISTS ice_tariffs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  code VARCHAR(4) NOT NULL CHECK (code ~ '^[0-9]{4}$'),
  name VARCHAR(120) NOT NULL,
  ad_valorem_rate NUMERIC(7,3) NOT NULL DEFAULT 0 CHECK (ad_valorem_rate BETWEEN 0 AND 400),
  specific_amount NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (specific_amount >= 0),
  valid_from DATE NOT NULL DEFAULT CURRENT_DATE,
  valid_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  source TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS ice_tariffs_company_code_uq ON ice_tariffs(COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid), code, valid_from);

ALTER TABLE products ADD COLUMN IF NOT EXISTS ice_code VARCHAR(4) CHECK (ice_code IS NULL OR ice_code ~ '^[0-9]{4}$');

ALTER TABLE sales_items
  ADD COLUMN IF NOT EXISTS ice_code VARCHAR(4),
  ADD COLUMN IF NOT EXISTS ice_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS ice_total NUMERIC(14,2) NOT NULL DEFAULT 0;

-- ─── 3. Retenciones ──────────────────────────────────────────────────────────
-- company_id NULL = valor base del sistema; la empresa crea los suyos (ganan al del sistema con el mismo código).
CREATE TABLE IF NOT EXISTS withholding_codes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  tax_kind VARCHAR(5) NOT NULL CHECK (tax_kind IN ('renta', 'iva', 'isd')),
  code VARCHAR(6) NOT NULL,
  name VARCHAR(200) NOT NULL,
  rate NUMERIC(6,3) NOT NULL CHECK (rate BETWEEN 0 AND 100),
  valid_from DATE NOT NULL DEFAULT '2000-01-01',
  valid_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INT NOT NULL DEFAULT 100,
  source TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS withholding_codes_uq
  ON withholding_codes(COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid), tax_kind, code, valid_from);

-- IVA: códigos de la tabla de retenciones de IVA de la ficha técnica.
-- Renta: los más usados; los porcentajes cambian por resolución del SRI, el administrador los confirma.
INSERT INTO withholding_codes (tax_kind, code, name, rate, sort_order, source) VALUES
  ('iva', '9', 'Retención IVA 10 %', 10, 10, 'Ficha técnica SRI, tabla de retención de IVA.'),
  ('iva', '10', 'Retención IVA 20 %', 20, 11, 'Ficha técnica SRI, tabla de retención de IVA.'),
  ('iva', '1', 'Retención IVA 30 % (bienes)', 30, 12, 'Ficha técnica SRI, tabla de retención de IVA.'),
  ('iva', '11', 'Retención IVA 50 %', 50, 13, 'Ficha técnica SRI, tabla de retención de IVA.'),
  ('iva', '2', 'Retención IVA 70 % (servicios)', 70, 14, 'Ficha técnica SRI, tabla de retención de IVA.'),
  ('iva', '3', 'Retención IVA 100 %', 100, 15, 'Ficha técnica SRI, tabla de retención de IVA.'),
  ('renta', '303', 'Honorarios profesionales y demás pagos por servicios relacionados con el título profesional', 10, 30, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '304', 'Servicios donde predomina el intelecto no relacionados con el título profesional', 8, 31, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '307', 'Servicios donde predomina la mano de obra', 2, 32, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '308', 'Servicios entre sociedades', 2, 33, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '309', 'Servicios publicidad y comunicación', 1.75, 34, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '310', 'Transporte privado de pasajeros o servicio público o privado de carga', 1, 35, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '312', 'Transferencia de bienes muebles de naturaleza corporal', 1.75, 36, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '320', 'Arrendamiento de bienes inmuebles', 10, 37, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '332', 'Otras compras de bienes y servicios no sujetas a retención', 0, 38, 'Confirmar con la tabla del SRI.'),
  ('renta', '343', 'Otras retenciones aplicables el 1 %', 1, 39, 'Confirmar porcentaje vigente con la tabla del SRI.'),
  ('renta', '3440', 'Otras retenciones aplicables el 2,75 %', 2.75, 40, 'Confirmar porcentaje vigente con la tabla del SRI.')
ON CONFLICT DO NOTHING;

-- Comprobante de retención emitido por la empresa a un proveedor.
CREATE TABLE IF NOT EXISTS withholdings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  payable_id UUID REFERENCES payables(id),
  supplier_id UUID REFERENCES suppliers(id),
  supplier_name VARCHAR(200) NOT NULL,
  supplier_id_type VARCHAR(10) NOT NULL,
  supplier_identification VARCHAR(20) NOT NULL,
  supplier_is_related BOOLEAN NOT NULL DEFAULT false,
  support_doc_type CHAR(2) NOT NULL DEFAULT '01' CHECK (support_doc_type IN ('01', '02', '03', '04', '05', '41')),
  support_doc_number CHAR(15) NOT NULL CHECK (support_doc_number ~ '^[0-9]{15}$'),
  support_authorization VARCHAR(49),
  support_issue_date DATE NOT NULL,
  support_subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  support_tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  support_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  fiscal_period CHAR(7) NOT NULL CHECK (fiscal_period ~ '^[0-9]{2}/[0-9]{4}$'),
  issue_date DATE NOT NULL,
  total_withheld NUMERIC(14,2) NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS withholdings_company_idx ON withholdings(company_id, issue_date DESC);

CREATE TABLE IF NOT EXISTS withholding_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  withholding_id UUID NOT NULL REFERENCES withholdings(id) ON DELETE CASCADE,
  tax_kind VARCHAR(5) NOT NULL CHECK (tax_kind IN ('renta', 'iva', 'isd')),
  code VARCHAR(6) NOT NULL,
  name VARCHAR(200) NOT NULL,
  base NUMERIC(14,2) NOT NULL CHECK (base >= 0),
  rate NUMERIC(6,3) NOT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0)
);

-- Retención que un cliente le hizo a la empresa (se registra, no se emite).
CREATE TABLE IF NOT EXISTS customer_withholdings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id),
  receivable_id UUID REFERENCES receivables(id),
  sale_id UUID REFERENCES sales(id),
  document_number VARCHAR(17) NOT NULL,
  authorization_number VARCHAR(49),
  issue_date DATE NOT NULL,
  renta_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (renta_amount >= 0),
  iva_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (iva_amount >= 0),
  total NUMERIC(14,2) NOT NULL CHECK (total > 0),
  lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, customer_id, document_number)
);

-- La retención se descuenta de la deuda como un abono más (así el saldo se calcula igual en todo el ERP).
ALTER TABLE payable_payments ADD COLUMN IF NOT EXISTS withholding_id UUID REFERENCES withholdings(id);
ALTER TABLE payable_payments DROP CONSTRAINT IF EXISTS payable_payments_method_check;
ALTER TABLE payable_payments ADD CONSTRAINT payable_payments_method_check
  CHECK (method IN ('transfer', 'cash', 'cheque', 'card', 'other', 'withholding'));

ALTER TABLE receivable_payments ADD COLUMN IF NOT EXISTS customer_withholding_id UUID REFERENCES customer_withholdings(id);
ALTER TABLE receivable_payments DROP CONSTRAINT IF EXISTS receivable_payments_method_check;
ALTER TABLE receivable_payments ADD CONSTRAINT receivable_payments_method_check
  CHECK (method IN ('cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other', 'credit_note', 'return', 'withholding'));

-- ─── 4. Liquidación de compra, nota de débito, guía de remisión ──────────────
CREATE TABLE IF NOT EXISTS purchase_settlements (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  supplier_id UUID REFERENCES suppliers(id),
  supplier_name VARCHAR(200) NOT NULL,
  supplier_id_type VARCHAR(10) NOT NULL,
  supplier_identification VARCHAR(20) NOT NULL,
  supplier_address VARCHAR(300),
  supplier_email VARCHAR(150),
  issue_date DATE NOT NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'inventory')),
  lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  payment_code CHAR(2) NOT NULL DEFAULT '20',
  status VARCHAR(10) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS debit_notes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES customers(id),
  sale_id UUID NOT NULL REFERENCES sales(id),
  issue_date DATE NOT NULL,
  iva_code VARCHAR(2) NOT NULL REFERENCES iva_tariffs(code),
  iva_rate NUMERIC(5,2) NOT NULL,
  reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC(14,2) NOT NULL CHECK (subtotal > 0),
  tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL,
  due_days INT NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- La nota de débito queda como deuda del cliente (sin venta propia).
ALTER TABLE receivables ALTER COLUMN sale_id DROP NOT NULL;
ALTER TABLE receivables ADD COLUMN IF NOT EXISTS debit_note_id UUID UNIQUE REFERENCES debit_notes(id);

CREATE TABLE IF NOT EXISTS delivery_guides (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  source_type VARCHAR(15) NOT NULL DEFAULT 'manual' CHECK (source_type IN ('sale', 'transfer', 'dispatch', 'manual')),
  source_id UUID,
  issue_date DATE NOT NULL,
  departure_address VARCHAR(300) NOT NULL,
  carrier_name VARCHAR(200) NOT NULL,
  carrier_id_type VARCHAR(10) NOT NULL,
  carrier_identification VARCHAR(20) NOT NULL,
  plate VARCHAR(20) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  recipient_identification VARCHAR(20) NOT NULL,
  recipient_name VARCHAR(200) NOT NULL,
  recipient_address VARCHAR(300) NOT NULL,
  reason VARCHAR(300) NOT NULL,
  route VARCHAR(300),
  support_doc_type CHAR(2),
  support_doc_number CHAR(15),
  support_authorization VARCHAR(49),
  support_issue_date DATE,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(10) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

-- ─── Comprobantes y secuenciales con los tipos nuevos ────────────────────────
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname, rel.relname FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname IN ('sri_documents', 'sri_sequences') AND con.contype = 'c'
      AND (pg_get_constraintdef(con.oid) LIKE '%doc_type%' OR pg_get_constraintdef(con.oid) LIKE '%source_type%')
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', c.relname, c.conname);
  END LOOP;
END $$;

ALTER TABLE sri_documents ADD CONSTRAINT sri_documents_doc_type_check
  CHECK (doc_type IN ('01', '03', '04', '05', '06', '07'));
ALTER TABLE sri_documents ADD CONSTRAINT sri_documents_source_type_check
  CHECK (source_type IN ('sale', 'return', 'withholding', 'purchase_settlement', 'debit_note', 'delivery_guide'));
ALTER TABLE sri_sequences ADD CONSTRAINT sri_sequences_doc_type_check
  CHECK (doc_type IN ('01', '03', '04', '05', '06', '07'));

INSERT INTO sri_sequences (company_id, branch_id, establishment, emission_point, doc_type, next_sequence)
SELECT b.company_id, b.id, COALESCE(b.establishment_code, '001'), '001', d.doc_type, 1
FROM branches b
CROSS JOIN (VALUES ('03'), ('05'), ('06'), ('07')) AS d(doc_type)
WHERE b.is_active AND COALESCE(b.establishment_code, '001') ~ '^[0-9]{3}$'
ON CONFLICT (company_id, establishment, emission_point, doc_type) DO NOTHING;

-- ─── 5. Contingencia ─────────────────────────────────────────────────────────
ALTER TABLE sri_documents
  ADD COLUMN IF NOT EXISTS retry_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS first_failed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS sri_documents_retry_idx ON sri_documents(next_retry_at) WHERE status IN ('error', 'sent', 'signed');

ALTER TABLE sri_config
  ADD COLUMN IF NOT EXISTS auto_retry BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS send_deadline_hours INT NOT NULL DEFAULT 72 CHECK (send_deadline_hours BETWEEN 1 AND 720);

-- ─── Cuentas contables nuevas ────────────────────────────────────────────────
ALTER TABLE payables DROP CONSTRAINT IF EXISTS payables_source_type_check;
ALTER TABLE payables ADD CONSTRAINT payables_source_type_check
  CHECK (source_type IN ('purchase', 'import', 'import_cost', 'import_customs', 'expense', 'purchase_settlement'));

INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code, is_group, system_key)
SELECT c.id, a.code, a.name, a.account_type, a.normal_side, a.parent_code, a.is_group, a.system_key
FROM companies c
CROSS JOIN (VALUES
  ('1.1.04.02', 'Retenciones en la fuente que nos hicieron', 'asset', 'debit', '1.1.04', false, 'tax_credit_renta'),
  ('1.1.04.03', 'Retenciones de IVA que nos hicieron', 'asset', 'debit', '1.1.04', false, 'tax_credit_iva'),
  ('2.1.02.02', 'ICE cobrado por pagar', 'liability', 'credit', '2.1.02', false, 'ice_collected'),
  ('2.1.02.03', 'Retenciones en la fuente por pagar', 'liability', 'credit', '2.1.02', false, 'withholding_renta'),
  ('2.1.02.04', 'Retenciones de IVA por pagar', 'liability', 'credit', '2.1.02', false, 'withholding_iva'),
  ('4.2.01.02', 'Otros ingresos (intereses, recargos y notas de débito)', 'income', 'credit', '4.2', false, 'other_income')
) AS a(code, name, account_type, normal_side, parent_code, is_group, system_key)
WHERE EXISTS (SELECT 1 FROM accounting_accounts x WHERE x.company_id = c.id)
ON CONFLICT DO NOTHING;
