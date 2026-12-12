-- Arquitectura base de Plugins del ERP (catálogo/manifiestos, estado por empresa, dependencias, permisos e historial).
-- No crea plugins ficticios ni altera tablas operativas existentes.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('plugins.read', 'Configuración · Plugins', 'Consultar el catálogo, detalle, dependencias, permisos e historial de plugins'),
  ('plugins.manage', 'Configuración · Plugins', 'Instalar, activar, desactivar, configurar y desinstalar plugins del ERP')
ON CONFLICT (permission_key) DO UPDATE SET
  module = EXCLUDED.module,
  description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, p.permission_key,
       r.role_key IN ('admin', 'erp_admin'),
       now()
FROM company_roles r
CROSS JOIN (VALUES ('plugins.read'), ('plugins.manage')) AS p(permission_key)
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

-- Registro persistido de definiciones/manifiestos conocidos por el núcleo del ERP.
CREATE TABLE IF NOT EXISTS erp_plugins (
  plugin_key VARCHAR(80) PRIMARY KEY CHECK (plugin_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name VARCHAR(120) NOT NULL,
  version VARCHAR(40) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category VARCHAR(40) NOT NULL DEFAULT 'other',
  icon VARCHAR(60) NOT NULL DEFAULT 'Puzzle',
  developer VARCHAR(120) NOT NULL,
  erp_compatibility VARCHAR(60) NOT NULL DEFAULT '>=1.0.0 <2.0.0',
  capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  config_schema JSONB NOT NULL DEFAULT '[]'::jsonb,
  extensions JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Dependencias declaradas entre plugins (sin duplicar definiciones de núcleo).
CREATE TABLE IF NOT EXISTS plugin_dependencies (
  plugin_key VARCHAR(80) NOT NULL REFERENCES erp_plugins(plugin_key) ON DELETE CASCADE,
  depends_on_key VARCHAR(80) NOT NULL,
  min_version VARCHAR(40),
  is_optional BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (plugin_key, depends_on_key)
);

-- Permisos del ERP que cada plugin declara necesitar y el motivo visible antes de instalar.
CREATE TABLE IF NOT EXISTS plugin_required_permissions (
  plugin_key VARCHAR(80) NOT NULL REFERENCES erp_plugins(plugin_key) ON DELETE CASCADE,
  permission_key VARCHAR(120) NOT NULL,
  reason VARCHAR(240) NOT NULL DEFAULT '',
  PRIMARY KEY (plugin_key, permission_key)
);

-- Estado de instalación, activación y configuración aislada por empresa.
CREATE TABLE IF NOT EXISTS company_plugins (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  plugin_key VARCHAR(80) NOT NULL CHECK (plugin_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  installed_version VARCHAR(40) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'installed' CHECK (status IN ('installed', 'active', 'disabled')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  granted_permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  manifest_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  installed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  installed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  activated_at TIMESTAMPTZ,
  deactivated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, plugin_key)
);

CREATE INDEX IF NOT EXISTS company_plugins_company_status_idx
  ON company_plugins(company_id, status);

-- Historial auditable de instalaciones, actualizaciones, activaciones, configuración y desinstalaciones.
CREATE TABLE IF NOT EXISTS plugin_history (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  plugin_key VARCHAR(80) NOT NULL,
  event_type VARCHAR(25) NOT NULL CHECK (event_type IN ('installed', 'updated', 'activated', 'deactivated', 'configured', 'uninstalled')),
  from_version VARCHAR(40),
  to_version VARCHAR(40),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS plugin_history_company_plugin_idx
  ON plugin_history(company_id, plugin_key, created_at DESC);
