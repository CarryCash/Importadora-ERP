import { api, toQuery } from '@/lib/api/client';

/*
 * Contratos del backend del POS (backend/src/pos, docs/pos/DISENO_POS.md).
 * Todas las cantidades de dinero llegan como number en USD.
 */

/** Tipo de pago (decide la lógica: el efectivo entra al arqueo). Los nombres los configura el admin. */
export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'mobile_payment' | 'cheque' | 'other' | 'credit_note';

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  mobile_payment: 'Pago móvil',
  cheque: 'Cheque',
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
}

export interface SessionReport {
  report_type: 'X' | 'Z';
  session: {
    id: string;
    status: 'open' | 'closed';
    terminal_id: string;
    terminal_code: string;
    terminal_name: string;
    branch_name: string;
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
  };
  sales: { count: number; total: number; voided_count: number; voided_total: number };
  payments_by_method: Array<{ method: PaymentMethod; count: number; amount: number }>;
  cash: {
    opening_float: number;
    cash_sales: number;
    cash_in: number;
    cash_out: number;
    expected: number;
    counted: number | null;
    difference: number | null;
  };
  movements: Array<{
    id: string;
    movement_type: 'cash_in' | 'cash_out';
    amount: number;
    reason: string;
    created_at: string;
    created_by_name: string | null;
  }>;
}

export interface CatalogProduct {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  sale_price: number;
  iva_rate: number;
  available: number;
  exact_match: boolean;
  photo_id?: string | null;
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
}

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
}

/** Lo que se envía al backend para la vista previa y la venta. */
export interface SaleDraft {
  items: Array<{ product_id: string; quantity: number; discount: number }>;
  customer_id: string | null;
  discount: number;
  price_list_id: string | null;
  authorization_id?: string;
  delivery?: DeliveryInput;
}

export interface PaymentInput {
  method: PaymentMethod;
  payment_method_id?: string;
  amount: number;
  tendered_amount?: number;
  reference?: string;
  credit_note_id?: string;
}

export interface SaleResult {
  sale_id: string;
  sale_number: string;
  total_amount: number;
  change_given: number;
  replayed?: boolean;
  delivery_required?: boolean;
}

export interface Ticket {
  id: string;
  sale_number: string;
  created_at: string;
  status: 'completed' | 'cancelled';
  subtotal: number;
  discount: number;
  tax: number;
  total_amount: number;
  void_reason: string | null;
  terminal_code: string;
  emission_point: string;
  cashier_name: string | null;
  customer_name: string;
  customer_identification: string | null;
  company_trade_name: string | null;
  company_legal_name: string | null;
  company_tax_id: string | null;
  branch_name: string;
  branch_address: string | null;
  branch_city: string | null;
  invoice_internal_number: string | null;
  delivery_required?: boolean;
  delivery_address?: string | null;
  delivery_city?: string | null;
  delivery_phone?: string | null;
  delivery_notes?: string | null;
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
  }>;
  payments: Array<{ method: PaymentMethod; method_name?: string | null; amount: number; tendered_amount: number | null; change: number; reference: string | null }>;
  change_given: number;
}

export interface CartLine {
  product: CatalogProduct;
  quantity: number;
  /** Descuento de la línea, en %. */
  discount: number;
}

export const posApi = {
  terminals: () => api.get<Terminal[]>('/api/pos/terminals'),
  currentSession: () => api.get<SessionReport | null>('/api/pos/sessions/current'),
  openSession: (body: { terminal_id: string; opening_float: number; notes?: string }) =>
    api.post<SessionReport>('/api/pos/sessions', body),
  report: (sessionId: string) => api.get<SessionReport>(`/api/pos/sessions/${sessionId}/report`),
  addMovement: (sessionId: string, body: { movement_type: 'cash_in' | 'cash_out'; amount: number; reason: string }) =>
    api.post(`/api/pos/sessions/${sessionId}/movements`, body),
  close: (sessionId: string, body: { count_detail: Record<string, number>; notes?: string }) =>
    api.post<SessionReport>(`/api/pos/sessions/${sessionId}/close`, body),
  catalog: (q: string, signal?: AbortSignal) => api.get<CatalogProduct[]>(`/api/pos/catalog${toQuery({ q })}`, { signal }),
  customers: (q: string, signal?: AbortSignal) => api.get<PosCustomer[]>(`/api/pos/customers${toQuery({ q })}`, { signal }),
  createCustomer: (body: NewCustomer) => api.post<PosCustomer>('/api/pos/customers', body),
  priceLists: (customerId: string | null) => api.get<PriceList[]>(`/api/pos/price-lists${toQuery({ customer_id: customerId ?? undefined })}`),
  preview: (body: SaleDraft) => api.post<SalePreview>('/api/pos/sales/preview', body),
  authorize: (body: { username: string; password: string; max_percent?: number; action?: 'discount' | 'return' }) => api.post<Authorization>('/api/pos/authorizations', body),
  // Devoluciones de clientes y notas de crédito (D38).
  returnLookup: (number: string) => api.get<ReturnLookup>(`/api/pos/returns/lookup${toQuery({ number })}`),
  createReturn: (body: ReturnInput) => api.post<ReturnResult>('/api/pos/returns', body),
  creditNotes: (customerId: string) => api.get<CreditNote[]>(`/api/pos/customers/${customerId}/credit-notes`),
  /** La clave se genera al abrir el cobro y se reutiliza en cada reintento: el backend no duplica la venta. */
  sell: (body: SaleDraft & { payments: PaymentInput[] }, idempotencyKey: string) =>
    api.post<SaleResult>('/api/pos/sales', body, { headers: { 'Idempotency-Key': idempotencyKey } }),
  ticket: (saleId: string) => api.get<Ticket>(`/api/pos/sales/${saleId}`),
  sessionSales: (sessionId: string) => api.get<SessionSale[]>(`/api/pos/sessions/${sessionId}/sales`),
  voidSale: (saleId: string, reason: string) => api.post(`/api/pos/sales/${saleId}/void`, { reason }),
};

/** Precio de la línea con su descuento, antes de IVA (estimado; el exacto lo da la vista previa). */
export const lineNet = (line: CartLine) => cents(line.product.sale_price * line.quantity * (1 - line.discount / 100));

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
  blocked: string | null;
  lines: Array<{ sale_item_id: string; product: string; sku: string | null; quantity: number; returned: number; returnable: number; unit_refund: number }>;
}

export interface ReturnInput {
  sale_id: string;
  refund_method: 'cash' | 'credit_note';
  reason: string;
  items: Array<{ sale_item_id: string; quantity: number; condition: 'good' | 'damaged' }>;
  authorization_id?: string;
}

export interface ReturnResult {
  id: string;
  return_number: string;
  refund_amount: number;
  refund_method: 'cash' | 'credit_note';
  credit_note: { id: string; credit_number: string } | null;
}

export interface ReturnReceipt {
  id: string;
  return_number: string;
  reason: string;
  refund_amount: number;
  refund_method: 'cash' | 'credit_note';
  created_at: string;
  sale_number: string;
  customer_name: string | null;
  customer_identification: string | null;
  created_by_name: string | null;
  authorized_by_name: string | null;
  credit_number: string | null;
  credit_balance: number | null;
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
}
