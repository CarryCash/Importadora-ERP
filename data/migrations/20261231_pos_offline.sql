-- POS, Fase F: venta sin conexión parcial (D61, 2026-12-06, aprobada por el propietario).
-- La caja guarda el catálogo en el equipo; si se cae Internet sigue vendiendo (contado, consumidor final
-- o el cliente ya elegido) y deja las ventas en una cola local. Al volver la conexión se envían con su
-- identificador único: el servidor las registra una sola vez y anota lo que haya que revisar.

-- ─── Parámetros (Cajas → Parámetros) ───────────────────────────────────────
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_enabled BOOLEAN NOT NULL DEFAULT true;
-- Tope por venta sin conexión (riesgo: no hay validación del servidor). 0 = sin tope.
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_max_amount NUMERIC(12,2) NOT NULL DEFAULT 300
  CHECK (offline_max_amount >= 0);
-- Horas que vale el catálogo guardado en la caja: más viejo, no se vende sin conexión (precios viejos).
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS offline_catalog_hours INT NOT NULL DEFAULT 24
  CHECK (offline_catalog_hours BETWEEN 1 AND 168);

-- ─── Ventas hechas sin conexión ────────────────────────────────────────────
-- Una fila por venta que llegó desde la cola de una caja. client_id es el identificador que la caja le
-- dio al venderla: con él, reenviarla no la duplica.
CREATE TABLE IF NOT EXISTS pos_offline_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id UUID NOT NULL,
  -- Número provisional impreso en el ticket sin conexión (ej. C01-SC-0007).
  offline_number VARCHAR(40) NOT NULL,
  cash_session_id UUID REFERENCES cash_sessions(id),
  cashier_id UUID REFERENCES users(id),
  terminal_id UUID REFERENCES pos_terminals(id),
  -- Hora en que se vendió en la caja (la del equipo) y lo que se cobró allí.
  sold_at TIMESTAMPTZ NOT NULL,
  charged_total NUMERIC(12,2) NOT NULL,
  payload JSONB NOT NULL,
  -- synced: registrada sin observaciones · review: registrada, con algo que revisar ·
  -- reviewed: revisada por el administrador · failed: no se pudo registrar · discarded: descartada con motivo.
  status VARCHAR(10) NOT NULL CHECK (status IN ('synced', 'review', 'reviewed', 'failed', 'discarded')),
  sale_id UUID REFERENCES sales(id),
  issues JSONB NOT NULL DEFAULT '[]',
  error TEXT,
  attempts INT NOT NULL DEFAULT 1,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  resolution_note TEXT,
  UNIQUE (company_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_pos_offline_sales_status ON pos_offline_sales(company_id, status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_offline_sales_sale ON pos_offline_sales(sale_id);
CREATE INDEX IF NOT EXISTS idx_pos_offline_sales_session ON pos_offline_sales(cash_session_id);
