-- Códigos de barras internos generados por el sistema (2026-12-01, aprobado por el propietario).
-- EAN-13 con prefijo 20 (uso interno de la empresa, no requiere afiliación a GS1): 20 + 10 dígitos
-- consecutivos + dígito verificador. Un contador por empresa evita que dos productos reciban el mismo.
CREATE TABLE IF NOT EXISTS company_barcode_sequences (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  last_value BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
