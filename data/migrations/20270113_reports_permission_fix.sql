-- D75: «Ver reportes» (reports.read) quedó desactivado para todos los puestos cuando las migraciones
-- 20261209–20261231 se aplicaron juntas: el permiso ya existía como «no» y 20261218_reports.sql no lo
-- sobrescribe (ON CONFLICT DO NOTHING). Se activa para los puestos que esa migración indicaba (aprobado por
-- el propietario el 2026-12-10). Después de esto, el administrador lo sigue cambiando desde Equipo.
INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'reports.read', true, now()
FROM company_roles r
WHERE r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'gerente_financiero', 'contador', 'auditor',
                     'jefe_ventas', 'jefe_inventario', 'jefe_importaciones')
ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = true, updated_at = now();
