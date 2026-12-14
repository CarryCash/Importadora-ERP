import { api, toQuery } from '@/lib/api/client';

/*
 * Contratos del backend del POS (backend/src/pos, docs/pos/DISENO_POS.md).
 * Todas las cantidades de dinero llegan como number en USD.
 */

/** Tipo de pago (decide la lógica: el efectivo entra al arqueo). Los nombres los configura el admin. */
export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'mobile_payment' | 'cheque' | 'deposit' | 'other' | 'credit_note';

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  mobile_payment: 'Pago móvil',
  cheque: 'Cheque',
  deposit: 'Depósito',
  other: 'Otro',
  credit_note: 'Nota de crédito',
};

/** Forma de pago configurada en Empresa → Formas de pago. */
export interface ConfiguredPaymentMethod {
  id: string;
  name: string;
  kind: PaymentMethod;
  sri_code: string;
  requires_reference: boolean;
}

/** Denominaciones de USD que acepta el arqueo (mismas claves que el backend). */
export const DENOMINATIONS = ['100', '50', '20', '10', '5', '2', '1', '0.50', '0.25', '0.10', '0.05', '0.01'] as const;

export interface Terminal {
  id: string;
  /** Fondo fijo (D64): solo lo ven quienes administran cajas; el cajero solo sabe si existe. */
  opening_fund?: number | null;
  has_opening_fund?: boolean;
  branch_id: string;
  branch_name: string;
  code: string;
  name: string;
  emission_point: string;
  is_active: boolean;
  open_session_id: string | null;
  open_session_cashier_id: string | null;
  open_session_cashier_name: string | null;
  open_session_shift_ends_at?: string | null;
  assigned_cashiers?: Array<{ user_id: string; full_name: string | null; username: string }>;
  /** Modo de pantalla con que arranca la caja (D57). */
  default_mode?: 'keyboard' | 'touch';
  /** Impresora de la caja (D56). */
  paper_width?: 58 | 80;
  print_copies?: number;
  auto_print?: boolean;
}

export interface SessionReport {
  report_type: 'X' | 'Z';
  /** Autorizaciones de supervisor usadas en el turno (D51). */
  authorizations?: Array<{ id: string; action: string; max_percent: number; used_at: string; supervisor_name: string | null; sale_number: string | null }>;
  session: {
    id: string;
    status: 'open' | 'closed';
    terminal_id: string;
    terminal_code: string;
    terminal_name: string;
    /** Modo de pantalla con que arranca la caja (D57). */
    default_mode?: 'keyboard' | 'touch';
    branch_name: string;
    company_name?: string | null;
    cashier_id: string;
    cashier_name: string | null;
    opened_at: string;
    shift_ends_at: string | null;
    shift_expired: boolean;
    opening_float: number;
    closed_at: string | null;
    closed_by_name: string | null;
    forced_close: boolean;
    z_number: number | null;
    closing_notes: string | null;
    count_detail: Record<string, number> | null;
    opening_notes?: string | null;
  };
  sales: { count: number; total: number; voided_count: number; voided_total: number };
  payments_by_method: Array<{ method: PaymentMethod; count: number; amount: number }>;
  cash: {
    opening_float: number;
    cash_sales: number;
    cash_in: number;
    cash_out: number;
    /** Desglose (D52): cash_in y cash_out son los totales; esto dice de dónde vino y a dónde fue. */
    collections?: number;
    advances?: number;
    repairs?: number;
    other_in?: number;
    refunds?: number;
    other_out?: number;
    withdrawals?: number;
    expenses?: number;
    payouts?: number;
    expected: number;
    counted: number | null;
    difference: number | null;
  };
  movements: Array<{
    id: string;
    movement_type: MovementType;
    amount: number;
    reason: string;
    created_at: string;
    created_by_name: string | null;
    /** De dónde salió (D52): manual, cobro de deuda, anticipo, devolución. */
    source?: 'manual' | 'collection' | 'advance' | 'refund';
    reference?: string | null;
    attachment_id?: string | null;
    authorized_by_name?: string | null;
  }>;
  // D52: apertura por denominación, arqueos, incidencias, relevo y detalle del turno.
  opening_detail?: Record<string, number> | null;
  difference_reason?: string | null;
  counts?: Array<{ id: string; expected_cash: number; counted_cash: number; difference: number; notes: string | null; created_at: string; created_by_name: string | null }>;
  incidents?: Array<{ id: string; description: string; created_at: string; created_by_name: string | null }>;
  handover?: { difference_approved_by_name: string | null; handover_to_name: string | null; handover_from_name: string | null; handover_from_amount: number | null } | null;
  collections_by_method?: Array<{ method: PaymentMethod; count: number; amount: number }>;
  advances_by_method?: Array<{ method: PaymentMethod; count: number; amount: number }>;
  repairs_by_method?: Array<{ method: PaymentMethod; count: number; amount: number }>;
  returns?: { count: number; total: number };
  discounts?: { sales: number; total: number };
  voided_sales?: Array<{ sale_number: string; total: number; void_reason: string | null; voided_at: string }>;
  /** Cuadre por forma de pago (D59): en vivo con la caja abierta, la foto del cierre en la Z. */
  methods?: MethodReconciliation[];
}

/** Una forma de pago (que no es efectivo) en el cuadre del turno (D59). */
export interface MethodReconciliation {
  payment_method_id: string;
  name: string;
  kind: string;
  /** Se cuadra al cerrar: el cajero declara el total del datáfono, la app o los comprobantes. */
  reconcile: boolean;
  operations: number;
  expected: number;
  declared: number | null;
  difference: number | null;
  commission: number;
  /** Lo que debe llegar a la cuenta: (declarado o esperado) − comisión. */
  net: number;
  account_name: string | null;
}

/** Movimientos de caja (D52). */
export type MovementType = 'cash_in' | 'cash_out' | 'withdrawal' | 'expense' | 'payout';
export const MOVEMENT_LABELS: Record<MovementType, string> = {
  cash_in: 'Ingreso',
  cash_out: 'Egreso',
  withdrawal: 'Retiro parcial',
  expense: 'Gasto menor',
  payout: 'Pago autorizado',
};

/** Caja que otro cajero entregó a este (relevo, D52). */
export interface PendingHandover {
  session_id: string;
  closed_at: string;
  terminal_id: string;
  terminal_code: string;
  from_cashier: string | null;
}

/** Recibo de un anticipo del cliente (D52): comprobante interno, no tributario. */
export interface AdvanceReceipt {
  id: string;
  advance_number: string;
  amount: number;
  method: PaymentMethod;
  method_name: string | null;
  reference: string | null;
  bank_name: string | null;
  card_brand: string | null;
  card_last4: string | null;
  authorization_code: string | null;
  card_batch: string | null;
  tendered_amount: number | null;
  change: number;
  notes: string | null;
  created_at: string;
  customer_name: string;
  customer_identification: string | null;
  balance: number;
  cashier_name: string | null;
  terminal_code: string | null;
  branch_name: string | null;
  company_name: string | null;
}

export interface CatalogProduct {
  id: string;
  /** D91: servicio (revisión, mano de obra): no tiene stock. */
  is_service?: boolean;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  sale_price: number;
  iva_rate: number;
  available: number;
  /** Unidades apartadas en ventas en espera (D53); ya están descontadas de available. */
  reserved?: number;
  exact_match: boolean;
  photo_id?: string | null;
  brand?: string | null;
  reference?: string | null;
  /** Costo promedio del stock: solo llega a quien tiene el permiso pos.margin (D48). */
  unit_cost?: number;
  // Buscador (D49):
  is_active?: boolean;
  parent_product_id?: string | null;
  /** Producto padre: al elegirlo se escoge la variante. */
  variant_count?: number;
  /** Variante: sus atributos («M / Azul»). */
  variant_label?: string | null;
  /** Tiene series registradas en la sucursal: se vende escaneando la serie o IMEI de cada unidad. */
  needs_serial?: boolean;
  /** La búsqueda fue por una serie o IMEI en stock: es esa unidad. */
  serial?: string | null;
  // Cómo se vende (D54):
  /** Se vende en fracciones (metros, kilos, litros). */
  allows_decimals?: boolean;
  /** Unidad de medida de la unidad base: u, m, kg, l… */
  measure_unit?: string;
  warranty_months?: number;
  /** Presentaciones (paquete, caja…): factor = unidades base que trae. */
  presentations?: Presentation[];
  /** La búsqueda fue por el código de barras de esta presentación. */
  presentation_id?: string | null;
  /** Etiqueta de balanza: cantidad en la unidad base (kilos) que trae la etiqueta. */
  scale_quantity?: number;
  scale_amount?: number | null;
}

/** Presentación de un producto (D54): «Caja x24» con su código y su precio (sin IVA) de la caja completa. */
export interface Presentation {
  id: string;
  name: string;
  factor: number;
  barcode: string | null;
  sale_price: number | null;
}

/** Cotización que se convierte en venta en la caja (D55). */
export interface QuoteForSale {
  id: string;
  quote_number: string;
  valid_until: string | null;
  notes: string | null;
  customer: PosCustomer | null;
  price_list_id: string | null;
  discount_percent: number;
  total_amount: number;
  items: Array<{ product_id: string; quantity: number; unit_price: number; discount: number }>;
  products: CatalogProduct[];
}

export interface Seller {
  user_id: string;
  full_name: string;
  same_branch: boolean;
}

export interface WarrantyRow {
  sale_number: string;
  sold_at: string;
  sale_status: string;
  customer_name: string | null;
  identification_number: string | null;
  product: string;
  sku: string | null;
  warranty_months: number;
  warranty_until: string;
  in_warranty: boolean;
  serials: string | null;
  returned: boolean;
}

export interface WarehouseStock {
  warehouse_id: string;
  warehouse: string;
  branch_id: string;
  branch: string;
  here: boolean;
  quantity: number;
}

export interface AdvancedSearch {
  items: CatalogProduct[];
  page: number;
  has_more: boolean;
}

/** Ficha rápida del producto en la caja (D48). */
export interface ProductCard {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  reference: string | null;
  category: string | null;
  brand: string | null;
  description: string | null;
  has_expiry: boolean;
  tracking_type: string | null;
  sale_price: number;
  iva_rate: number;
  photos: string[];
  codes?: Array<{ type: string; value: string }>;
  is_active?: boolean;
  available: number;
  /** Unidades apartadas en ventas en espera (D53); ya están descontadas de available. */
  reserved?: number;
  locations: Array<{ warehouse: string; location: string; location_name: string | null; quantity: number; next_expiry: string | null }>;
  other_branches: Array<{ branch: string; quantity: number }>;
  unit_cost?: number;
}

export interface PosCustomer {
  id: string;
  name: string;
  identification_number: string | null;
  customer_type: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
}

/** Entrega a domicilio: la venta pasa a Bodega → Despacho (exige cliente registrado). */
export interface DeliveryInput {
  address: string;
  city: string;
  phone?: string;
  notes?: string;
}

export interface SalePreview {
  subtotal: number;
  discount_amount: number;
  tax: number;
  total_amount: number;
  effective_discount: number;
  requires_authorization: boolean;
  cashier_max_discount_percent: number;
  final_consumer_max_amount: number;
  requires_customer: boolean;
  /** Hay productos inactivos y el cajero no tiene pos.inactive: hace falta la clave de un supervisor. */
  requires_inactive_authorization?: boolean;
  /** Productos que quedan bajo su costo por un descuento o precio de la caja (D51); sin costos, solo nombres. */
  below_cost?: Array<{ product_id: string; name: string }>;
  /** Hay productos bajo costo y el cajero no tiene pos.below_cost: hace falta una clave. */
  requires_below_cost_authorization?: boolean;
  /** Cambió un precio y el cajero no tiene pos.price: hace falta la clave de un supervisor. */
  requires_price_authorization?: boolean;
  /** Lo que se vende sin stock (D54): queda pendiente de regularizar en bodega. */
  shortages?: Array<{ name: string; quantity: number }>;
  /** Costo real (lotes FEFO) y margen: solo con el permiso pos.margin. */
  cost?: number;
  margin?: number;
  margin_percent?: number;
  /** Combos y cupón aplicados (D60). */
  promotions?: Promotion[];
}

/** Precio que eligió el motor de precios para una línea (D50). */
export interface PriceQuote {
  base_price: number;
  unit_price: number;
  price_list_id: string | null;
  price_rule_id: string | null;
  /** «Precio público», el nombre de la lista o «Promo Navidad (−10 %)». */
  source: string;
  is_promotion: boolean;
  next_tier: { min_quantity: number; unit_price: number } | null;
}

export interface PriceList {
  id: string;
  name: string;
  max_discount_percent: number;
  for_customer: boolean;
}

export interface SessionSale {
  id: string;
  sale_number: string;
  created_at: string;
  status: 'completed' | 'cancelled';
  total_amount: number;
  discount: number;
  customer_name: string;
  customer_identification: string | null;
  methods: PaymentMethod[];
  units: number;
  /** Última solicitud de anulación de la venta (D53). */
  void_request_status?: 'pending' | 'approved' | 'rejected' | 'cancelled' | null;
  void_request_notes?: string | null;
  has_returns?: boolean;
}

/** Venta en espera guardada en el servidor (D53): la ve cualquier cajero de la sucursal. */
export interface ServerHeldSale {
  id: string;
  hold_number: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_identification: string | null;
  cart: unknown[];
  discount: number;
  price_list_id: string | null;
  notes: string | null;
  units: number;
  estimated_total: number;
  status: 'held' | 'resumed' | 'sold' | 'discarded' | 'expired';
  reserves_stock: boolean;
  held_at: string;
  expires_at: string;
  held_by: string;
  held_by_name: string | null;
  resumed_at: string | null;
  resumed_by: string | null;
  resumed_by_name: string | null;
  closed_at: string | null;
  closed_by_name: string | null;
  close_reason: string | null;
  sale_number: string | null;
  terminal_code: string | null;
}

export interface PosReason {
  id: string;
  kind: 'return' | 'void';
  label: string;
  is_active: boolean;
  sort_order: number;
}

export interface ReturnSearchRow {
  id: string;
  sale_number: string;
  created_at: string;
  total_amount: number;
  customer_name: string | null;
  customer_identification: string | null;
  returned_units: number;
}

export type VoidRequestResult = { status: 'pending'; request_id: string; sale_number: string } | { status?: undefined; request_id: string };

export interface Authorization {
  authorization_id: string;
  supervisor_name: string;
  max_percent: number;
  expires_at: string;
}

export type IdentificationType = 'CEDULA' | 'RUC' | 'PASAPORTE';

export interface NewCustomer {
  identification_type: IdentificationType;
  identification_number: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  /** D80: se le informó el aviso de privacidad y si acepta comunicaciones comerciales. */
  privacy_notice?: boolean;
  marketing_consent?: boolean;
}

/** Lo que se envía al backend para la vista previa y la venta. */
export interface SaleDraft {
  items: Array<{
    product_id: string;
    /** En la presentación elegida (o en la unidad base si no hay). */
    quantity: number;
    discount: number;
    /** Precio de la presentación (o de la unidad base). */
    unit_price?: number;
    note?: string;
    serials?: string[];
    presentation_id?: string;
    /** Bodega de donde sale (D55): otra bodega u otra sucursal. */
    warehouse_id?: string;
    /** D91: orden de servicio técnico que paga esta línea; con repair_amount, es el saldo. */
    repair_order_id?: string;
    repair_amount?: number;
  }>;
  customer_id: string | null;
  /** Dirección del cliente elegida en la caja (D79). */
  customer_address_id?: string;
  /** Quien atendió al cliente, si no es el cajero (D55). */
  seller_id?: string;
  /** Cotización que se está cobrando (D55): queda convertida. */
  quote_id?: string;
  /** Venta en espera que se está cobrando (D53): queda «Cobrada» y libera lo apartado. */
  held_sale_id?: string;
  discount: number;
  price_list_id: string | null;
  authorization_id?: string;
  /** Autorización de supervisor para los precios cambiados (si el cajero no tiene pos.price). */
  price_authorization_id?: string;
  /** Autorización de supervisor para vender productos inactivos (si el cajero no tiene pos.inactive). */
  inactive_authorization_id?: string;
  /** Autorización para vender bajo costo (D51). */
  below_cost_authorization_id?: string;
  delivery?: DeliveryInput;
  /** Cupón que presentó el cliente (D60). */
  coupon_code?: string;
  /** Parte de la venta que queda como deuda del cliente (D47). */
  credit_amount?: number;
  credit_authorization_id?: string;
}

/** Cupo de crédito del cliente en la caja (D47). Si la empresa no vende a crédito: { enabled: false }. */
export interface CustomerCredit {
  enabled: boolean;
  customer_id?: string;
  name?: string;
  credit_limit?: number;
  payment_terms?: number;
  used?: number;
  available?: number;
  overdue?: number;
  open?: Array<{ id: string; document_number: string; document_date: string; due_date: string; total: number; paid_amount: number; balance: number; days_overdue: number }>;
}

export interface CollectResult {
  payment_id: string;
  payment_number: string;
  document_number: string;
  amount: number;
  method: PaymentMethod;
  balance: number;
  status: 'open' | 'partial' | 'paid';
}

export interface PaymentInput {
  method: PaymentMethod;
  payment_method_id?: string;
  amount: number;
  tendered_amount?: number;
  reference?: string;
  credit_note_id?: string;
  // D52: datos de la operación (nunca el número completo de la tarjeta).
  bank_name?: string;
  card_brand?: string;
  card_last4?: string;
  authorization_code?: string;
  card_batch?: string;
  card_terminal?: string;
  attachment_id?: string;
  // D67: cobro aprobado por el datáfono integrado o, si no funciona, registro manual autorizado.
  card_intent_id?: string;
  manual_authorization_id?: string;
  manual_reason?: string;
}

/** Cobro con tarjeta en el datáfono integrado (D67). */
export type CardIntentStatus = 'pending' | 'approved' | 'declined' | 'cancelled' | 'error' | 'unknown' | 'reversed' | 'voided';
export type CardCreditType = 'current' | 'deferred_interest' | 'deferred_no_interest';
export interface CardIntent {
  id: string;
  kind: 'sale' | 'void';
  parent_id: string | null;
  status: CardIntentStatus;
  amount: number;
  card_terminal_key: string;
  card_terminal_label: string;
  provider: 'simulator' | 'datafast' | 'medianet';
  environment: 'test' | 'production';
  credit_type: CardCreditType;
  months: number;
  response_code: string | null;
  response_message: string | null;
  authorization_code: string | null;
  reference: string | null;
  batch: string | null;
  card_brand: string | null;
  card_last4: string | null;
  card_type: 'credit' | 'debit' | null;
  cvm: 'pin' | 'signature' | 'none' | null;
  acquirer: string | null;
  receipt_lines: string[];
  sale_id: string | null;
  void_status?: CardIntentStatus | null;
}

export interface SaleResult {
  sale_id: string;
  sale_number: string;
  total_amount: number;
  change_given: number;
  replayed?: boolean;
  delivery_required?: boolean;
  credit?: { receivable_id: string; amount: number; due_date: string } | null;
  promotions?: Promotion[];
}

/** Combo o cupón aplicado a una venta (D60): lo que el cliente se ahorró. */
export interface Promotion {
  kind: 'coupon' | 'combo';
  name: string;
  times: number;
  amount: number;
}

/** Combo vigente: la caja avisa cuando el carrito lo arma. */
export interface PosCombo {
  id: string;
  name: string;
  price: number;
  starts_on: string | null;
  ends_on: string | null;
  is_active: boolean;
  items: Array<{ product_id: string; name: string; sku: string | null; quantity: number; sale_price: number }>;
  sales?: number;
}

export interface PosCoupon {
  id: string;
  code: string;
  name: string;
  discount_type: 'percent' | 'amount';
  value: number;
  min_purchase: number;
  starts_on: string | null;
  ends_on: string | null;
  max_uses: number | null;
  max_uses_per_customer: number | null;
  is_active: boolean;
  uses: number;
  discounted: number;
}

/** Historial del cliente en la caja (D60). */
export interface CustomerHistory {
  customer: { id: string; name: string; identification_number: string | null; phone: string | null; email: string | null; address: string | null; city: string | null };
  summary: { sales: number; total: number; average: number; last_purchase: string | null; first_purchase: string | null; credit_balance: number };
  sales: Array<{ id: string; sale_number: string; created_at: string; total: number; status: string; branch_name: string; lines: number; has_returns: boolean }>;
  products: Array<{ id: string; name: string; quantity: number; times: number; last_bought: string }>;
}

/** Vale de cambio o nota de crédito buscada por su número (D60). */
export interface Voucher {
  id: string;
  credit_number: string;
  amount: number;
  balance: number;
  created_at: string;
  origin: string;
  expires_at: string | null;
  status: string;
  customer_id: string | null;
  customer_name: string | null;
  bearer: boolean;
}

export interface Ticket {
  id: string;
  /** Dirección del cliente elegida en la caja (D79). */
  customer_address?: string | null;
  /** Combos y cupón de la venta (D60). */
  promotions?: Promotion[];
  /** Número provisional si se vendió sin conexión (D61). */
  offline_number?: string | null;
  sale_number: string;
  created_at: string;
  status: 'completed' | 'cancelled';
  subtotal: number;
  discount: number;
  tax: number;
  total_amount: number;
  void_reason: string | null;
  voided_at?: string | null;
  voided_by_name?: string | null;
  void_requested_by_name?: string | null;
  card_reversal_reference?: string | null;
  terminal_code: string;
  emission_point: string;
  cashier_name: string | null;
  /** Correo del cajero, impreso en el ticket (D64). */
  cashier_email?: string | null;
  customer_name: string;
  customer_identification: string | null;
  company_trade_name: string | null;
  company_legal_name: string | null;
  company_tax_id: string | null;
  branch_name: string;
  branch_address: string | null;
  branch_city: string | null;
  invoice_internal_number: string | null;
  sri_document_number?: string | null;
  sri_authorization_number?: string | null;
  sri_access_key?: string | null;
  sri_authorized_at?: string | null;
  sri_environment?: string | null;
  delivery_required?: boolean;
  delivery_address?: string | null;
  delivery_city?: string | null;
  delivery_phone?: string | null;
  delivery_notes?: string | null;
  // Impresora de la caja y documentos (D54–D56).
  paper_width?: 58 | 80;
  print_copies?: number;
  auto_print?: boolean;
  seller_name?: string | null;
  quote_number?: string | null;
  items: Array<{
    product_name: string;
    sku: string | null;
    input_quantity: number;
    unit_code_snapshot: string | null;
    quantity: number;
    unit_price: number;
    discount: number;
    total_amount: number;
    tax_rate: number;
    tax_amount: number;
    line_note?: string | null;
    serials?: string | null;
    /** De dónde salió el precio (D50) y el precio público de ese momento. */
    price_source?: string | null;
    list_price?: number | null;
    warranty_until?: string | null;
    allows_decimals?: boolean;
    /** «Bodega · Sucursal» si salió de otra sucursal. */
    other_warehouse?: string | null;
    /** Se vendió sin stock: bodega lo regulariza. */
    pending_stock?: boolean;
  }>;
  payments: Array<{ method: PaymentMethod; method_name?: string | null; amount: number; tendered_amount: number | null; change: number; reference: string | null; bank_name?: string | null; card_brand?: string | null; card_last4?: string | null; authorization_code?: string | null; card_batch?: string | null }>;
  change_given: number;
  credit?: { amount: number; due_date: string; balance: number; status: string } | null;
}

export interface CartLine {
  /** Identifica la línea: un mismo producto puede ir en dos líneas (duplicar, precio o nota distintos). */
  key: string;
  product: CatalogProduct;
  quantity: number;
  /** Descuento de la línea, en %. */
  discount: number;
  /** Precio cambiado en la caja (con permiso o clave de supervisor); si no, el de lista. */
  price?: number;
  /** Nota de la línea: se imprime en el ticket. */
  note?: string;
  /** Series o IMEI escaneados (una por unidad) si el producto las lleva. */
  serials?: string[];
  /** Descuento escrito en dólares (D51): se guarda para mostrarlo igual; la venta usa el % equivalente. */
  discountAmount?: number;
  /** Precio del motor (D50): se calcula, no se guarda con la venta en espera. */
  quote?: PriceQuote;
  /** Presentación vendida (D54): la cantidad y el precio de la línea son por presentación. */
  presentation?: Presentation;
  /** Bodega de donde sale (D55); quantity = lo que hay allí. */
  warehouse?: { id: string; label: string; quantity: number };
  /** Línea traída de una cotización (D55). */
  fromQuote?: boolean;
  /** D91: la línea paga un equipo de servicio técnico que ya está en el local; amount = saldo cobrado. */
  repair?: { order_id: string; number: string; amount?: number };
}

/** Unidades base de la línea (cantidad × factor de la presentación). */
export const baseQty = (line: Pick<CartLine, 'quantity' | 'presentation'>) => Math.round(line.quantity * (line.presentation?.factor ?? 1) * 1000) / 1000;
/** Lo que hay disponible para la línea: en su bodega si se eligió otra; si no, en la sucursal. */
export const lineAvailable = (line: CartLine) => line.warehouse?.quantity ?? line.product.available;
/** Unidad que se muestra: la presentación o la unidad de medida (u, m, kg…). */
export const unitLabel = (line: Pick<CartLine, 'product' | 'presentation'>) => line.presentation?.name ?? (line.product.measure_unit && line.product.measure_unit !== 'u' ? line.product.measure_unit : '');

/** Precio automático de la línea: el del motor (lista del cliente o promoción) o, mientras llega, el público. */
export function autoPrice(line: CartLine) {
  const unit = line.quote?.unit_price ?? line.product.sale_price;
  const p = line.presentation;
  if (!p) return unit;
  const byUnits = unit * p.factor;
  // Precio de la presentación (D54): el menor entre su precio propio y el de las unidades sueltas.
  return Math.round((p.sale_price !== null && p.sale_price < byUnits ? p.sale_price : byUnits) * 10000) / 10000;
}
/** Precio unitario que se usa para la línea: el cambiado en caja o el automático. */
export const linePrice = (line: CartLine) => line.price ?? autoPrice(line);

export const posApi = {
  terminals: () => api.get<Terminal[]>('/api/pos/terminals'),
  currentSession: () => api.get<SessionReport | null>('/api/pos/sessions/current'),
  openSession: (body: { terminal_id: string; opening_float: number; opening_detail?: Record<string, number>; notes?: string; supervisor?: { username: string; password: string } }) =>
    api.post<SessionReport>('/api/pos/sessions', body),
  pendingHandover: () => api.get<PendingHandover | null>('/api/pos/sessions/handover'),
  handoverCandidates: () => api.get<Array<{ user_id: string; full_name: string }>>('/api/pos/sessions/handover-candidates'),
  partialCount: (sessionId: string, body: { count_detail: Record<string, number>; notes?: string }) =>
    api.post<{ expected_cash: number; counted_cash: number; difference: number }>(`/api/pos/sessions/${sessionId}/counts`, body),
  incident: (sessionId: string, description: string) => api.post(`/api/pos/sessions/${sessionId}/incidents`, { description }),
  createAdvance: (body: Record<string, unknown>) => api.post<AdvanceReceipt>('/api/pos/advances', body),
  report: (sessionId: string) => api.get<SessionReport>(`/api/pos/sessions/${sessionId}/report`),
  addMovement: (sessionId: string, body: { movement_type: MovementType; amount: number; reason: string; reference?: string; attachment_id?: string; authorization_id?: string }) =>
    api.post(`/api/pos/sessions/${sessionId}/movements`, body),
  close: (sessionId: string, body: { count_detail: Record<string, number>; notes?: string; difference_authorization_id?: string; handover_to?: string; declared?: Record<string, number | null> }) =>
    api.post<SessionReport>(`/api/pos/sessions/${sessionId}/close`, body),
  catalog: (q: string, signal?: AbortSignal) => api.get<CatalogProduct[]>(`/api/pos/catalog${toQuery({ q })}`, { signal }),
  product: (id: string) => api.get<ProductCard>(`/api/pos/products/${id}`),
  variants: (id: string) => api.get<CatalogProduct[]>(`/api/pos/products/${id}/variants`),
  advanced: (params: { q?: string; brand?: string; category?: string; in_stock?: boolean; inactive?: boolean; page?: number }, signal?: AbortSignal) =>
    api.get<AdvancedSearch>(`/api/pos/catalog/advanced${toQuery({ ...params, in_stock: params.in_stock ? 'true' : undefined, inactive: params.inactive ? 'true' : undefined })}`, { signal }),
  customers: (q: string, signal?: AbortSignal) => api.get<PosCustomer[]>(`/api/pos/customers${toQuery({ q })}`, { signal }),
  createCustomer: (body: NewCustomer) => api.post<PosCustomer>('/api/pos/customers', body),
  prices: (body: { customer_id: string | null; price_list_id: string | null; items: Array<{ product_id: string; quantity: number }> }, signal?: AbortSignal) =>
    api.post<PriceQuote[]>('/api/pos/prices', body, { signal }),
  priceLists: (customerId: string | null) => api.get<PriceList[]>(`/api/pos/price-lists${toQuery({ customer_id: customerId ?? undefined })}`),
  preview: (body: SaleDraft) => api.post<SalePreview>('/api/pos/sales/preview', body),
  authorize: (body: { username: string; password: string; max_percent?: number; action?: 'discount' | 'return' | 'credit' | 'price' | 'inactive' | 'below_cost' | 'payout' | 'difference' | 'void' | 'card_manual' }) => api.post<Authorization>('/api/pos/authorizations', body),
  cardIntent: (body: { amount: number; card_terminal_key: string; credit_type: CardCreditType; months: number; card_brand?: string; card_type?: 'credit' | 'debit' }) => api.post<CardIntent>('/api/pos/card/intents', body),
  cardIntentStatus: (id: string) => api.get<CardIntent>(`/api/pos/card/intents/${id}`),
  cardVoid: (id: string, body: { reason?: string; authorization_id?: string } = {}) => api.post<CardIntent>(`/api/pos/card/intents/${id}/void`, body),
  saleCardIntents: (saleId: string) => api.get<CardIntent[]>(`/api/pos/card/sales/${saleId}`),
  // Crédito (D47): cupo del cliente y cobro de sus deudas en la caja.
  customerCredit: (customerId: string) => api.get<CustomerCredit>(`/api/pos/customers/${customerId}/credit`),
  collect: (receivableId: string, body: { amount: number; method: PaymentMethod; payment_method_id?: string; reference?: string } & Record<string, unknown>) =>
    api.post<CollectResult>(`/api/pos/receivables/${receivableId}/collect`, body),
  // Devoluciones de clientes y notas de crédito (D38).
  returnLookup: (number: string) => api.get<ReturnLookup>(`/api/pos/returns/lookup${toQuery({ number })}`),
  createReturn: (body: ReturnInput) => api.post<ReturnResult>('/api/pos/returns', body),
  returnSearch: (params: { q?: string; from?: string; to?: string }) => api.get<ReturnSearchRow[]>(`/api/pos/returns/search${toQuery(params)}`),
  // D54–D56: cotización a venta, vendedores, garantías, botones rápidos y bodegas.
  quoteLookup: (number: string) => api.get<QuoteForSale>(`/api/pos/quotes/lookup${toQuery({ number })}`),
  sellers: () => api.get<Seller[]>('/api/pos/sellers'),
  warranty: (q: string) => api.get<WarrantyRow[]>(`/api/pos/warranty${toQuery({ q })}`),
  quick: () => api.get<CatalogProduct[]>('/api/pos/catalog/quick'),
  frequent: () => api.get<CatalogProduct[]>('/api/pos/catalog/frequent'),
  warehouses: (productId: string) => api.get<WarehouseStock[]>(`/api/pos/products/${productId}/warehouses`),
  // Ventas en espera en el servidor y motivos configurables (D53).
  heldSales: () => api.get<ServerHeldSale[]>('/api/pos/held-sales'),
  hold: (body: { id?: string; cart: unknown[]; items: Array<{ product_id: string; quantity: number }>; customer_id: string | null; discount: number; price_list_id: string | null; notes?: string; estimated_total: number }) =>
    api.post<ServerHeldSale>('/api/pos/held-sales', body),
  resumeHeld: (id: string, force = false) => api.post<ServerHeldSale>(`/api/pos/held-sales/${id}/resume`, { force }),
  discardHeld: (id: string, reason: string) => api.post(`/api/pos/held-sales/${id}/discard`, { reason }),
  reasons: (kind: 'return' | 'void') => api.get<PosReason[]>(`/api/pos/reasons${toQuery({ kind })}`),
  creditNotes: (customerId: string) => api.get<CreditNote[]>(`/api/pos/customers/${customerId}/credit-notes`),
  // Posventa y comercial (D60).
  voucher: (number: string) => api.get<Voucher>(`/api/pos/vouchers/${encodeURIComponent(number.trim().toUpperCase())}`),
  combos: () => api.get<PosCombo[]>('/api/pos/combos'),
  history: (customerId: string) => api.get<CustomerHistory>(`/api/pos/customers/${customerId}/history`),
  /** La clave se genera al abrir el cobro y se reutiliza en cada reintento: el backend no duplica la venta. */
  sell: (body: SaleDraft & { payments: PaymentInput[] }, idempotencyKey: string) =>
    api.post<SaleResult>('/api/pos/sales', body, { headers: { 'Idempotency-Key': idempotencyKey } }),
  ticket: (saleId: string) => api.get<Ticket>(`/api/pos/sales/${saleId}`),
  sessionSales: (sessionId: string) => api.get<SessionSale[]>(`/api/pos/sessions/${sessionId}/sales`),
  voidSale: (saleId: string, body: { reason_id?: string; reason: string; card_reversal_reference?: string }) => api.post(`/api/pos/sales/${saleId}/void`, body),
  /** Sin permiso de anular: con authorization_id (clave del supervisor) se anula; sin ella queda pendiente. */
  requestVoid: (saleId: string, body: { reason_id?: string; reason: string; card_reversal_reference?: string; authorization_id?: string }) =>
    api.post<VoidRequestResult>(`/api/pos/sales/${saleId}/void-request`, body),
};

/** Precio de la línea con su descuento, antes de IVA (estimado; el exacto lo da la vista previa). */
export const lineNet = (line: CartLine) => cents(linePrice(line) * line.quantity * (1 - line.discount / 100));

/** Redondeo a centavos (las cantidades exactas las da siempre el backend). */
export const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** Total estimado del carrito para mostrar mientras se arma; el importe a cobrar sale de la vista previa. */
export function estimateCart(lines: CartLine[], generalDiscount = 0) {
  let subtotal = 0;
  let tax = 0;
  for (const line of lines) {
    const net = lineNet(line);
    subtotal += net;
    tax += cents(net * (1 - generalDiscount / 100) * (line.product.iva_rate / 100));
  }
  const discount = cents(subtotal * (generalDiscount / 100));
  return { subtotal: cents(subtotal), discount, tax: cents(tax), total: cents(subtotal - discount + tax) };
}

/** Venta encontrada para devolver: lo que queda por devolver de cada línea y cuánto se reembolsa por unidad. */
export interface ReturnLookup {
  id: string;
  sale_number: string;
  created_at: string;
  total_amount: number;
  customer_id: string | null;
  customer_name: string | null;
  customer_identification: string | null;
  customer_credit_balance: number;
  /** Lo que aún se debe si la venta fue a crédito (D47). */
  receivable_balance: number;
  blocked: string | null;
  /** Lo que aún se puede devolver por el mismo medio del pago (D53). */
  refundable_by_method?: { card: number; transfer: number };
  lines: Array<{ sale_item_id: string; product: string; sku: string | null; quantity: number; returned: number; returnable: number; unit_refund: number; serials?: string[] }>;
}

export type RefundMethod = 'cash' | 'credit_note' | 'receivable' | 'card' | 'transfer' | 'exchange';
export type ReturnCondition = 'sealed' | 'opened' | 'damaged' | 'defective';
export const CONDITION_LABELS: Record<string, string> = {
  sealed: 'Sellado (vuelve a la venta)',
  opened: 'Abierto, en buen estado (vuelve a la venta)',
  good: 'Buen estado',
  damaged: 'Dañado (a cuarentena)',
  defective: 'Defectuoso (a bodega de dañados, para reparar o reclamar)',
};

export interface ReturnInput {
  sale_id: string;
  refund_method: RefundMethod;
  reason_id?: string;
  reason: string;
  refund_reference?: string;
  refund_bank?: string;
  items: Array<{ sale_item_id: string; quantity: number; condition: ReturnCondition; serials?: string[] }>;
  authorization_id?: string;
}

export interface ReturnResult {
  id: string;
  return_number: string;
  refund_amount: number;
  refund_method: RefundMethod;
  credit_note: { id: string; credit_number: string; expires_at?: string | null; bearer?: boolean } | null;
}

export interface ReturnReceipt {
  id: string;
  return_number: string;
  reason: string;
  refund_amount: number;
  refund_method: RefundMethod;
  refund_reference?: string | null;
  refund_bank?: string | null;
  requires_electronic_credit_note?: boolean;
  created_at: string;
  sale_number: string;
  customer_name: string | null;
  customer_identification: string | null;
  created_by_name: string | null;
  authorized_by_name: string | null;
  credit_number: string | null;
  credit_balance: number | null;
  /** Vale de cambio (D60): vence y, si la venta no tenía cliente, es al portador. */
  credit_expires_at?: string | null;
  credit_bearer?: boolean;
  terminal_code: string | null;
  company_trade_name: string | null;
  company_legal_name: string | null;
  company_tax_id: string | null;
  branch_name: string;
  branch_address: string | null;
  items: Array<{ product: string; sku: string | null; quantity: number; condition: string; refund_amount: number }>;
}

export interface CreditNote {
  id: string;
  credit_number: string;
  amount: number;
  balance: number;
  created_at: string;
  /** 'return' (devolución) o 'advance' (anticipo del cliente, D52). */
  origin?: 'return' | 'advance' | 'exchange';
  expires_at?: string | null;
}
