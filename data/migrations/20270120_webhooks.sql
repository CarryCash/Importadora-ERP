-- D81: Integraciones por webhooks (en lugar de ejecutar plugins de terceros).
--   El ERP avisa a otros sistemas (tienda en línea, CRM, WhatsApp, contador) cuando ocurre algo: envía los
--   datos por HTTPS, firmados con un secreto por destino. Nunca ejecuta código de terceros.
--   Patrón «bandeja de salida»: el aviso se guarda en la misma transacción que la venta (si la venta se
--   deshace, el aviso también) y un proceso aparte lo envía y reintenta.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('integrations.manage', 'Configuración', 'Integraciones: configurar webhooks hacia otros sistemas y ver sus envíos')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'integrations.manage', r.role_key IN ('admin', 'erp_admin'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  url VARCHAR(500) NOT NULL,
  -- Secreto de la firma, cifrado (AES-256-GCM). Se muestra una sola vez al crearlo o renovarlo.
  secret_encrypted TEXT NOT NULL,
  events TEXT[] NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  disabled_reason VARCHAR(200),
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_endpoints_company_idx ON webhook_endpoints(company_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  endpoint_id UUID NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event VARCHAR(40) NOT NULL,
  -- Mismo id en todos los destinos del mismo evento: el receptor lo usa para no procesarlo dos veces.
  event_id UUID NOT NULL,
  payload JSONB NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_status_code INTEGER,
  last_error VARCHAR(300),
  last_response VARCHAR(1000),
  last_duration_ms INTEGER,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON webhook_deliveries(next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS webhook_deliveries_company_idx ON webhook_deliveries(company_id, created_at DESC);
