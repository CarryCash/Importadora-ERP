-- POS, etapa 2: buscador inteligente (D49, 2026-12-06, aprobado por el propietario).

-- Series o IMEI vendidos en el POS: qué unidad salió en cada línea (garantía, devolución, anulación).
CREATE TABLE IF NOT EXISTS sale_item_serials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id),
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  sale_item_id UUID NOT NULL REFERENCES sales_items(id) ON DELETE CASCADE,
  serial_id UUID NOT NULL REFERENCES inventory_unit_serials(id),
  serial_number VARCHAR(120) NOT NULL,
  returned_at TIMESTAMPTZ,
  return_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_item_serials_sale_idx ON sale_item_serials(sale_id);
CREATE INDEX IF NOT EXISTS sale_item_serials_item_idx ON sale_item_serials(sale_item_id);
CREATE INDEX IF NOT EXISTS sale_item_serials_serial_idx ON sale_item_serials(company_id, serial_number);
CREATE INDEX IF NOT EXISTS inventory_unit_serials_product_status_idx ON inventory_unit_serials(company_id, product_id, status);

-- Vender productos inactivos: solo con este permiso o la clave de un supervisor que lo tenga.
INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('pos.inactive', 'Punto de venta y cajas', 'Vender productos inactivos en la caja y autorizarlo')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, 'pos.inactive', r.role_key IN ('admin', 'erp_admin', 'gerente_general', 'jefe_ventas'), now()
FROM company_roles r
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

ALTER TABLE pos_authorizations DROP CONSTRAINT IF EXISTS pos_authorizations_action_check;
ALTER TABLE pos_authorizations ADD CONSTRAINT pos_authorizations_action_check CHECK (action IN ('discount', 'return', 'credit', 'price', 'inactive')) NOT VALID;
