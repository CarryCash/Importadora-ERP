-- D74: los paquetes de plugins subidos pertenecen a la empresa que los subió.
-- Antes el catálogo era uno solo: un paquete subido por una empresa aparecía en las demás y podía reemplazar
-- la ficha de otro con el mismo identificador. Los plugins del núcleo (owner_company_id NULL) siguen siendo de todos.

ALTER TABLE erp_plugins
  ADD COLUMN IF NOT EXISTS owner_company_id UUID REFERENCES companies(id) ON DELETE CASCADE;

-- Paquetes ya subidos: dueño = la empresa que lo subió primero (registro de verificación aceptado).
UPDATE erp_plugins p
SET owner_company_id = s.company_id
FROM (
  SELECT DISTINCT ON (plugin_key) plugin_key, company_id
  FROM plugin_submissions
  WHERE status = 'accepted' AND plugin_key IS NOT NULL
  ORDER BY plugin_key, created_at
) s
WHERE p.source_type = 'uploaded_package' AND p.owner_company_id IS NULL AND s.plugin_key = p.plugin_key;

-- Un paquete subido sin dueño conocido no se muestra a nadie (no se borra: puede tener instalaciones).
CREATE INDEX IF NOT EXISTS erp_plugins_owner_idx ON erp_plugins(owner_company_id) WHERE owner_company_id IS NOT NULL;
