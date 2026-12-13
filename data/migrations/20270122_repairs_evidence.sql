-- D88: Servicio técnico — evidencia más sólida.
--   (1) Sin firma manuscrita: la recepción, la aprobación y la entrega quedan como constancias con fecha,
--       hora y responsable (la columna signature queda solo para órdenes antiguas).
--   (2) Aprobación con medio (WhatsApp, presencial, llamada), precio autorizado y evidencia (captura).
--   (3) Avisos al cliente: «aviso registrado» y, aparte, «recepción confirmada»; con número de destino,
--       documento enviado (versión guardada con su huella) y evidencia.
--   (4) Correcciones como entradas nuevas que apuntan a la original (nunca se sobrescribe).
--   (5) Garantía: fecha de vencimiento guardada aparte, calculada desde la entrega; 7 días por defecto.
--   (6) Revisión al recibir: cargador o cable usado en las pruebas y aviso de privacidad informado.

ALTER TABLE repair_orders
  ADD COLUMN IF NOT EXISTS test_accessories TEXT,
  ADD COLUMN IF NOT EXISTS privacy_informed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS privacy_notice_version INTEGER,
  ADD COLUMN IF NOT EXISTS approval_channel VARCHAR(20),
  ADD COLUMN IF NOT EXISTS approved_price NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS warranty_expires_on DATE;
ALTER TABLE repair_orders ALTER COLUMN warranty_days SET DEFAULT 7;
DO $$ BEGIN
  ALTER TABLE repair_orders ADD CONSTRAINT repair_orders_approval_channel_check CHECK (approval_channel IN ('whatsapp', 'presencial', 'llamada'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Órdenes ya entregadas: vencimiento desde la fecha de entrega (hora de Ecuador).
UPDATE repair_orders
   SET warranty_expires_on = (delivered_at AT TIME ZONE 'America/Guayaquil')::date + warranty_days
 WHERE delivered_at IS NOT NULL AND status = 'delivered' AND warranty_days > 0 AND warranty_expires_on IS NULL;

-- Registros: se suman la aprobación del cliente y las correcciones.
ALTER TABLE repair_findings DROP CONSTRAINT IF EXISTS repair_findings_kind_check;
ALTER TABLE repair_findings ADD CONSTRAINT repair_findings_kind_check
  CHECK (kind IN ('intake', 'finding', 'repair', 'delivery', 'approval', 'correction'));
ALTER TABLE repair_findings ADD COLUMN IF NOT EXISTS corrects_id UUID REFERENCES repair_findings(id);
CREATE INDEX IF NOT EXISTS repair_findings_corrects_idx ON repair_findings (corrects_id) WHERE corrects_id IS NOT NULL;

-- Documentos enviados al cliente: se guarda el PDF exacto con su huella (versión numerada por tipo).
CREATE TABLE IF NOT EXISTS repair_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('intake', 'report', 'delivery')),
  version INTEGER NOT NULL,
  sha256 CHAR(64) NOT NULL,
  size INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (order_id, kind, version)
);

-- Avisos al cliente. kind 'sent' = aviso registrado; 'confirmed' = el cliente confirmó que lo recibió.
CREATE TABLE IF NOT EXISTS repair_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  finding_id UUID REFERENCES repair_findings(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES repair_notices(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('sent', 'confirmed')),
  method VARCHAR(20) NOT NULL CHECK (method IN ('whatsapp', 'llamada', 'presencial')),
  destination VARCHAR(30),
  document_id UUID REFERENCES repair_documents(id),
  topic VARCHAR(30) NOT NULL DEFAULT 'finding',
  note TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind = 'confirmed') = (parent_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS repair_notices_order_idx ON repair_notices (order_id, created_at);

-- Fotos: pueden ser evidencia de un aviso (captura del chat) en lugar de un registro.
ALTER TABLE repair_photos ALTER COLUMN finding_id DROP NOT NULL;
ALTER TABLE repair_photos ADD COLUMN IF NOT EXISTS notice_id UUID REFERENCES repair_notices(id) ON DELETE CASCADE;
DO $$ BEGIN
  ALTER TABLE repair_photos ADD CONSTRAINT repair_photos_owner_check CHECK (num_nonnulls(finding_id, notice_id) = 1);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- La regla de «no se modifica ni se borra» ahora cubre también correcciones, documentos y avisos.
CREATE OR REPLACE FUNCTION repair_evidence_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Los registros del servicio técnico no se pueden borrar (son la prueba ante un reclamo).';
  END IF;
  -- En hallazgos solo se puede marcar, una vez, que se avisó al cliente.
  -- (IF anidado: PL/pgSQL no corta el AND, y las otras tablas no tienen notified_at.)
  IF TG_TABLE_NAME = 'repair_findings' THEN
    IF OLD.notified_at IS NULL AND NEW.notified_at IS NOT NULL
       AND NEW.kind = OLD.kind AND NEW.title = OLD.title AND NEW.description IS NOT DISTINCT FROM OLD.description
       AND NEW.created_at = OLD.created_at AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
       AND NEW.order_id = OLD.order_id AND NEW.corrects_id IS NOT DISTINCT FROM OLD.corrects_id THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Los registros del servicio técnico no se pueden modificar (son la prueba ante un reclamo).';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS repair_documents_guard ON repair_documents;
CREATE TRIGGER repair_documents_guard BEFORE UPDATE OR DELETE ON repair_documents FOR EACH ROW EXECUTE FUNCTION repair_evidence_guard();
DROP TRIGGER IF EXISTS repair_notices_guard ON repair_notices;
CREATE TRIGGER repair_notices_guard BEFORE UPDATE OR DELETE ON repair_notices FOR EACH ROW EXECUTE FUNCTION repair_evidence_guard();

-- Garantía comercial: 7 días por defecto. Si la empresa tenía el valor anterior por defecto (30), pasa a 7;
-- un valor distinto que el administrador eligió se respeta. Las órdenes ya recibidas conservan lo acordado.
UPDATE company_settings
   SET settings = jsonb_set(settings, '{repairs,warrantyDays}', '7')
 WHERE settings->'repairs'->>'warrantyDays' = '30';
