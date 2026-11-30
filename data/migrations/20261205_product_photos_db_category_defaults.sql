-- Productos (2026-11-30): fotos guardadas en la base de datos y valores por defecto por categoría.

-- 1. Fotos en la base de datos. Las versiones antiguas siguen en disco (storage_key); las nuevas
--    guardan el archivo en `content` y su storage_key queda como 'db'.
ALTER TABLE product_media_versions
  ADD COLUMN IF NOT EXISTS content BYTEA,
  ADD COLUMN IF NOT EXISTS width INT,
  ADD COLUMN IF NOT EXISTS height INT;
COMMENT ON COLUMN product_media_versions.content IS 'Archivo guardado en la base de datos (fotos del producto, máx. 5 MB).';

CREATE INDEX IF NOT EXISTS product_media_product_idx ON product_media(company_id, product_id) WHERE archived_at IS NULL;

-- 2. Valores por defecto de la categoría: los productos nuevos de la categoría los heredan.
ALTER TABLE product_categories
  ADD COLUMN IF NOT EXISTS default_iva_code VARCHAR(2) REFERENCES iva_tariffs(code),
  ADD COLUMN IF NOT EXISTS default_ad_valorem_rate NUMERIC(6,3) CHECK (default_ad_valorem_rate BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS target_margin_percent NUMERIC(5,2) CHECK (target_margin_percent > 0 AND target_margin_percent < 100);
COMMENT ON COLUMN product_categories.target_margin_percent IS 'Margen objetivo (sobre el precio) que propone la calculadora de precios.';
