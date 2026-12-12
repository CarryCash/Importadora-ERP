-- Etapa 8 / Facturación Electrónica SRI Ecuador: configuración, firma .p12 cifrada,
-- secuenciales por establecimiento/punto de emisión, generación XML (Factura 01 / Nota de Crédito 04),
-- clave de acceso (49 dígitos) y registro de autorización SRI.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('sri.read', 'SRI y comprobantes', 'Ver comprobantes electrónicos, XML, RIDE y estado ante el SRI'),
  ('sri.manage', 'SRI y comprobantes', 'Configurar firma .p12, secuenciales y emitir o reintentar comprobantes electrónicos')
ON CONFLICT (permission_key) DO UPDATE SET
  module = EXCLUDED.module,
  description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, p.permission_key,
       CASE
         WHEN p.permission_key = 'sri.read' THEN r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'gerente_financiero', 'contador', 'auditor')
         WHEN p.permission_key = 'sri.manage' THEN r.role_key IN ('admin', 'erp_admin', 'gerente_financiero', 'contador')
         ELSE false
       END,
       now()
FROM company_roles r
CROSS JOIN (VALUES ('sri.read'), ('sri.manage')) AS p(permission_key)
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS sri_config (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  environment VARCHAR(15) NOT NULL DEFAULT 'test' CHECK (environment IN ('test', 'production')),
  emission_type CHAR(1) NOT NULL DEFAULT '1' CHECK (emission_type = '1'),
  auto_issue_on_sale BOOLEAN NOT NULL DEFAULT false,
  certificate_p12_enc TEXT,
  certificate_password_enc TEXT,
  certificate_subject TEXT,
  certificate_issuer TEXT,
  certificate_serial TEXT,
  certificate_valid_from TIMESTAMPTZ,
  certificate_valid_to TIMESTAMPTZ,
  certificate_uploaded_at TIMESTAMPTZ,
  rimpe_legend TEXT,
  additional_info_default TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sri_sequences (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE CASCADE,
  establishment CHAR(3) NOT NULL CHECK (establishment ~ '^[0-9]{3}$'),
  emission_point CHAR(3) NOT NULL CHECK (emission_point ~ '^[0-9]{3}$'),
  doc_type CHAR(2) NOT NULL CHECK (doc_type IN ('01', '04')),
  next_sequence INT NOT NULL DEFAULT 1 CHECK (next_sequence >= 1 AND next_sequence <= 999999999),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, establishment, emission_point, doc_type)
);

-- Sembrar secuenciales 001-001 (o los establecimientos de cada sucursal) para Factura (01) y Nota de Crédito (04).
INSERT INTO sri_sequences (company_id, branch_id, establishment, emission_point, doc_type, next_sequence)
SELECT b.company_id, b.id, COALESCE(b.establishment_code, '001'), '001', d.doc_type, 1
FROM branches b
CROSS JOIN (VALUES ('01'), ('04')) AS d(doc_type)
WHERE b.is_active
ON CONFLICT (company_id, establishment, emission_point, doc_type) DO NOTHING;

CREATE TABLE IF NOT EXISTS sri_documents (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  doc_type CHAR(2) NOT NULL CHECK (doc_type IN ('01', '04')),
  source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('sale', 'return')),
  source_id UUID NOT NULL,
  invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
  establishment CHAR(3) NOT NULL,
  emission_point CHAR(3) NOT NULL,
  sequential CHAR(9) NOT NULL,
  document_number VARCHAR(20) NOT NULL,
  access_key CHAR(49) NOT NULL,
  environment CHAR(1) NOT NULL CHECK (environment IN ('1', '2')),
  issue_date DATE NOT NULL,
  status VARCHAR(25) NOT NULL DEFAULT 'draft_xml'
    CHECK (status IN ('draft_xml', 'signed', 'sent', 'authorized', 'rejected', 'error')),
  xml_unsigned TEXT,
  xml_signed TEXT,
  authorization_number VARCHAR(60),
  authorized_at TIMESTAMPTZ,
  sri_messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  customer_identification VARCHAR(30),
  customer_name VARCHAR(200),
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, source_type, source_id),
  UNIQUE (company_id, access_key),
  UNIQUE (company_id, doc_type, establishment, emission_point, sequential)
);

CREATE INDEX IF NOT EXISTS sri_documents_company_date_idx
  ON sri_documents(company_id, issue_date DESC, created_at DESC);
