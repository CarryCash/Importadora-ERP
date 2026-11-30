-- Productos enfocados en Ecuador (2026-11-30):
--   1. catálogo de tarifas de IVA con el código del SRI (editable por el admin),
--   2. tarifa IVA por código en cada producto (No objeto y Exento son 0 % pero distintos para el SRI),
--   3. subpartida arancelaria y ad valorem del producto (la importación los propone solos).

CREATE TABLE IF NOT EXISTS iva_tariffs (
  code VARCHAR(2) PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  rate NUMERIC(5,2) NOT NULL CHECK (rate BETWEEN 0 AND 100),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INT NOT NULL DEFAULT 100,
  source TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ
);

-- Códigos de la tabla "Tarifa del IVA" de la ficha técnica de comprobantes electrónicos del SRI.
-- Las tarifas históricas quedan inactivas: se conservan para productos y ventas antiguos.
INSERT INTO iva_tariffs(code, name, rate, is_active, sort_order, source) VALUES
  ('4', 'IVA 15 %', 15, true, 10, 'Tarifa general desde abril de 2024 (Ley Orgánica para Enfrentar el Conflicto Armado Interno).'),
  ('5', 'IVA 5 %', 5, true, 20, 'Tarifa reducida (materiales de construcción y otros bienes señalados por la ley).'),
  ('0', 'IVA 0 %', 0, true, 30, 'Bienes y servicios con tarifa 0 % (Ley de Régimen Tributario Interno).'),
  ('6', 'No objeto de IVA', 0, true, 40, 'Operaciones no objeto de IVA (LRTI).'),
  ('7', 'Exento de IVA', 0, true, 50, 'Operaciones exentas de IVA (LRTI).'),
  ('2', 'IVA 12 % (histórico)', 12, false, 90, 'Tarifa general hasta marzo de 2024.'),
  ('3', 'IVA 14 % (histórico)', 14, false, 91, 'Tarifa temporal 2016-2017.'),
  ('10', 'IVA 13 % (histórico)', 13, false, 92, 'Tarifa no vigente como general: validar con el asesor tributario.')
ON CONFLICT (code) DO NOTHING;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS iva_code VARCHAR(2) REFERENCES iva_tariffs(code),
  ADD COLUMN IF NOT EXISTS tariff_code VARCHAR(13),
  ADD COLUMN IF NOT EXISTS ad_valorem_rate NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (ad_valorem_rate BETWEEN 0 AND 100);

-- Código según la tarifa que ya tenían. No se cambia ninguna tarifa aquí: los productos en 13 %
-- quedan marcados como "IVA no vigente" y el admin los corrige con el cambio masivo de IVA.
UPDATE products SET iva_code = CASE iva_rate
  WHEN 15 THEN '4' WHEN 5 THEN '5' WHEN 0 THEN '0' WHEN 12 THEN '2' WHEN 14 THEN '3' WHEN 13 THEN '10' ELSE NULL END
WHERE iva_code IS NULL;

-- Productos nuevos: IVA general vigente (antes el valor por defecto era 13 %).
ALTER TABLE products ALTER COLUMN iva_rate SET DEFAULT 15;
ALTER TABLE products ALTER COLUMN iva_code SET DEFAULT '4';

COMMENT ON COLUMN products.tariff_code IS 'Subpartida arancelaria (10 dígitos del arancel del Ecuador, puede incluir el código TNAN).';
COMMENT ON COLUMN products.ad_valorem_rate IS 'Tarifa ad valorem habitual de la subpartida (%); la importación la propone por defecto.';
