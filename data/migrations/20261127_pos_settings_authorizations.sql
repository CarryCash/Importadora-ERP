-- Etapa 2.6 — POS ecuatoriano: parámetros por empresa, descuentos con autorización de supervisor.
-- Las reglas legales son parámetros con fuente (D15), no constantes en el código.

-- 1. Parámetros del POS por empresa.
CREATE TABLE IF NOT EXISTS pos_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  -- Monto máximo de una venta a "consumidor final" sin identificar al comprador.
  final_consumer_max_amount NUMERIC(12,2) NOT NULL DEFAULT 50 CHECK (final_consumer_max_amount >= 0),
  final_consumer_source TEXT NOT NULL DEFAULT 'Reglamento de Comprobantes de Venta, Retención y Documentos Complementarios (SRI): límite para emitir a consumidor final. Validar vigencia con el asesor tributario.',
  -- Descuento máximo (%) que el cajero aplica solo; por encima pide clave de supervisor.
  cashier_max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 5 CHECK (cashier_max_discount_percent BETWEEN 0 AND 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO pos_settings(company_id) SELECT id FROM companies ON CONFLICT DO NOTHING;

-- 2. Autorizaciones de supervisor (un solo uso, vencen en minutos).
CREATE TABLE IF NOT EXISTS pos_authorizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES cash_sessions(id) ON DELETE CASCADE,
  supervisor_id UUID NOT NULL REFERENCES users(id),
  requested_by UUID NOT NULL REFERENCES users(id),
  action VARCHAR(20) NOT NULL CHECK (action IN ('discount')),
  max_percent NUMERIC(5,2) NOT NULL CHECK (max_percent BETWEEN 0 AND 100),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  sale_id UUID REFERENCES sales(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS pos_authorizations_session_idx ON pos_authorizations(session_id);

-- 3. Permiso para autorizar descuentos por encima del límite del cajero.
INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('pos.discount', 'pos', 'Autorizar descuentos del POS por encima del límite del cajero')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions(company_id, role, permission_key, allowed)
SELECT c.id, g.role, 'pos.discount', true
FROM companies c
CROSS JOIN (VALUES ('admin'), ('erp_admin'), ('jefe_ventas'), ('gerente_general')) AS g(role)
WHERE EXISTS (SELECT 1 FROM company_roles r WHERE r.company_id = c.id AND r.role_key = g.role)
ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = true;
