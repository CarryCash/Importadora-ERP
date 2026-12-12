-- POS, Fase G: hardware (D62, 2026-12-06, aprobada por el propietario).
-- Un agente local corre en la PC de cada caja: imprime en la ticketera (ESC/POS), abre el cajón
-- y lee la balanza. Se vincula a una caja con un código de un solo uso que da el ERP; desde ahí
-- se autentica con un secreto propio (cifrado aquí) y el navegador de la caja le habla con un pase
-- firmado que vence. El admin configura todo desde el ERP (Cajas → Dispositivos).

CREATE TABLE IF NOT EXISTS pos_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  terminal_id UUID NOT NULL REFERENCES pos_terminals(id),
  name VARCHAR(80) NOT NULL,
  -- Vinculación: código de un solo uso (se guarda su hash) que vence.
  pairing_code_hash VARCHAR(64),
  pairing_expires_at TIMESTAMPTZ,
  paired_at TIMESTAMPTZ,
  -- Secreto del agente, cifrado (aes-256-gcm): firma sus avisos y los pases del navegador.
  secret_ciphertext TEXT,
  -- Impresora, cajón y balanza (lo edita el admin; el agente lo recibe en cada aviso).
  config JSONB NOT NULL DEFAULT '{}',
  -- Lo que informa el agente: versión, equipo, estado de la impresora y la balanza.
  agent_version VARCHAR(20),
  hostname VARCHAR(120),
  agent_status JSONB NOT NULL DEFAULT '{}',
  last_seen_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Una caja tiene un solo agente activo.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_devices_terminal_active ON pos_devices(terminal_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_pos_devices_company ON pos_devices(company_id);

-- Aperturas del cajón: con venta en efectivo (automática) o manual con motivo. Control contra
-- aperturas sin venta.
CREATE TABLE IF NOT EXISTS pos_drawer_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  cash_session_id UUID REFERENCES cash_sessions(id),
  terminal_id UUID REFERENCES pos_terminals(id),
  user_id UUID REFERENCES users(id),
  kind VARCHAR(8) NOT NULL CHECK (kind IN ('sale', 'manual')),
  sale_id UUID REFERENCES sales(id),
  reason TEXT,
  -- El agente confirmó que abrió (false: se pidió pero falló o no hay agente).
  opened BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind = 'sale' OR length(trim(coalesce(reason, ''))) >= 3)
);
CREATE INDEX IF NOT EXISTS idx_pos_drawer_events_company ON pos_drawer_events(company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_drawer_events_session ON pos_drawer_events(cash_session_id);
