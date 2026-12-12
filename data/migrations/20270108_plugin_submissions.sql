-- Registro de verificación, análisis de seguridad/errores y cuarentena al agregar paquetes de plugins.

ALTER TABLE erp_plugins
  ADD COLUMN IF NOT EXISTS source_type VARCHAR(30) NOT NULL DEFAULT 'core_registry',
  ADD COLUMN IF NOT EXISTS package_sha256 CHAR(64);

CREATE TABLE IF NOT EXISTS plugin_submissions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  file_name VARCHAR(200) NOT NULL,
  file_size INT NOT NULL CHECK (file_size >= 0),
  sha256 CHAR(64) NOT NULL,
  plugin_key VARCHAR(80),
  plugin_name VARCHAR(120),
  plugin_version VARCHAR(40),
  status VARCHAR(20) NOT NULL CHECK (status IN ('accepted', 'rejected', 'quarantined')),
  summary TEXT NOT NULL DEFAULT '',
  checks JSONB NOT NULL DEFAULT '[]'::jsonb,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  manifest_payload JSONB,
  submitted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS plugin_submissions_company_date_idx
  ON plugin_submissions(company_id, created_at DESC);
