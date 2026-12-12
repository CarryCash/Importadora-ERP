-- POS: pantalla del cliente (Fase B, D58, 2026-12-06).
-- Mensaje que ve el cliente cuando la caja está libre (bienvenida, promoción del día…).
ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS display_message VARCHAR(160) NOT NULL DEFAULT '';
