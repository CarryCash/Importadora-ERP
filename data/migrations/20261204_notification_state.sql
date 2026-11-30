-- Notificaciones (2026-11-30): hasta cuándo vio cada usuario la actividad del ERP.
-- Las notificaciones se calculan a partir de los datos (ventas, cajas, importaciones, auditoría…),
-- así no se pierde ninguna aunque un módulo no las "emita".
CREATE TABLE IF NOT EXISTS user_notification_state (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, user_id)
);
