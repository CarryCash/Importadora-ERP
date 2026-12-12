-- Pantalla nueva del POS, etapa 1 (D48, 2026-12-06, aprobado por el propietario).
-- Dos permisos nuevos:
--   pos.margin: ver el costo y el margen estimado de la venta en la caja (el cajero normal no lo ve).
--   pos.price:  cambiar el precio de venta de una línea en la caja, o autorizarlo con su clave.
INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('pos.margin', 'Punto de venta y cajas', 'Ver costo y margen estimado de la venta en la caja'),
  ('pos.price', 'Punto de venta y cajas', 'Cambiar el precio de venta en la caja y autorizar cambios de precio')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'pos.margin',
       r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'gerente_financiero', 'jefe_ventas'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'pos.price',
       r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'jefe_ventas'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

-- Nota por línea (se imprime en el ticket) y quién autorizó un precio distinto al de lista.
ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS line_note VARCHAR(200);
ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS price_authorized_by UUID REFERENCES users(id);

ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check CHECK (action IN ('discount', 'return', 'credit', 'price')) NOT VALID;
