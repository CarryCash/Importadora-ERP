-- D91: el servicio técnico se cobra con la venta (factura) de la Caja.
-- Cada orden queda unida a las ventas que la pagan: la de la recepción (botón «Servicio» en la venta)
-- y la del saldo al retirar. Lo pagado = suma de esas ventas que no estén anuladas.

CREATE TABLE IF NOT EXISTS repair_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id),
  order_id UUID NOT NULL REFERENCES repair_orders(id),
  sale_id UUID NOT NULL REFERENCES sales(id),
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('intake', 'payment')),
  product_ids UUID[] NOT NULL DEFAULT '{}',
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_id, sale_id)
);
CREATE INDEX IF NOT EXISTS repair_sales_sale_idx ON repair_sales (sale_id);
CREATE INDEX IF NOT EXISTS repair_sales_order_idx ON repair_sales (order_id);

CREATE OR REPLACE FUNCTION repair_sales_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La unión entre una orden de servicio técnico y su venta no se modifica ni se borra (si la venta se anula, deja de contar).';
END $$;
DROP TRIGGER IF EXISTS repair_sales_immutable ON repair_sales;
CREATE TRIGGER repair_sales_immutable BEFORE UPDATE OR DELETE ON repair_sales
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION repair_sales_guard();
