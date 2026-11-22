-- D12 — Cajas, sesiones de caja y movimientos de efectivo (Etapa 2.2).
-- Diseño aprobado: docs/pos/DISENO_POS.md §3–4.

-- 1. Cajas (puntos de venta) por sucursal.
CREATE TABLE IF NOT EXISTS pos_terminals (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  code VARCHAR(20) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  name VARCHAR(80) NOT NULL,
  -- Reservado para la factura electrónica (Etapa 8): punto de emisión SRI de 3 dígitos.
  emission_point CHAR(3) NOT NULL CHECK (emission_point ~ '^[0-9]{3}$'),
  last_z_number INTEGER NOT NULL DEFAULT 0 CHECK (last_z_number >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id) ON DELETE CASCADE,
  UNIQUE (company_id, code),
  UNIQUE (branch_id, emission_point),
  UNIQUE (company_id, id)
);

-- 2. Sesiones (turno de un cajero en una caja).
CREATE TABLE IF NOT EXISTS cash_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  terminal_id UUID NOT NULL,
  cashier_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_float NUMERIC(12,2) NOT NULL CHECK (opening_float >= 0),
  opening_notes TEXT,
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  expected_cash NUMERIC(12,2),
  counted_cash NUMERIC(12,2) CHECK (counted_cash >= 0),
  difference NUMERIC(12,2),
  count_detail JSONB,
  closing_notes TEXT,
  forced_close BOOLEAN NOT NULL DEFAULT FALSE,
  z_number INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (company_id, branch_id) REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, terminal_id) REFERENCES pos_terminals(company_id, id) ON DELETE RESTRICT,
  UNIQUE (company_id, id),
  UNIQUE (terminal_id, z_number),
  CHECK (
    (status = 'open' AND closed_at IS NULL AND z_number IS NULL)
    OR (status = 'closed' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND z_number IS NOT NULL
        AND expected_cash IS NOT NULL AND counted_cash IS NOT NULL AND difference IS NOT NULL)
  )
);

-- Una sola sesión abierta por caja y una sola por cajero.
CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_one_open_per_terminal ON cash_sessions(terminal_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_one_open_per_cashier ON cash_sessions(company_id, cashier_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS cash_sessions_company_opened_idx ON cash_sessions(company_id, opened_at DESC);

-- 3. Ingresos y egresos manuales de efectivo.
CREATE TABLE IF NOT EXISTS cash_movements (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  session_id UUID NOT NULL,
  movement_type VARCHAR(10) NOT NULL CHECK (movement_type IN ('cash_in', 'cash_out')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (company_id, session_id) REFERENCES cash_sessions(company_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS cash_movements_session_idx ON cash_movements(session_id, created_at);

-- 4. Enlace de las ventas con la caja y vuelto (los usa la venta del POS, Etapa 2.3).
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS cash_session_id UUID REFERENCES cash_sessions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS pos_terminal_id UUID REFERENCES pos_terminals(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS sales_cash_session_idx ON sales(cash_session_id) WHERE cash_session_id IS NOT NULL;

ALTER TABLE sale_payments
  ADD COLUMN IF NOT EXISTS tendered_amount NUMERIC(12,2) CHECK (tendered_amount IS NULL OR tendered_amount >= amount);
COMMENT ON COLUMN sale_payments.tendered_amount IS
  'Efectivo entregado por el cliente; el vuelto es tendered_amount - amount. NULL si no aplica.';

-- 5. Una sesión cerrada es inmutable (regla 3 del diseño), también para SQL directo.
CREATE OR REPLACE FUNCTION pos_guard_closed_session() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_session UUID;
BEGIN
  IF TG_TABLE_NAME = 'cash_sessions' THEN
    IF OLD.status = 'closed' THEN
      RAISE EXCEPTION 'La sesión de caja % está cerrada y no se puede modificar.', OLD.id USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'cash_movements' THEN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'Los movimientos de caja no se modifican ni se eliminan; registra un movimiento contrario.' USING ERRCODE = 'P0001';
    END IF;
    v_session := NEW.session_id;
    IF EXISTS (SELECT 1 FROM cash_sessions WHERE id = v_session AND status = 'closed') THEN
      RAISE EXCEPTION 'La sesión de caja % está cerrada y no admite movimientos.', v_session USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  -- sales: no se asigna una venta a una sesión cerrada ni se mueve de sesión.
  IF NEW.cash_session_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.cash_session_id IS DISTINCT FROM OLD.cash_session_id)
     AND EXISTS (SELECT 1 FROM cash_sessions WHERE id = NEW.cash_session_id AND status = 'closed') THEN
    RAISE EXCEPTION 'La sesión de caja % está cerrada y no admite ventas.', NEW.cash_session_id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cash_sessions_guard_closed ON cash_sessions;
CREATE TRIGGER cash_sessions_guard_closed BEFORE UPDATE ON cash_sessions
  FOR EACH ROW EXECUTE FUNCTION pos_guard_closed_session();
DROP TRIGGER IF EXISTS cash_movements_guard_closed ON cash_movements;
CREATE TRIGGER cash_movements_guard_closed BEFORE INSERT OR UPDATE OR DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION pos_guard_closed_session();
DROP TRIGGER IF EXISTS sales_guard_closed_session ON sales;
CREATE TRIGGER sales_guard_closed_session BEFORE INSERT OR UPDATE OF cash_session_id ON sales
  FOR EACH ROW EXECUTE FUNCTION pos_guard_closed_session();

-- 6. Permisos (docs/pos/DISENO_POS.md §4).
INSERT INTO permission_catalog(permission_key, module, description) VALUES
  ('pos.access', 'pos', 'Entrar al punto de venta y vender'),
  ('pos.session', 'pos', 'Abrir y cerrar la propia sesión de caja'),
  ('pos.cash_movement', 'pos', 'Registrar ingresos y egresos de efectivo en la propia sesión'),
  ('pos.void', 'pos', 'Anular una venta de una sesión abierta'),
  ('pos.reports', 'pos', 'Ver todas las sesiones de caja y sus reportes X/Z'),
  ('pos.supervise', 'pos', 'Forzar el cierre de una sesión abandonada'),
  ('pos.terminals', 'pos', 'Crear y editar cajas')
ON CONFLICT (permission_key) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description;

-- Rol cajero (decisión B): solo vender, abrir/cerrar su caja y mover efectivo.
INSERT INTO company_roles(company_id, role_key, display_name, description, is_system)
SELECT id, 'cajero', 'Cajero', 'Vende en el punto de venta, abre y cierra su caja y registra ingresos y egresos de efectivo', true
FROM companies
ON CONFLICT (company_id, role_key) DO NOTHING;

INSERT INTO role_permissions(company_id, role, permission_key, allowed)
SELECT c.id, g.role, g.permission_key, true
FROM companies c
CROSS JOIN (VALUES
  ('cajero', 'pos.access'), ('cajero', 'pos.session'), ('cajero', 'pos.cash_movement'),
  ('sales', 'pos.access'), ('sales', 'pos.session'), ('sales', 'pos.cash_movement'),
  ('jefe_ventas', 'pos.access'), ('jefe_ventas', 'pos.session'), ('jefe_ventas', 'pos.cash_movement'),
  ('jefe_ventas', 'pos.void'), ('jefe_ventas', 'pos.reports'), ('jefe_ventas', 'pos.supervise'),
  ('admin', 'pos.access'), ('admin', 'pos.session'), ('admin', 'pos.cash_movement'), ('admin', 'pos.void'),
  ('admin', 'pos.reports'), ('admin', 'pos.supervise'), ('admin', 'pos.terminals'),
  ('erp_admin', 'pos.access'), ('erp_admin', 'pos.session'), ('erp_admin', 'pos.cash_movement'), ('erp_admin', 'pos.void'),
  ('erp_admin', 'pos.reports'), ('erp_admin', 'pos.supervise'), ('erp_admin', 'pos.terminals'),
  ('gerente_general', 'pos.reports'), ('gerente_general', 'pos.supervise'),
  ('contador', 'pos.reports'), ('auditor', 'pos.reports')
) AS g(role, permission_key)
WHERE EXISTS (SELECT 1 FROM company_roles r WHERE r.company_id = c.id AND r.role_key = g.role)
ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = true;

-- 7. Una caja inicial por sucursal activa para empezar a operar.
INSERT INTO pos_terminals(company_id, branch_id, code, name, emission_point)
SELECT b.company_id, b.id,
       CASE WHEN COUNT(*) OVER (PARTITION BY b.company_id) = 1 THEN 'CAJA-01'
            ELSE left(regexp_replace(upper(b.code), '[^A-Z0-9]', '', 'g'), 12) || '-01' END,
       'Caja 1 · ' || b.name, '001'
FROM branches b
WHERE b.is_active
ON CONFLICT DO NOTHING;
