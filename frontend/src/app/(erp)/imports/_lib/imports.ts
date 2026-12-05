/** Tipos y etiquetas de Importaciones (D40). */

export type ImportStatus = 'PENDING' | 'IN_TRANSIT' | 'CUSTOMS' | 'PARTIAL' | 'WAREHOUSE' | 'CANCELED';

export const IMPORT_STATUS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  PENDING: { label: 'Pedido', tone: 'neutral' },
  IN_TRANSIT: { label: 'En tránsito', tone: 'info' },
  CUSTOMS: { label: 'En aduana', tone: 'warning' },
  PARTIAL: { label: 'Recibida en parte', tone: 'warning' },
  WAREHOUSE: { label: 'En bodega', tone: 'success' },
  CANCELED: { label: 'Anulada', tone: 'danger' },
};

/** Orden del flujo para dibujar los pasos. */
export const FLOW: ImportStatus[] = ['PENDING', 'IN_TRANSIT', 'CUSTOMS', 'PARTIAL', 'WAREHOUSE'];

export const MODE: Record<string, string> = { sea: 'Marítimo', air: 'Aéreo', land: 'Terrestre', courier: 'Courier' };
export const TRANSPORT_DOC: Record<string, string> = { bl: 'BL (marítimo)', awb: 'Guía aérea (AWB)', cmr: 'Carta de porte (CMR)', other: 'Otro' };

export interface ImportRow {
  id: string;
  import_date: string;
  bl_number: string | null;
  tracking_number: string | null;
  status: ImportStatus;
  incoterm: string | null;
  country: string | null;
  estimated_arrival: string | null;
  actual_arrival: string | null;
  fob_value: number;
  total_cost: number | null;
  liquidated_at: string | null;
  supplier_id: string;
  supplier: string;
  container_number: string | null;
  mode: string | null;
  units: number;
  received: number;
}

export interface Expedition {
  id: string;
  mode: string | null;
  freight_forwarder: string | null;
  customs_broker: string | null;
  container_number: string | null;
  seal_number: string | null;
  cargo_type: string | null;
  transport_document_type: string | null;
  origin_port: string | null;
  transshipment_ports: string | null;
  destination_port: string | null;
  etd: string | null;
  actual_departure: string | null;
  temporary_depot: string | null;
  temporary_depot_entry: string | null;
  temporary_depot_release: string | null;
  domestic_carrier: string | null;
  notes: string | null;
}

export interface Tracking {
  expedition: Expedition | null;
  events: Array<{ id: string; event_type: string; title: string; description: string | null; occurred_at: string; location: string | null; is_incident: boolean; created_by: string | null }>;
  documents: Array<{ id: string; document_type: string; document_number: string | null; file_name: string; notes: string | null; created_at: string; uploaded_by: string | null }>;
}

export interface ImportAdminDetail {
  import: {
    id: string;
    status: ImportStatus;
    status_label: string;
    supplier_id: string;
    supplier: string;
    import_date: string;
    country: string | null;
    incoterm: string | null;
    courier: string | null;
    bl_number: string | null;
    tracking_number: string | null;
    supplier_invoice_number: string | null;
    customs_declaration_number: string | null;
    estimated_arrival: string | null;
    actual_arrival: string | null;
    status_changed_at: string | null;
    notes: string | null;
    liquidated_at: string | null;
    fob_value: number;
    total_cost: number | null;
    cancelled_at: string | null;
    cancel_reason: string | null;
    cancelled_by: string | null;
    customs_regime: string | null;
    inspection_channel: string | null;
    senae_liquidation_number: string | null;
    taxes_paid_at: string | null;
    post_receipt_costs: number;
    allocation_basis: string | null;
  };
  totals: { units: number; received: number; lines: number };
  receipts: Array<{ id: string; receipt_number: string; status: string; closed_at: string | null; warehouse: string | null; units: number; damaged: number }>;
  tracking: Tracking;
  allowed: ImportStatus[];
  can_receive: boolean;
  can_cancel: boolean;
  statuses: Record<string, string>;
  document_types: Record<string, string>;
  costs: ImportCost[];
  cost_concepts: Record<string, string>;
  customs_regimes: Record<string, string>;
  inspection_channels: Record<string, string>;
}

export interface ImportCost {
  id: string;
  concept: string;
  description: string | null;
  supplier_id: string | null;
  supplier: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  amount: number;
  iva_rate: number;
  iva_amount: number;
  basis: 'fob' | 'weight' | 'volume' | 'units';
  after_receipt: boolean;
  sold_share: number | null;
  created_at: string;
  created_by: string | null;
}

/** Fecha (YYYY-MM-DD) de un valor de la base, sin correrse por la zona horaria. */
export const day = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : '');

export function isLate(r: { status: string; estimated_arrival: string | null }) {
  if (!r.estimated_arrival || !['PENDING', 'IN_TRANSIT', 'CUSTOMS'].includes(r.status)) return false;
  return day(r.estimated_arrival) < new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
}
