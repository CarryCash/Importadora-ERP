-- D65: consultas al catastro público del SRI (RUC). Datos públicos del contribuyente, compartidos
-- entre empresas para no repetir la consulta; se guarda solo lo que el ERP usa.
CREATE TABLE IF NOT EXISTS sri_taxpayer_lookups (
  ruc VARCHAR(13) PRIMARY KEY,
  found BOOLEAN NOT NULL,
  data JSONB,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Registro de quién consultó (empresa y usuario), sin repetir los datos.
CREATE TABLE IF NOT EXISTS sri_taxpayer_lookup_log (
  id BIGSERIAL PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id),
  user_id UUID REFERENCES users(id),
  ruc VARCHAR(13) NOT NULL,
  source VARCHAR(10) NOT NULL CHECK (source IN ('sri', 'cache', 'stale', 'error')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sri_taxpayer_lookup_log_user_idx ON sri_taxpayer_lookup_log (user_id, created_at DESC);
