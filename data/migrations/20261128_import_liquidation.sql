-- Liquidación de importación al estilo ecuatoriano (2026-11-29).
-- Antes: el costo total (incluido el IVA) se repartía por igual entre todas las unidades.
-- Ahora: FOB por línea → flete y seguro prorrateados → CIF → ad valorem (por partida) → FODINFA
-- → ISD → gastos locales = costo de importación. El IVA de importación es crédito tributario
-- y NO forma parte del costo.

-- 1. Parámetros tributarios con fuente y vigencia (D15). Se leen por fecha; nunca constantes en el código.
CREATE TABLE IF NOT EXISTS tax_parameters (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  code VARCHAR(40) NOT NULL,
  value NUMERIC(10,4) NOT NULL CHECK (value >= 0),
  valid_from DATE NOT NULL,
  valid_until DATE,
  description TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (code, valid_from),
  CHECK (valid_until IS NULL OR valid_until >= valid_from)
);

INSERT INTO tax_parameters(code, value, valid_from, description, source) VALUES
  ('FODINFA_RATE', 0.5, '2000-01-01', 'FODINFA: % sobre el valor CIF de las importaciones',
   'Ley del Fondo de Desarrollo para la Infancia (FODINFA), administrado por SENAE. Validar con el asesor tributario.'),
  ('ISD_RATE', 5, '2024-01-01', 'Impuesto a la Salida de Divisas: % sobre los pagos al exterior',
   'Ley Reformatoria para la Equidad Tributaria del Ecuador y reformas posteriores. Hay exenciones y créditos según el bien: validar con el asesor tributario.'),
  ('IMPORT_IVA_RATE', 15, '2024-04-01', 'IVA en la importación: % sobre CIF + ad valorem + FODINFA (crédito tributario)',
   'Ley Orgánica para Enfrentar el Conflicto Armado Interno, la Crisis Social y Económica (IVA 15 % desde abril de 2024).')
ON CONFLICT (code, valid_from) DO NOTHING;

-- 2. Cabecera: tasas usadas (copia de los parámetros a la fecha) y nuevos rubros.
ALTER TABLE imports
  ADD COLUMN IF NOT EXISTS fodinfa_rate NUMERIC(6,3) NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS isd_rate NUMERIC(6,3) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS isd_applies BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS isd_cost NUMERIC(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS import_iva_rate NUMERIC(6,3) NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS local_costs NUMERIC(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customs_declaration_number VARCHAR(40),
  ADD COLUMN IF NOT EXISTS liquidated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS liquidation_method VARCHAR(20) NOT NULL DEFAULT 'legacy_even';

COMMENT ON COLUMN imports.iva_cost IS 'IVA pagado en la importación: crédito tributario, no es costo del inventario.';
COMMENT ON COLUMN imports.total_cost IS 'Costo de importación (landed cost) sin IVA: CIF + ad valorem + FODINFA + ISD + gastos locales.';
COMMENT ON COLUMN imports.arcsa_taxes IS 'Permisos y tasas de control previo (ARCSA, INEN, Agrocalidad): gasto local prorrateado.';
COMMENT ON COLUMN imports.local_costs IS 'Gastos locales: agente de aduana, transporte interno, almacenaje, demoraje.';
COMMENT ON COLUMN imports.liquidation_method IS 'legacy_even: importaciones anteriores (reparto por unidad); fob_prorata: liquidación por valor FOB.';

-- 3. Líneas: precio FOB, tarifa ad valorem y el desglose de la liquidación.
ALTER TABLE import_items
  ADD COLUMN IF NOT EXISTS fob_unit_price NUMERIC(15,4) NOT NULL DEFAULT 0 CHECK (fob_unit_price >= 0),
  ADD COLUMN IF NOT EXISTS ad_valorem_rate NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (ad_valorem_rate BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS fob_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS freight_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS insurance_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cif_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ad_valorem_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fodinfa_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS isd_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS local_costs_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS iva_amount NUMERIC(15,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS landed_total NUMERIC(15,4) NOT NULL DEFAULT 0;

COMMENT ON COLUMN import_items.unit_cost IS 'Costo unitario de importación (landed_total / cantidad), sin IVA. Pasa al lote al recibir.';
