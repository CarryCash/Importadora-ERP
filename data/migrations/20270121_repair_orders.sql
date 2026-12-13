-- D87: Servicio técnico (reparación de celulares y otros equipos).
--   Orden de servicio con lo que se recibe, fotos de ingreso y la firma del cliente; hallazgos al abrir el
--   equipo (batería inflada, humedad…) con fotos y hora; aviso al cliente y su aprobación; entrega con garantía.
--   Hallazgos, fotos e historial NO se pueden modificar ni borrar: son la prueba del local ante un reclamo.
--   Las fotos se guardan dentro de la base (bytea) para que la copia de seguridad diaria (D86) las incluya.

INSERT INTO permission_catalog (permission_key, module, description) VALUES
  ('repairs.read', 'Servicio técnico', 'Ver órdenes de servicio técnico, hallazgos y documentos'),
  ('repairs.manage', 'Servicio técnico', 'Recibir equipos, registrar hallazgos con fotos, cambiar estados, entregar y configurar las condiciones')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO role_permissions (company_id, role, permission_key, allowed, updated_at)
SELECT r.company_id, r.role_key, p.key, r.role_key IN ('admin', 'erp_admin'), now()
FROM company_roles r CROSS JOIN (VALUES ('repairs.read'), ('repairs.manage')) AS p(key)
ON CONFLICT (company_id, role, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS repair_counters (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  last_number INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS repair_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  number VARCHAR(20) NOT NULL,
  customer_id UUID NOT NULL REFERENCES customers(id),
  contact_phone VARCHAR(30) NOT NULL,
  device_type VARCHAR(30) NOT NULL DEFAULT 'celular',
  brand VARCHAR(60) NOT NULL,
  model VARCHAR(80) NOT NULL,
  imei VARCHAR(40),
  color VARCHAR(40),
  accessories TEXT,
  reported_issue TEXT NOT NULL,
  intake_checklist JSONB NOT NULL DEFAULT '{}'::jsonb,
  intake_notes TEXT,
  estimated_price NUMERIC(12,2),
  advance NUMERIC(12,2) NOT NULL DEFAULT 0,
  final_price NUMERIC(12,2),
  warranty_days INTEGER NOT NULL DEFAULT 30 CHECK (warranty_days BETWEEN 0 AND 365),
  status VARCHAR(20) NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'diagnosing', 'waiting_approval', 'repairing', 'ready', 'delivered', 'returned', 'cancelled')),
  technician_id UUID REFERENCES users(id) ON DELETE SET NULL,
  conditions_text TEXT NOT NULL,
  signature TEXT,
  signed_name VARCHAR(150),
  approved_at TIMESTAMPTZ,
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approval_note TEXT,
  delivered_at TIMESTAMPTZ,
  delivered_by UUID REFERENCES users(id) ON DELETE SET NULL,
  delivery_note TEXT,
  received_by_name VARCHAR(150),
  qr_token VARCHAR(40) NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE INDEX IF NOT EXISTS repair_orders_company_status_idx ON repair_orders (company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS repair_orders_customer_idx ON repair_orders (customer_id);
CREATE INDEX IF NOT EXISTS repair_orders_imei_idx ON repair_orders (company_id, imei);

CREATE TABLE IF NOT EXISTS repair_findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('intake', 'finding', 'repair', 'delivery')),
  title VARCHAR(150) NOT NULL,
  description TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  notified_at TIMESTAMPTZ,
  notified_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS repair_findings_order_idx ON repair_findings (order_id, created_at);

CREATE TABLE IF NOT EXISTS repair_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  finding_id UUID NOT NULL REFERENCES repair_findings(id) ON DELETE CASCADE,
  mime VARCHAR(40) NOT NULL CHECK (mime IN ('image/jpeg', 'image/png')),
  size INTEGER NOT NULL,
  sha256 CHAR(64) NOT NULL,
  data BYTEA NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS repair_photos_finding_idx ON repair_photos (finding_id, created_at);

CREATE TABLE IF NOT EXISTS repair_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  event VARCHAR(40) NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS repair_events_order_idx ON repair_events (order_id, created_at);

-- Prueba inalterable. Se permite borrar solo en cascada (al eliminar la empresa completa), nunca directo.
CREATE OR REPLACE FUNCTION repair_evidence_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Los registros del servicio técnico no se pueden borrar (son la prueba ante un reclamo).';
  END IF;
  -- En hallazgos solo se puede marcar, una vez, que se avisó al cliente.
  IF TG_TABLE_NAME = 'repair_findings'
     AND OLD.notified_at IS NULL AND NEW.notified_at IS NOT NULL
     AND NEW.kind = OLD.kind AND NEW.title = OLD.title AND NEW.description IS NOT DISTINCT FROM OLD.description
     AND NEW.created_at = OLD.created_at AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
     AND NEW.order_id = OLD.order_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Los registros del servicio técnico no se pueden modificar (son la prueba ante un reclamo).';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS repair_findings_guard ON repair_findings;
CREATE TRIGGER repair_findings_guard BEFORE UPDATE OR DELETE ON repair_findings FOR EACH ROW EXECUTE FUNCTION repair_evidence_guard();
DROP TRIGGER IF EXISTS repair_photos_guard ON repair_photos;
CREATE TRIGGER repair_photos_guard BEFORE UPDATE OR DELETE ON repair_photos FOR EACH ROW EXECUTE FUNCTION repair_evidence_guard();
DROP TRIGGER IF EXISTS repair_events_guard ON repair_events;
CREATE TRIGGER repair_events_guard BEFORE UPDATE OR DELETE ON repair_events FOR EACH ROW EXECUTE FUNCTION repair_evidence_guard();

-- Las órdenes no se borran (se anulan); en cascada desde la empresa sí.
CREATE OR REPLACE FUNCTION repair_orders_no_delete() RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Las órdenes de servicio no se borran: anúlalas.';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS repair_orders_guard ON repair_orders;
CREATE TRIGGER repair_orders_guard BEFORE DELETE ON repair_orders FOR EACH ROW EXECUTE FUNCTION repair_orders_no_delete();
