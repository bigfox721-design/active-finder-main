export type BigfoxSalesOrderStatus =
  | "draft"
  | "confirmed"
  | "sent"
  | "partially_dispatched"
  | "dispatched"
  | "triplicate_pending"
  | "triplicate_received"
  | "partially_delivered"
  | "delivered"
  | "cancelled";

export type BigfoxSalesOrder = {
  id: string;
  branch_id: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_gstin: string | null;
  so_number: string;
  order_date: string;
  status: BigfoxSalesOrderStatus;
  subtotal: number;
  tax_total: number;
  grand_total: number;
  notes: string | null;
  original_pdf_bucket: string | null;
  original_pdf_path: string | null;
  extracted_payload: Record<string, unknown> | null;
  created_by: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  cancellation_requested_by: string | null;
  cancellation_requested_at: string | null;
  cancellation_request_reason: string | null;
  revision_of: string | null;
  root_order_id: string | null;
  revision_no: number;
  is_current: boolean;
  superseded_by: string | null;
  created_at: string;
  updated_at: string;
  /** Customer's own PO number — the key that links this order to an incoming PO. */
  customer_po_number: string | null;
  /** Normalized `customer_po_number`, maintained by the database. */
  po_number_key: string | null;
  /** The single incoming production order this sales order was raised from. */
  incoming_order_id: string | null;
  sent_at: string | null;
  sent_by: string | null;
  sent_reopened_at: string | null;
};

export type BigfoxSalesOrderLine = {
  id: string;
  sales_order_id: string;
  branch_id: string;
  line_no: number;
  product_id: string | null;
  sub_product_id: string | null;
  unmatched_code: string | null;
  unmatched_name: string | null;
  original_requested_qty: number;
  ordered_qty: number;
  unit_price: number;
  tax_rate: number;
  line_subtotal: number;
  line_total: number;
  created_at: string;
  updated_at: string;
};

export type BigfoxSalesOrderDocument = {
  id: string;
  sales_order_id: string;
  branch_id: string;
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number | null;
  sha256: string | null;
  is_primary: boolean;
  uploaded_by: string | null;
  uploaded_at: string;
  created_at: string;
};

export type BigfoxSalesOrderInvoiceLink = {
  id: string;
  sales_order_id: string;
  sales_order_line_id: string;
  branch_id: string;
  order_root_id: string;
  line_no: number;
  invoice_number: string | null;
  sales_entry_id: string | null;
  dispatch_id: string | null;
  invoiced_qty: number;
  status: "active" | "cancelled";
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  created_by: string | null;
  created_at: string;
};

export type BigfoxSalesOrderAuditEvent = {
  id: string;
  sales_order_id: string | null;
  branch_id: string;
  entity_type: string;
  entity_id: string | null;
  action: string;
  actor_id: string | null;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
};

export type BigfoxInvoiceStatus = "active" | "cancelled";

export type BigfoxInvoiceDocumentType =
  | "original"
  | "duplicate"
  | "triplicate"
  | "triplicate_sealed"
  | "eway_bill";

export type BigfoxSalesOrderInvoice = {
  id: string;
  sales_order_id: string;
  sales_order_line_id: string;
  branch_id: string;
  invoice_link_id: string;
  invoice_number: string;
  invoice_date: string;
  product_id: string | null;
  sub_product_id: string | null;
  invoiced_qty: number;
  unit_price: number;
  tax_rate: number;
  subtotal: number;
  tax_amount: number;
  total_amount: number;
  notes: string | null;
  status: BigfoxInvoiceStatus;
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type BigfoxInvoiceDocument = {
  id: string;
  invoice_id: string;
  sales_order_id: string;
  branch_id: string;
  document_type: BigfoxInvoiceDocumentType;
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number | null;
  sha256: string | null;
  version: number;
  is_current: boolean;
  uploaded_by: string | null;
  uploaded_at: string;
  created_at: string;
};

export type BigfoxInvoiceReceipt = {
  /** Newest first on an invoice summary. confirmed_qty is the total across these entries. */
  history?: BigfoxInvoiceReceipt[];
  id: string;
  receipt_reference: string;
  invoice_id: string;
  sales_order_id: string;
  branch_id: string;
  document_id: string;
  received_date: string;
  received_by_name: string | null;
  confirmed_qty: number;
  confirmed_by: string | null;
  confirmed_at: string;
  idempotency_key: string;
  notes: string | null;
  created_at: string;
};

export type BigfoxStockMovement = {
  id: string;
  movement_id: string;
  receipt_id: string | null;
  quantity_change?: number;
  movement_kind?: string;
  invoice_id: string;
  sales_order_id: string;
  branch_id: string;
  product_id: string;
  product_name: string | null;
  inventory_id: string | null;
  so_number: string;
  invoice_number: string;
  previous_stock: number;
  deducted_qty: number;
  new_stock: number;
  transaction_date: string;
  confirmed_by: string | null;
  triplicate_receipt_reference: string | null;
  created_at: string;
};

export type BigfoxWorkflowSetting = {
  setting_key: string;
  setting_value: number;
  description: string | null;
  updated_by: string | null;
  updated_at: string;
};

export const BIGFOX_SO_BUCKET = "bigfox-sales-orders";

export function remainingRequirement(orderedQty: number, invoicedQty: number): number {
  return Math.max(orderedQty - invoicedQty, 0);
}

export function lineTotals(orderedQty: number, unitPrice: number, taxRate: number) {
  const subtotal = orderedQty * unitPrice;
  const tax = subtotal * (taxRate / 100);
  return { subtotal, tax, total: subtotal + tax };
}

export function statusClass(status: BigfoxSalesOrderStatus): string {
  switch (status) {
    case "confirmed":
      return "bg-success/10 text-success border-success/30";
    case "sent":
      return "bg-primary/10 text-primary border-primary/30";
    case "partially_dispatched":
      return "bg-primary/10 text-primary border-primary/30";
    case "dispatched":
      return "bg-info/10 text-info border-info/30";
    case "triplicate_pending":
      return "bg-warning/10 text-warning border-warning/30";
    case "triplicate_received":
      return "bg-success/10 text-success border-success/30";
    case "partially_delivered":
      return "bg-primary/10 text-primary border-primary/30";
    case "delivered":
      return "bg-success/10 text-success border-success/30";
    case "cancelled":
      return "bg-destructive/10 text-destructive border-destructive/30";
    default:
      return "bg-warning/10 text-warning border-warning/30";
  }
}
