-- Permisos de cada rol según lo que hace cada puesto (D42, tabla aprobada por el propietario el 2026-12-05).
-- Reemplaza los permisos de estos roles en todas las empresas. Superadministrador (admin) y
-- Administrador ERP (erp_admin) no se tocan: lo pueden todo. Todos conservan su perfil
-- (users.profile) y la lectura de la configuración de la empresa (settings.read), que el sistema
-- usa para cargar el logo, los colores y los módulos activos. Respaldo previo: backups/role_permissions_20261205.json.
WITH defaults(role, keys) AS (VALUES
  ('gerente_general', ARRAY['dashboard.read', 'customers.read', 'customers.credit.approve', 'products.read', 'inventory.read',
    'receiving.read', 'dispatch.read', 'transfers.read', 'suppliers.read', 'imports.read', 'pos.reports', 'finance.read', 'sales.read']),
  ('gerente_financiero', ARRAY['dashboard.read', 'customers.read', 'customers.credit.manage', 'customers.credit.approve', 'products.read',
    'inventory.read', 'suppliers.read', 'imports.read', 'pos.reports', 'finance.read', 'finance.write', 'sales.read']),
  ('contador', ARRAY['dashboard.read', 'customers.read', 'products.read', 'inventory.read', 'suppliers.read', 'imports.read',
    'pos.reports', 'finance.read', 'finance.write', 'sales.read']),
  ('auditor', ARRAY['dashboard.read', 'customers.read', 'products.read', 'inventory.read', 'receiving.read', 'dispatch.read',
    'transfers.read', 'suppliers.read', 'imports.read', 'pos.reports', 'finance.read', 'sales.read', 'users.audit']),
  ('jefe_ventas', ARRAY['dashboard.read', 'customers.read', 'customers.write', 'customers.export', 'customers.credit.manage',
    'products.read', 'inventory.read', 'dispatch.read', 'pos.access', 'pos.session', 'pos.cash_movement', 'pos.reports',
    'pos.supervise', 'pos.void', 'pos.discount', 'sales.read', 'sales.create', 'sales.payments', 'sales.cancel']),
  ('sales', ARRAY['customers.read', 'customers.write', 'products.read', 'inventory.read', 'pos.access', 'pos.session',
    'pos.cash_movement', 'sales.read', 'sales.create', 'sales.payments']),
  ('cajero', ARRAY['pos.access', 'pos.session', 'pos.cash_movement']),
  ('jefe_inventario', ARRAY['dashboard.read', 'products.read', 'inventory.read', 'inventory.adjust', 'receiving.read', 'receiving.close',
    'dispatch.read', 'dispatch.manage', 'dispatch.pick', 'dispatch.confirm', 'transfers.read', 'transfers.request', 'transfers.ship',
    'transfers.receive', 'storage.write', 'suppliers.read', 'imports.read']),
  ('jefe_logistica', ARRAY['dashboard.read', 'products.read', 'inventory.read', 'inventory.adjust', 'receiving.read', 'receiving.close',
    'dispatch.read', 'dispatch.manage', 'dispatch.pick', 'dispatch.confirm', 'transfers.read', 'transfers.request', 'transfers.ship',
    'transfers.receive', 'storage.write', 'suppliers.read', 'imports.read']),
  ('warehouse', ARRAY['products.read', 'inventory.read', 'receiving.read', 'receiving.close', 'dispatch.read', 'dispatch.pick',
    'dispatch.confirm', 'transfers.read', 'transfers.ship', 'transfers.receive', 'storage.write', 'imports.read']),
  ('jefe_importaciones', ARRAY['dashboard.read', 'products.read', 'inventory.read', 'receiving.read', 'suppliers.read', 'suppliers.write',
    'imports.read', 'imports.write']),
  ('asistente_importaciones', ARRAY['products.read', 'inventory.read', 'suppliers.read', 'imports.read', 'imports.write']),
  ('comprador', ARRAY['products.read', 'inventory.read', 'receiving.read', 'receiving.close', 'suppliers.read', 'suppliers.write',
    'imports.read', 'imports.write']),
  ('user', ARRAY[]::text[])
),
roles AS (
  SELECT r.company_id, r.role_key, d.keys || ARRAY['users.profile', 'settings.read'] AS keys
  FROM company_roles r JOIN defaults d ON d.role = r.role_key
)
INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT roles.company_id, roles.role_key, c.permission_key, c.permission_key = ANY(roles.keys), now()
FROM roles CROSS JOIN permission_catalog c
ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed, updated_at = now();
