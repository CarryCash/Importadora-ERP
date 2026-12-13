-- D80: Protección de datos personales (LOPDP, Ecuador), etapa corta.
--   * Aviso de privacidad informado y consentimiento para comunicaciones comerciales, con su historial.
--   * Exportar los datos de un cliente (acceso y portabilidad) y anonimizarlo (eliminación), conservando lo
--     que la ley tributaria obliga a guardar de los comprobantes ya emitidos.
--   * Registro de solicitudes de los titulares con su plazo de respuesta.
--   * Texto del aviso, contacto y plazo configurables por empresa.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('privacy.manage', 'Configuración', 'Protección de datos: aviso, solicitudes, exportar y anonimizar clientes')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'privacy.manage', r.role_key IN ('admin', 'erp_admin', 'gerente_general'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

ALTER TABLE customers ADD COLUMN IF NOT EXISTS privacy_notice_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS marketing_consent BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS marketing_consent_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS anonymized_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS anonymized_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- Historial de consentimientos: cada vez que se informa el aviso o cambia la autorización comercial.
CREATE TABLE IF NOT EXISTS customer_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('privacy_notice', 'marketing')),
  granted BOOLEAN NOT NULL,
  channel VARCHAR(20) NOT NULL DEFAULT 'erp' CHECK (channel IN ('erp', 'pos', 'document', 'email', 'phone', 'other')),
  notice_version INTEGER,
  notes VARCHAR(300),
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_consents_customer_idx ON customer_consents(company_id, customer_id, created_at DESC);

-- Aviso de privacidad y responsable por empresa.
CREATE TABLE IF NOT EXISTS privacy_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  notice_text TEXT,
  notice_version INTEGER NOT NULL DEFAULT 1,
  contact_email VARCHAR(180),
  contact_name VARCHAR(180),
  response_days INTEGER NOT NULL DEFAULT 15 CHECK (response_days BETWEEN 1 AND 90),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Solicitudes de los titulares (acceso, rectificación, eliminación, oposición, portabilidad, retiro del consentimiento).
CREATE TABLE IF NOT EXISTS privacy_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  requester_name VARCHAR(180) NOT NULL,
  requester_identification VARCHAR(20),
  requester_contact VARCHAR(180),
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('access', 'rectification', 'deletion', 'opposition', 'portability', 'withdrawal')),
  channel VARCHAR(20) NOT NULL DEFAULT 'other' CHECK (channel IN ('erp', 'pos', 'document', 'email', 'phone', 'other')),
  details TEXT,
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'rejected')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_at TIMESTAMPTZ NOT NULL,
  resolution TEXT,
  resolved_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS privacy_requests_company_idx ON privacy_requests(company_id, status, due_at);
