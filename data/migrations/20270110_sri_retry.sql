-- SRI etapa 2: reintentos seguros y corrección de comprobantes.
-- «returned» = DEVUELTA en recepción: el SRI no registró la clave; se corrige y reenvía con la MISMA clave.
-- «rejected» = NO AUTORIZADO: la clave queda usada; al corregir se genera una clave nueva con el mismo número.

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'sri_documents' AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%draft_xml%'
  LOOP
    EXECUTE format('ALTER TABLE sri_documents DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE sri_documents
  ADD CONSTRAINT sri_documents_status_check
  CHECK (status IN ('draft_xml', 'signed', 'sent', 'authorized', 'returned', 'rejected', 'error'));

-- Claves de acceso anteriores del mismo comprobante (rechazadas por el SRI), para auditoría.
ALTER TABLE sri_documents ADD COLUMN IF NOT EXISTS previous_access_keys JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE sri_documents ADD COLUMN IF NOT EXISTS regenerated_count INT NOT NULL DEFAULT 0;
