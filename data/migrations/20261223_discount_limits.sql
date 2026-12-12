-- POS, etapa 5: límites de descuento por puesto y venta bajo costo (D51, 2026-12-05, aprobado por el propietario).

-- Descuento máximo por puesto. Una persona vende hasta el mayor límite de sus puestos; un supervisor
-- solo autoriza hasta su propio límite. Puestos sin límite propio usan el general de la caja.
CREATE TABLE IF NOT EXISTS pos_discount_limits (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role_key VARCHAR(60) NOT NULL,
  max_percent NUMERIC(5,2) NOT NULL CHECK (max_percent >= 0 AND max_percent <= 100),
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, role_key)
);

-- Valores de partida (el admin los cambia en Cajas → Configuración).
INSERT INTO pos_discount_limits (company_id, role_key, max_percent)
SELECT r.company_id, r.role_key, CASE r.role_key WHEN 'gerente_general' THEN 30 WHEN 'jefe_ventas' THEN 15 ELSE 100 END
FROM company_roles r WHERE r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'jefe_ventas')
ON CONFLICT (company_id, role_key) DO NOTHING;

-- Vender bajo costo (después de un descuento o un precio cambiado en la caja): solo con este permiso o su clave.
INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('pos.below_cost', 'Punto de venta y cajas', 'Vender bajo costo en la caja y autorizarlo')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'pos.below_cost', r.role_key IN ('admin', 'erp_admin', 'gerente_general'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check
  CHECK (action IN ('discount', 'return', 'credit', 'price', 'inactive', 'below_cost')) NOT VALID;
CREATE INDEX IF NOT EXISTS pos_authorizations_sale_idx ON pos_authorizations(sale_id) WHERE sale_id IS NOT NULL;
