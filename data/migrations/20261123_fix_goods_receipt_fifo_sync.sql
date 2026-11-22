-- Corrige sync_goods_receipt_to_enterprise_fifo (definida en 20261122_enterprise_closing_and_cost_centers.sql).
-- Desde esa migración, cerrar cualquier recepción respondía 500. Errores de la versión anterior:
--   1. Insertaba operation_type 'RECEIPT' y status 'CONFIRMED'; las restricciones de
--      inventory_movements solo aceptan minúsculas ('receipt', 'confirmed').
--   2. Su ON CONFLICT de inventory_balances usaba COALESCE(location_id, …), que no coincide con
--      ningún índice único; el real es uq_inventory_balance
--      (company_id, product_id, warehouse_id, location_id, lot_id) NULLS NOT DISTINCT.
--   3. Escribía available_stock, que es una columna calculada (physical - reserved - blocked).
--   4. No llenaba inventory_cost_layers.unit_cost (NOT NULL).
--   5. No indicaba ubicación (inventory_balances.location_id es NOT NULL).
--
-- Cambios de criterio (decisión del propietario, 2026-11-22; ver docs/backend/ISOLATION_AUDIT.md §5.3):
--   a. Bodega, ubicación y lote se toman del inventario que acaba de crear el cierre
--      (ReceivingRepository.closeReceipt), no de la bodega destino del documento: la mercancía
--      retenida (cuarentena, daños) se guarda en la bodega de cuarentena y la capa debe reflejarlo.
--   b. Las recepciones de una transferencia no crean capas ni saldos: la mercancía ya existía en
--      la empresa y solo cambió de bodega; crearlas duplicaría costo y stock.
-- Sin cambios: solo generan capa las líneas aprobadas en calidad con cantidad recibida (las
-- rechazadas o retenidas se guardan en cuarentena sin capa, como antes) y el costo de una
-- importación se toma de import_items.unit_cost cuando es mayor que cero.

CREATE OR REPLACE FUNCTION sync_goods_receipt_to_enterprise_fifo(p_company UUID, p_receipt UUID, p_actor UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_receipt goods_receipts%ROWTYPE;
  v_item RECORD;
  v_stock RECORD;
  v_unit_cost NUMERIC(15,4);
  v_mov_id UUID;
  v_mov_number VARCHAR(40);
  v_seq BIGINT;
BEGIN
  SELECT * INTO v_receipt FROM goods_receipts WHERE id = p_receipt AND company_id = p_company FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recepción no encontrada.' USING ERRCODE = 'P0002';
  END IF;

  -- (b) Una transferencia entre bodegas no es una entrada de mercancía nueva.
  IF v_receipt.source_type = 'transfer' THEN
    RETURN;
  END IF;

  SELECT nextval('inventory_movement_number_seq') INTO v_seq;
  v_mov_number := 'MOV-' || to_char(CURRENT_TIMESTAMP, 'YYYY') || '-' || lpad(v_seq::text, 6, '0');

  INSERT INTO inventory_movements (
    company_id, movement_number, operation_type, status,
    reference_doc_type, reference_doc_id,
    notes, created_by, confirmed_at
  ) VALUES (
    p_company, v_mov_number, 'receipt', 'confirmed',
    'goods_receipt', p_receipt,
    'Recepción formal cerrada ' || v_receipt.receipt_number,
    p_actor, CURRENT_TIMESTAMP
  ) RETURNING id INTO v_mov_id;

  FOR v_item IN
    SELECT gri.*
    FROM goods_receipt_items gri
    WHERE gri.receipt_id = p_receipt AND gri.quality_status = 'approved' AND gri.received_quantity > 0
  LOOP
    v_unit_cost := COALESCE(v_item.unit_cost, 0);
    IF v_receipt.source_type = 'import' AND v_item.source_line_id IS NOT NULL THEN
      SELECT unit_cost INTO v_unit_cost FROM import_items WHERE id = v_item.source_line_id;
      IF v_unit_cost IS NULL OR v_unit_cost <= 0 THEN
        v_unit_cost := COALESCE(v_item.unit_cost, 0);
      END IF;
    END IF;

    -- (a) Dónde quedó realmente la mercancía: el lote es nuevo por línea, así que su inventario es único.
    SELECT i.warehouse_id, i.storage_location_id INTO v_stock
    FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id
    WHERE i.batch_id = v_item.batch_id AND w.company_id = p_company AND i.quantity > 0
    ORDER BY i.last_updated DESC LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No se encontró el inventario recibido de la línea %.', v_item.id USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO inventory_cost_layers (
      company_id, product_id, warehouse_id, location_id, lot_id,
      origin_doc_type, origin_doc_id, origin_doc_line_id,
      initial_quantity, remaining_quantity,
      unit_cost, functional_unit_cost, effective_date, status
    ) VALUES (
      p_company, v_item.product_id, v_stock.warehouse_id, v_stock.storage_location_id, v_item.batch_id,
      'goods_receipt', p_receipt, v_item.id,
      v_item.received_quantity, v_item.received_quantity,
      v_unit_cost, v_unit_cost, CURRENT_TIMESTAMP, 'active'
    );

    INSERT INTO inventory_balances (
      company_id, product_id, warehouse_id, location_id, lot_id, physical_stock
    ) VALUES (
      p_company, v_item.product_id, v_stock.warehouse_id, v_stock.storage_location_id, v_item.batch_id, v_item.received_quantity
    )
    ON CONFLICT (company_id, product_id, warehouse_id, location_id, lot_id)
    DO UPDATE SET
      physical_stock = inventory_balances.physical_stock + EXCLUDED.physical_stock,
      last_reconciled_at = CURRENT_TIMESTAMP;

    INSERT INTO inventory_movement_lines (
      movement_id, product_id, lot_id, to_warehouse_id, to_location_id,
      quantity, unit_cost, total_cost
    ) VALUES (
      v_mov_id, v_item.product_id, v_item.batch_id, v_stock.warehouse_id, v_stock.storage_location_id,
      v_item.received_quantity, v_unit_cost, (v_item.received_quantity * v_unit_cost)
    );
  END LOOP;
END;
$$;
