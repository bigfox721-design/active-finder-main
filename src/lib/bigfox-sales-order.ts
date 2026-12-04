export type BigfoxSalesOrderStatus = "draft" | "confirmed" | "cancelled";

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
  extracted_payload: Record<string, any> | null;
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
  before_json: Record<string, any> | null;
  after_json: Record<string, any> | null;
  reason: string | null;
  metadata: Record<string, any> | null;
  created_at: string;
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
  if (status === "confirmed") return "bg-success/10 text-success border-success/30";
  if (status === "cancelled") return "bg-destructive/10 text-destructive border-destructive/30";
  return "bg-warning/10 text-warning border-warning/30";
}