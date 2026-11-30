-- El administrador configura desde las pantallas (2026-11-29):
--   1. horas de turno por cajero (p. ej. 10 h, 6 h; el resto usa las de la empresa),
--   2. parámetros tributarios (FODINFA, ISD, IVA de importación…) con historial.

-- 1. Horas de turno por cajero. NULL = usa pos_settings.shift_hours de la empresa.
CREATE TABLE IF NOT EXISTS pos_cashier_settings (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shift_hours NUMERIC(4,2) CHECK (shift_hours BETWEEN 1 AND 24),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, user_id)
);

-- 2. Parámetros tributarios por empresa. company_id NULL = valor base del sistema (semilla);
--    lo que edita el administrador se guarda para su empresa y tiene prioridad.
ALTER TABLE tax_parameters
  ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE tax_parameters DROP CONSTRAINT IF EXISTS tax_parameters_code_valid_from_key;
CREATE UNIQUE INDEX IF NOT EXISTS tax_parameters_scope_code_from_uq
  ON tax_parameters (COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid), code, valid_from);

INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('tax.parameters', 'tax', 'Ver y editar los parámetros tributarios (tasas con vigencia)')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions(company_id, role, permission_key, allowed)
SELECT c.id, g.role, 'tax.parameters', true
FROM companies c
CROSS JOIN (VALUES ('admin'), ('erp_admin'), ('contador')) AS g(role)
WHERE EXISTS (SELECT 1 FROM company_roles r WHERE r.company_id = c.id AND r.role_key = g.role)
ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = true;
