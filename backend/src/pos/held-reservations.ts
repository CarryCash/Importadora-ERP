type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/**
 * Unidades de un producto apartadas por ventas en espera vigentes de la sucursal (D53).
 * `exceptHeldId`: la venta en espera que se está cobrando o guardando no se cuenta a sí misma.
 */
export async function reservedQuantity(client: Db, companyId: string, branchId: string, productId: string, exceptHeldId: string | null = null) {
  const row = (await client.query(
    `SELECT COALESCE(SUM(hi.quantity), 0)::numeric q
     FROM pos_held_sale_items hi JOIN pos_held_sales h ON h.id = hi.held_sale_id
     WHERE h.company_id = $1 AND h.branch_id = $2 AND hi.product_id = $3 AND h.reserves_stock
       AND h.status IN ('held', 'resumed') AND h.expires_at > now() AND ($4::uuid IS NULL OR h.id <> $4)`,
    [companyId, branchId, productId, exceptHeldId],
  )).rows[0];
  return Number(row?.q ?? 0);
}

/** Stock disponible para vender de un producto en las bodegas físicas de la sucursal. */
export async function availableQuantity(client: Db, companyId: string, branchId: string, productId: string) {
  const row = (await client.query(
    `SELECT COALESCE(SUM(i.quantity), 0)::numeric q
     FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
     JOIN storage_locations l ON l.id = i.storage_location_id
     WHERE b.product_id = $1 AND w.company_id = $2 AND w.branch_id = $3 AND w.type = 'physical'
       AND i.stock_status = 'available' AND l.status = 'active'`,
    [productId, companyId, branchId],
  )).rows[0];
  return Number(row?.q ?? 0);
}
