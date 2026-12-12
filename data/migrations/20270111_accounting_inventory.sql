-- Contabilidad etapa 3: asientos de compras, importaciones, recepciones y ajustes de inventario (D73).

-- 1. Deuda automática por la liquidación aduanera de cada importación (flete y seguro internacional,
--    aranceles, FODINFA, ISD, ICE, salvaguardia, gastos locales e IVA de importación).
ALTER TABLE payables DROP CONSTRAINT IF EXISTS payables_source_type_check;
ALTER TABLE payables ADD CONSTRAINT payables_source_type_check
  CHECK (source_type IN ('purchase', 'import', 'import_cost', 'import_customs', 'expense'));

-- 2. Asientos que se sincronizan por diferencia con un documento (una deuda que cambia o se anula).
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ref_type VARCHAR(40);
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ref_id UUID;
CREATE INDEX IF NOT EXISTS journal_entries_ref_idx ON journal_entries(company_id, ref_type, ref_id) WHERE ref_id IS NOT NULL;

-- 3. Parte de un gasto de importación registrado después de recibir que corresponde a lo que aún no llega.
ALTER TABLE import_costs ADD COLUMN IF NOT EXISTS in_transit_share NUMERIC(14, 2);

-- 4. Cuentas nuevas del plan base.
INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code, is_group, system_key)
SELECT c.id, a.code, a.name, a.account_type, a.normal_side, a.parent_code, a.is_group, a.system_key
FROM companies c
CROSS JOIN (VALUES
  ('1.1.02.02', 'Devoluciones a proveedores por cobrar',          'asset',   'debit',  '1.1.02', false, 'supplier_returns'),
  ('1.1.03.02', 'Mercadería en tránsito y compras por liquidar',  'asset',   'debit',  '1.1.03', false, 'inventory_transit'),
  ('4.2',       'OTROS INGRESOS',                                 'income',  'credit', '4',      true,  NULL),
  ('4.2.01.01', 'Sobrantes y ajustes de inventario',              'income',  'credit', '4.2',    false, 'inventory_gain'),
  ('5.2.02.01', 'Pérdidas, bajas y faltantes de inventario',      'expense', 'debit',  '5',      false, 'inventory_loss')
) AS a(code, name, account_type, normal_side, parent_code, is_group, system_key)
WHERE EXISTS (SELECT 1 FROM accounting_accounts x WHERE x.company_id = c.id)
ON CONFLICT DO NOTHING;
