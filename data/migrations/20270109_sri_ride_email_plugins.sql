-- Almacenamiento de PDFs oficiales del Plugin RIDE e historial/reintentos del Plugin Email.

CREATE TABLE IF NOT EXISTS sri_ride_pdfs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sri_document_id UUID NOT NULL REFERENCES sri_documents(id) ON DELETE CASCADE,
  document_number VARCHAR(20) NOT NULL,
  access_key CHAR(49) NOT NULL,
  pdf_data BYTEA NOT NULL,
  pdf_size INT NOT NULL CHECK (pdf_size > 0),
  pdf_sha256 CHAR(64) NOT NULL,
  template_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (company_id, sri_document_id)
);

CREATE INDEX IF NOT EXISTS sri_ride_pdfs_company_doc_idx
  ON sri_ride_pdfs(company_id, sri_document_id);

CREATE TABLE IF NOT EXISTS sri_email_deliveries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sri_document_id UUID NOT NULL REFERENCES sri_documents(id) ON DELETE CASCADE,
  recipient_email VARCHAR(200) NOT NULL,
  subject VARCHAR(300) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'retrying', 'failed')),
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  provider_message_id VARCHAR(240),
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  sent_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS sri_email_deliveries_company_doc_idx
  ON sri_email_deliveries(company_id, sri_document_id, created_at DESC);

CREATE INDEX IF NOT EXISTS sri_email_deliveries_retry_idx
  ON sri_email_deliveries(status, next_retry_at)
  WHERE status IN ('pending', 'retrying');
