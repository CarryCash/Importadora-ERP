-- POS: modo de pantalla predeterminado de cada caja (Fase A del rediseño, D57, 2026-12-06).
-- 'keyboard': buscador y atajos; 'touch': grilla de productos con botones grandes.
-- El cajero puede cambiarlo en su computadora; esto es solo con qué modo arranca la caja.
ALTER TABLE pos_terminals ADD COLUMN IF NOT EXISTS default_mode VARCHAR(8) NOT NULL DEFAULT 'keyboard';
ALTER TABLE pos_terminals DROP CONSTRAINT IF EXISTS pos_terminals_default_mode_check;
ALTER TABLE pos_terminals ADD CONSTRAINT pos_terminals_default_mode_check CHECK (default_mode IN ('keyboard', 'touch'));
