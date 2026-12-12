-- POS: unidades, peso y fraccionados; documentos y vendedores; productividad y tipos de negocio
-- (D54–D56, 2026-12-06, aprobado por el propietario: «ejecuta todo de una vez»).

-- ─── Cantidades con decimales ───────────────────────────────────────────────
-- Metros, kilos y litros: todas las cantidades de stock y documentos pasan de entero a 3 decimales.
-- El cambio no pierde datos (un entero es un decimal exacto). Los productos que se venden por unidad
-- siguen exigiendo enteros en la aplicación.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name, c.column_name FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.data_type IN ('integer', 'bigint', 'smallint')
      AND (c.table_name, c.column_name) IN (
        ('inventory', 'quantity'), ('stock_movements', 'quantity_change'), ('sales_items', 'quantity'),
        ('return_items', 'quantity'), ('return_items', 'received_quantity'), ('quote_items', 'quantity'),
        ('quarantine_resolutions', 'quantity'), ('dispatch_event_items', 'quantity'),
        ('fulfillment_items', 'ordered_quantity'), ('fulfillment_items', 'picked_quantity'),
        ('fulfillment_items', 'packed_quantity'), ('fulfillment_items', 'dispatched_quantity'),
        ('fulfillment_package_items', 'quantity'), ('fulfillment_package_items', 'dispatched_quantity'),
        ('fulfillment_picks', 'quantity'), ('fulfillment_picks', 'dispatched_quantity'),
        ('fulfillment_wave_items', 'quantity'), ('fulfillment_wave_items', 'picked_quantity'),
        ('goods_receipt_items', 'expected_quantity'), ('goods_receipt_items', 'received_quantity'),
        ('goods_receipt_items', 'damaged_quantity'), ('goods_receipt_items', 'missing_quantity'),
        ('goods_receipt_items', 'surplus_quantity'), ('import_items', 'expected_quantity'),
        ('import_items', 'received_quantity'), ('purchase_order_items', 'ordered_quantity'),
        ('purchase_order_items', 'received_quantity'), ('inventory_transfer_items', 'requested_quantity'),
        ('inventory_transfer_items', 'shipped_quantity'), ('inventory_transfer_items', 'received_quantity'),
        ('inventory_transfer_items', 'damaged_quantity'), ('inventory_transfer_items', 'lost_quantity'),
        ('inventory_transfer_receipt_items', 'received_quantity'), ('inventory_transfer_receipt_items', 'damaged_quantity'),
        ('inventory_transfer_receipt_items', 'lost_quantity'), ('warehouse_transfer_items', 'quantity'),
        ('warehouse_transfer_items', 'received_quantity'), ('logistics_inventory_count_lines', 'counted_quantity'),
        ('logistics_inventory_count_lines', 'expected_quantity'), ('tms_stop_items', 'expected_quantity'),
        ('tms_stop_items', 'delivered_quantity'), ('logistics_quality_inspections', 'accepted_quantity'),
        ('logistics_quality_inspections', 'rejected_quantity')
      )
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(14,3)', r.table_name, r.column_name);
  END LOOP;
END $$;

-- ─── Cómo se vende cada producto ────────────────────────────────────────────
ALTER TABLE products ADD COLUMN IF NOT EXISTS allows_decimals BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS measure_unit VARCHAR(12) NOT NULL DEFAULT 'u';
-- PLU de balanza (código corto que imprime la balanza en la etiqueta de peso).
ALTER TABLE products ADD COLUMN IF NOT EXISTS scale_plu VARCHAR(6);
CREATE UNIQUE INDEX IF NOT EXISTS products_scale_plu_uq ON products (company_id, scale_plu) WHERE scale_plu IS NOT NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS warranty_months SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_warranty_months_check;
ALTER TABLE products ADD CONSTRAINT products_warranty_months_check CHECK (warranty_months >= 0 AND warranty_months <= 120);
-- Botón rápido en el modo táctil de la caja.
ALTER TABLE products ADD COLUMN IF NOT EXISTS pos_quick BOOLEAN NOT NULL DEFAULT false;

-- Presentaciones: unidad, paquete de 6, caja de 24… con su código de barras y su precio.
CREATE TABLE IF NOT EXISTS product_presentations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL,
  factor NUMERIC(14,3) NOT NULL CHECK (factor > 0),
  barcode VARCHAR(64),
  -- Precio de la presentación completa (sin IVA). Vacío: factor × precio de la unidad.
  sale_price NUMERIC(14,4) CHECK (sale_price IS NULL OR sale_price > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_presentations_barcode_uq ON product_presentations (company_id, barcode) WHERE barcode IS NOT NULL;

ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS presentation_id UUID REFERENCES product_presentations(id);
ALTER TABLE sales_items ADD COLUMN IF NOT EXISTS warranty_until DATE;

-- ─── Parámetros de la caja ──────────────────────────────────────────────────
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS scale_enabled BOOLEAN NOT NULL DEFAULT false;
-- Prefijo de las etiquetas de balanza (EAN-13 que empieza con 2). El 20 ya lo usan los códigos internos (D33).
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS scale_prefix VARCHAR(2) NOT NULL DEFAULT '27';
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS scale_mode VARCHAR(6) NOT NULL DEFAULT 'weight';
ALTER TABLE pos_settings DROP CONSTRAINT IF EXISTS pos_settings_scale_check;
ALTER TABLE pos_settings ADD CONSTRAINT pos_settings_scale_check
  CHECK (scale_prefix ~ '^2[1-9]$' AND scale_mode IN ('weight', 'price'));

-- Impresora de cada caja: ancho del papel, copias del ticket e impresión automática al cobrar.
ALTER TABLE pos_terminals ADD COLUMN IF NOT EXISTS paper_width SMALLINT NOT NULL DEFAULT 80;
ALTER TABLE pos_terminals ADD COLUMN IF NOT EXISTS print_copies SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE pos_terminals ADD COLUMN IF NOT EXISTS auto_print BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pos_terminals DROP CONSTRAINT IF EXISTS pos_terminals_printer_check;
ALTER TABLE pos_terminals ADD CONSTRAINT pos_terminals_printer_check CHECK (paper_width IN (58, 80) AND print_copies BETWEEN 1 AND 3);

-- ─── Vender sin stock (existencias negativas) ───────────────────────────────
-- Si la empresa lo permite, la parte que falta queda pendiente de regularizar (no se deja el stock
-- en negativo): cuando llega mercadería, alguien de bodega la descuenta desde el ERP.
CREATE TABLE IF NOT EXISTS pos_stock_shortages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES branches(id),
  sale_id UUID NOT NULL REFERENCES sales(id),
  sale_item_id UUID NOT NULL REFERENCES sales_items(id),
  product_id UUID NOT NULL REFERENCES products(id),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'regularized', 'cancelled')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  regularized_by UUID REFERENCES users(id),
  regularized_at TIMESTAMPTZ,
  notes VARCHAR(300)
);
CREATE INDEX IF NOT EXISTS pos_stock_shortages_open_idx ON pos_stock_shortages (company_id, status);

-- ─── Vendedor y cotización ──────────────────────────────────────────────────
-- Vendedor: quien atendió al cliente (puede no ser el cajero). Reportes y comisiones por vendedor.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES users(id);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS quote_id UUID REFERENCES quotes(id);
ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_status_check;
ALTER TABLE quotes ADD CONSTRAINT quotes_status_check CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'converted'));
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS converted_sale_id UUID REFERENCES sales(id);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ;

-- ─── Plantillas de productos ────────────────────────────────────────────────
-- Valores iniciales por tipo de negocio (unidad de medida, decimales, IVA, series, vencimiento,
-- garantía y presentaciones). La empresa las edita; se siembran las de ejemplo al primer uso.
CREATE TABLE IF NOT EXISTS product_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  business_type VARCHAR(40),
  defaults JSONB NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
