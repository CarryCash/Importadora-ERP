-- SKU y código de barras únicos por empresa (2026-12-01, aprobado por el propietario).
-- Antes eran únicos en todo el sistema: dos empresas no podían usar el mismo SKU ni el mismo
-- código de barras (un EAN de fábrica es el mismo para cualquier importadora que lo venda).
-- La unicidad del SKU por empresa ya existe (products_company_sku_idx, sin distinguir mayúsculas).

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_sku_key;
DROP INDEX IF EXISTS products_sku_key;

DROP INDEX IF EXISTS products_barcode_unique_idx;
CREATE UNIQUE INDEX IF NOT EXISTS products_company_barcode_idx
  ON products(company_id, barcode)
  WHERE barcode IS NOT NULL AND barcode <> '';

-- Las búsquedas por SKU y código de barras siguen usando índices (antes los daban las restricciones globales).
CREATE INDEX IF NOT EXISTS products_sku_lookup_idx ON products(sku);
