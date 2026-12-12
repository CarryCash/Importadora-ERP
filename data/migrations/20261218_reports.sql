-- Reportes (D46, 2026-12-06, aprobado por el propietario).
-- Permiso nuevo «Ver reportes». Cada sección del reporte pide además el permiso del área
-- (ventas, inventario, compras, finanzas), así nadie ve en Reportes lo que no ve en su pantalla.
INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('reports.read', 'Reportes', 'Ver reportes (cada sección según los permisos del área) y exportarlos a Excel')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

-- Lo tienen los administradores y los puestos de gerencia, finanzas, auditoría y jefaturas.
INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'reports.read',
       r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'gerente_financiero', 'contador', 'auditor', 'jefe_ventas', 'jefe_inventario', 'jefe_importaciones'),
       now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;
