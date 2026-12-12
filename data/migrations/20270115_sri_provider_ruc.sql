-- D76: Resolución NAC-DGERCGC26-00000027 (SRI, julio 2026): cada comprobante electrónico lleva en
-- «información adicional» el RUC del proveedor del sistema de facturación. Lo configura el administrador
-- en SRI → Firma .p12 y ambiente (es el RUC de quien vende/licencia este ERP).
ALTER TABLE sri_config ADD COLUMN IF NOT EXISTS system_provider_ruc VARCHAR(13)
  CHECK (system_provider_ruc IS NULL OR system_provider_ruc ~ '^[0-9]{13}$');
