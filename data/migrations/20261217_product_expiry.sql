-- ¿El producto tiene fecha de vencimiento? (D45, 2026-12-06, aprobado por el propietario).
-- Solo los que vencen (alimentos, medicinas, cosméticos, químicos…) piden lote y vencimiento al entrar
-- mercadería. Los demás reciben un lote automático y sin fecha (2099-12-31 internamente).
ALTER TABLE products ADD COLUMN IF NOT EXISTS has_expiry BOOLEAN NOT NULL DEFAULT false;

-- Productos que ya tienen lotes con fecha real quedan marcados como «vence».
UPDATE products p SET has_expiry = true
WHERE EXISTS (
  SELECT 1 FROM product_batches b
  WHERE b.product_id = p.id AND b.expiration_date < DATE '2099-01-01' AND lower(COALESCE(b.batch_number, '')) NOT IN ('automatico', 'automático')
);

-- Corrección: lotes donde se escribió «Automático» como número de lote. Se les pone el número que el
-- sistema habría generado y se les quita el vencimiento si el producto no vence (las unidades y el
-- costo no cambian).
UPDATE product_batches b
SET batch_number = 'INI-' || to_char(b.created_at AT TIME ZONE 'America/Guayaquil', 'YYYYMMDD') || '-' || rtrim(left(COALESCE(NULLIF(btrim(p.sku), ''), 'P'), 20), '-'),
    expiration_date = CASE WHEN p.has_expiry THEN b.expiration_date ELSE DATE '2099-12-31' END
FROM products p
WHERE p.id = b.product_id AND lower(COALESCE(b.batch_number, '')) IN ('automatico', 'automático');
