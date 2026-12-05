-- Finanzas, etapa 1 (D44, 2026-12-05, aprobado por el propietario): cuentas por pagar con sus pagos,
-- y gastos del negocio con factura e IVA. Las deudas se crean solas desde compras nacionales,
-- importaciones (factura del proveedor del exterior), gastos de importación y gastos del negocio.

CREATE TABLE IF NOT EXISTS payables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  supplier_id UUID REFERENCES suppliers(id),
  supplier_name VARCHAR(200),
  source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('purchase', 'import', 'import_cost', 'expense')),
  source_id UUID NOT NULL,
  document_number VARCHAR(60),
  document_date DATE NOT NULL,
  due_date DATE NOT NULL,
  description VARCHAR(300),
  subtotal NUMERIC(14, 2) NOT NULL DEFAULT 0,
  tax NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total NUMERIC(14, 2) NOT NULL CHECK (total >= 0),
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'void')),
  voided_at TIMESTAMPTZ,
  void_reason VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (source_type, source_id)
);
CREATE INDEX IF NOT EXISTS payables_company_status_idx ON payables(company_id, status, due_date);
CREATE INDEX IF NOT EXISTS payables_supplier_idx ON payables(company_id, supplier_id);

CREATE TABLE IF NOT EXISTS payable_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  payable_id UUID NOT NULL REFERENCES payables(id),
  payment_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL CHECK (method IN ('transfer', 'cash', 'cheque', 'card', 'other')),
  reference VARCHAR(100),
  notes VARCHAR(300),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  voided_at TIMESTAMPTZ,
  voided_by UUID REFERENCES users(id),
  void_reason VARCHAR(300)
);
CREATE INDEX IF NOT EXISTS payable_payments_payable_idx ON payable_payments(payable_id);
CREATE INDEX IF NOT EXISTS payable_payments_company_date_idx ON payable_payments(company_id, payment_date);

-- Gastos del negocio: factura, IVA (crédito tributario) y proveedor sin registrar.
ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS supplier_name VARCHAR(200),
  ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(60),
  ADD COLUMN IF NOT EXISTS iva_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS iva_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS void_reason VARCHAR(300);

-- Deudas de lo que ya está registrado.
INSERT INTO payables (company_id, supplier_id, source_type, source_id, document_number, document_date, due_date, description, subtotal, tax, total)
SELECT g.company_id, g.supplier_id, 'purchase', g.id, g.supplier_invoice_number, COALESCE(g.supplier_invoice_date, g.created_at::date),
       COALESCE(g.supplier_invoice_date, g.created_at::date) + COALESCE(NULLIF(s.national_profile->>'credit_days', '')::int, 0),
       'Compra nacional ' || g.receipt_number,
       COALESCE(g.supplier_invoice_subtotal_taxed, 0) + COALESCE(g.supplier_invoice_subtotal_zero, 0), COALESCE(g.supplier_invoice_tax, 0),
       COALESCE(g.supplier_invoice_total, (SELECT COALESCE(SUM(gi.expected_quantity * COALESCE(gi.unit_cost, 0)), 0) FROM goods_receipt_items gi WHERE gi.receipt_id = g.id))
FROM goods_receipts g JOIN suppliers s ON s.id = g.supplier_id
WHERE g.supplier_invoice_number IS NOT NULL AND g.status = 'closed'
ON CONFLICT (source_type, source_id) DO NOTHING;

INSERT INTO payables (company_id, supplier_id, source_type, source_id, document_number, document_date, due_date, description, subtotal, tax, total)
SELECT i.company_id, i.supplier_id, 'import', i.id, i.supplier_invoice_number, i.import_date, i.import_date,
       'Factura del proveedor del exterior' || COALESCE(' · BL ' || i.bl_number, ''), COALESCE(i.fob_value, 0), 0, COALESCE(i.fob_value, 0)
FROM imports i
WHERE upper(COALESCE(i.status, '')) <> 'CANCELED' AND i.import_date IS NOT NULL
ON CONFLICT (source_type, source_id) DO NOTHING;

INSERT INTO payables (company_id, supplier_id, supplier_name, source_type, source_id, document_number, document_date, due_date, description, subtotal, tax, total)
SELECT c.company_id, c.supplier_id, c.supplier_name, 'import_cost', c.id, c.invoice_number, COALESCE(c.invoice_date, c.created_at::date),
       COALESCE(c.invoice_date, c.created_at::date), COALESCE(c.description, c.concept), c.amount, c.iva_amount, c.amount + c.iva_amount
FROM import_costs c
ON CONFLICT (source_type, source_id) DO NOTHING;
