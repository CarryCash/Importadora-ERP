-- Cartera de clientes enfocada en Ecuador (2026-11-29): perfil tributario del cliente.
-- Estos datos deciden qué retenciones aplicará el cliente al pagar y cómo se emite su
-- comprobante electrónico. Los campos que la pantalla dejó de usar (GPS, días de visita,
-- descuento fijo, nivel de precio en texto) se conservan en la tabla, sin borrar datos.

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS special_taxpayer BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS special_taxpayer_resolution VARCHAR(40),
  ADD COLUMN IF NOT EXISTS withholding_agent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS accounting_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS price_list_id UUID REFERENCES product_price_lists(id) ON DELETE SET NULL;

COMMENT ON COLUMN customers.sri_regime IS 'Régimen tributario: GENERAL, RIMPE_EMPRENDEDOR o RIMPE_NEGOCIO_POPULAR.';
COMMENT ON COLUMN customers.special_taxpayer IS 'Contribuyente especial designado por el SRI (número de resolución en special_taxpayer_resolution).';
COMMENT ON COLUMN customers.withholding_agent IS 'Agente de retención: retendrá IVA y/o renta al pagar nuestras facturas.';
COMMENT ON COLUMN customers.accounting_required IS 'Obligado a llevar contabilidad.';
COMMENT ON COLUMN customers.price_list_id IS 'Lista de precios aprobada que se le aplica por defecto (POS y ventas).';

-- Regímenes antiguos en texto libre → códigos.
UPDATE customers SET sri_regime = CASE
  WHEN sri_regime ILIKE '%popular%' THEN 'RIMPE_NEGOCIO_POPULAR'
  WHEN sri_regime ILIKE '%rimpe%' OR sri_regime ILIKE '%emprend%' THEN 'RIMPE_EMPRENDEDOR'
  WHEN sri_regime IS NULL OR trim(sri_regime) = '' THEN NULL
  ELSE 'GENERAL' END;
