-- D16 — Numeración de ventas por empresa, sucursal y año (docs/pos/DISENO_POS.md §2).
-- Antes: VTA-AAAA-NNNN con COUNT(*) de las ventas de TODAS las empresas, un candado por año
-- compartido entre empresas y UNIQUE (sale_number) global.
-- Ahora: contador transaccional como invoice_internal_sequences, formato
-- VTA-{SUCURSAL}-{AAAA}-{000001} y unicidad por empresa.
-- Los números ya emitidos (formato anterior) se conservan; el formato nuevo no puede chocar con ellos.

CREATE TABLE IF NOT EXISTS sale_number_sequences (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  document_year SMALLINT NOT NULL CHECK (document_year BETWEEN 2000 AND 9999),
  last_sequence BIGINT NOT NULL CHECK (last_sequence > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, branch_id, document_year),
  FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE sale_number_sequences IS
  'Último correlativo de venta emitido por empresa, sucursal y año (D16). Se actualiza con INSERT … ON CONFLICT dentro de la transacción de la venta.';

-- El formato nuevo ocupa hasta 28 caracteres (VTA- + código de sucursal de 12 + -AAAA- + 6 dígitos);
-- la columna era VARCHAR(20).
ALTER TABLE sales ALTER COLUMN sale_number TYPE VARCHAR(40);

ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_sale_number_key;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_company_sale_number_key') THEN
    ALTER TABLE sales ADD CONSTRAINT sales_company_sale_number_key UNIQUE (company_id, sale_number);
  END IF;
END $$;
