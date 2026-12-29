export type Product = {
  id: string;
  name: string;
  unit: string;
  active: boolean;
  created_at: string;
  code?: string | null;
  parent_id?: string | null;
  is_sub?: boolean;
  sku?: string | null;
  zoho_item_id?: string | null;
  zoho_sync_enabled?: boolean;
  zoho_last_synced_at?: string | null;
  zoho_stock_source?: boolean;
};

export type ProductionEntry = {
  id: string;
  product_id: string;
  entry_date: string;
  target_qty: number;
  completed_qty: number;
  notes: string | null;
  manpower: number | null;
  delay_reason: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type EntryWithProduct = ProductionEntry & { product: Product };

export type UserRole = "manager" | "user" | "purchase" | "quality" | "accounts";

export type AppUser = {
  id: string;
  name: string | null;
  email?: string | null;
  role: UserRole;
};

export const isManager = (user: AppUser | null): boolean => user?.role === "manager";
export const isUser = (user: AppUser | null): boolean => user?.role === "user";
export const isPurchase = (user: AppUser | null): boolean => user?.role === "purchase";
export const isQuality = (user: AppUser | null): boolean => user?.role === "quality";
export const isAccounts = (user: AppUser | null): boolean => user?.role === "accounts";

export type ProductionStatus = "planned" | "in_production" | "completed" | "cancelled";

export type ProductionOrderStatus =
  | "pending"
  | "in_progress"
  | "material_issued"
  | "completed"
  | "cancelled";

export type MaterialIssueStatus = "not_issued" | "partially_issued" | "fully_issued" | "blocked";

export type ProductionOrder = {
  id: string;
  branch_id: string;
  product_id: string;
  sub_product_id: string | null;
  quantity: number;
  actual_qty: number | null;
  status: ProductionOrderStatus;
  material_status: MaterialIssueStatus;
  production_status: ProductionStatus;
  production_started_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  product?: { name: string; unit: string | null } | null;
  sub_product?: { name: string } | null;
};

export type MaterialConsumption = {
  id: string;
  branch_id: string;
  production_order_id: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  consumed_by: string | null;
  consumed_at: string;
  product_id: string | null;
  sub_product_id: string | null;
  previous_stock: number | null;
  new_stock: number | null;
  reference_number: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  raw_material?: { name: string } | null;
};

export type FinishedGood = {
  id: string;
  branch_id: string;
  production_order_id: string;
  product_id: string;
  sub_product_id: string | null;
  quantity: number;
  qa_status: "pending" | "passed" | "rejected" | "pending_reinspection";
  billable: boolean;
  batch_number: string | null;
  notes: string | null;
  produced_by: string | null;
  produced_at: string;
  created_at: string;
  product?: { name: string; unit: string | null } | null;
  sub_product?: { name: string } | null;
  production_order?: { quantity: number } | null;
};

export type BomMaterial = {
  raw_material_id: string;
  quantity: number;
  name: string;
  unit: string;
};

export type ReworkOrderStatus = "pending" | "in_progress" | "completed" | "cancelled";

export type ReworkOrder = {
  id: string;
  branch_id: string;
  finished_goods_id: string;
  production_order_id: string;
  product_id: string;
  sub_product_id: string | null;
  original_qty: number;
  rework_qty: number;
  rework_reason: string | null;
  status: ReworkOrderStatus;
  rework_cycle: number;
  parent_rework_id: string | null;
  completed_finished_goods_id: string | null;
  created_by: string | null;
  completed_by: string | null;
  created_at: string;
  completed_at: string | null;
  product?: { name: string; unit: string | null } | null;
  sub_product?: { name: string } | null;
  production_order?: { quantity: number } | null;
  original_finished_goods?: { qa_status: string | null; batch_number: string | null } | null;
  completed_finished_goods?: {
    qa_status: string | null;
    quantity: number;
    batch_number: string | null;
  } | null;
};

export type Supplier = {
  id: string;
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  gst_number: string | null;
  status: "active" | "inactive";
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type PurchaseOrderStatus =
  | "draft"
  | "ordered"
  | "sent"
  | "proforma_uploaded"
  | "confirmed"
  | "partially_received"
  | "fully_received"
  | "cancelled";

export type PaymentStatus = "pending" | "submitted" | "approved" | "rejected" | "completed";

export type PaymentMethod = "bank_transfer" | "cheque" | "cash" | "upi" | "rtgs" | "neft" | "other";

export type PurchaseOrder = {
  id: string;
  po_number: string;
  branch_id: string;
  supplier_id: string;
  purchase_request_id: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  unit_price: number;
  tax_percent: number;
  total_amount: number;
  expected_delivery_date: string | null;
  notes: string | null;
  status: PurchaseOrderStatus;
  received_qty: number;
  proforma_invoice_number: string | null;
  proforma_invoice_date: string | null;
  proforma_invoice_url: string | null;
  proforma_uploaded_by: string | null;
  proforma_uploaded_at: string | null;
  payment_status: PaymentStatus;
  payment_submitted_by: string | null;
  payment_submitted_at: string | null;
  payment_approved_by: string | null;
  payment_approved_at: string | null;
  payment_rejection_reason: string | null;
  payment_amount: number | null;
  payment_date: string | null;
  payment_method: PaymentMethod | null;
  payment_reference: string | null;
  payment_recorded_by: string | null;
  payment_recorded_at: string | null;
  payment_notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  supplier?: { name: string; contact_person: string | null; phone: string | null } | null;
  raw_material?: { name: string; unit: string | null } | null;
  purchase_request?: {
    quantity: number;
    status: string;
    raw_material_id?: string;
    received_qty?: number;
  } | null;
};

export type PurchaseBillStatus = "draft" | "finalized" | "paid";

export type PurchaseBill = {
  id: string;
  bill_number: string;
  branch_id: string;
  purchase_order_id: string;
  supplier_id: string;
  raw_material_id: string;
  goods_receipt_id: string | null;
  supplier_invoice_number: string;
  supplier_invoice_date: string;
  invoice_amount: number;
  tax_percent: number;
  total_amount: number;
  due_date: string | null;
  payment_reference: string | null;
  payment_notes: string | null;
  invoice_document_url: string | null;
  status: PurchaseBillStatus;
  notes: string | null;
  invoiced_qty: number | null;
  quantity_mismatch: boolean;
  created_by: string | null;
  finalized_by: string | null;
  finalized_at: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields
  po_number?: string;
  po_status?: string;
  po_quantity?: number;
  po_received_qty?: number;
  supplier_name?: string;
  supplier_contact?: string;
  material_name?: string;
  material_unit?: string;
  receipt_number?: string;
  receipt_qty?: number;
  receipt_date?: string;
};

export type ManagerExceptionStatus = "pending" | "approved" | "rejected" | "cancelled";

export type ManagerException = {
  id: string;
  branch_id: string;
  exception_type: string;
  module: string;
  related_record_id: string | null;
  product_id: string | null;
  product_name: string | null;
  quantity: number | null;
  reason: string;
  requested_by: string | null;
  requested_by_name: string | null;
  status: ManagerExceptionStatus;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  review_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  metadata: Record<string, any> | null;
};

export type SaleEntry = {
  id: string;
  branch_id: string;
  product_id: string;
  quantity: number;
  sale_date: string;
  reference_no: string | null;
  created_by: string | null;
  created_at: string;
  reversed_at: string | null;
  reversed_by: string | null;
  status: "draft" | "confirmed" | "cancelled" | null;
  batch_number: string | null;
  finished_goods_id: string | null;
  unit_price: number;
  tax_rate: number;
  subtotal: number;
  total_amount: number;
  customer_name: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  zoho_sync_status?: string;
  products?: { name: string } | null;
};

export type BillingQueueItem = {
  finished_goods_id: string;
  branch_id: string;
  product_id: string;
  product_name: string;
  product_unit: string | null;
  product_code: string | null;
  batch_number: string | null;
  produced_qty: number;
  approved_qty: number;
  billed_qty: number;
  available_qty: number;
  produced_at: string;
  qa_approved_at: string | null;
};

export type BillingBlockedItem = {
  finished_goods_id: string;
  branch_id: string;
  product_id: string;
  product_name: string;
  product_unit: string | null;
  batch_number: string | null;
  quantity: number;
  qa_status: string;
  billable: boolean;
  produced_at: string;
  block_reason: string;
};

export type BillingSummary = {
  branch_id: string;
  draft_count: number;
  draft_qty: number | null;
  confirmed_count: number;
  confirmed_qty: number | null;
  confirmed_revenue: number | null;
  cancelled_count: number;
  cancelled_qty: number | null;
};

export type Customer = {
  id: string;
  branch_id: string;
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  gst_number: string | null;
  status: "active" | "inactive";
  created_at: string;
  updated_at: string;
};

export type CustomerRequirementStatus =
  | "pending"
  | "partially_fulfilled"
  | "fulfilled"
  | "cancelled";

export type CustomerRequirement = {
  id: string;
  branch_id: string;
  customer_id: string;
  product_id: string;
  sub_product_id: string | null;
  required_qty: number;
  requirement_month: number;
  requirement_year: number;
  status: CustomerRequirementStatus;
  fulfilled_qty: number;
  remaining_qty: number;
  production_required: number;
  approved_stock_snapshot: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  customer_name?: string;
  product_name?: string;
  product_unit?: string;
  product_code?: string;
  sub_product_name?: string;
  created_by_name?: string;
  current_approved_stock?: number;
  produced_approved_qty?: number;
  is_overdue?: boolean;
};

export type CustomerFulfillmentStatus = "pending" | "confirmed" | "cancelled";

export type CustomerFulfillment = {
  id: string;
  branch_id: string;
  requirement_id: string;
  customer_id: string;
  product_id: string;
  fulfilled_qty: number;
  batch_number: string | null;
  finished_goods_id: string | null;
  sale_id: string | null;
  invoice_number: string | null;
  status: CustomerFulfillmentStatus;
  fulfilled_by: string | null;
  fulfilled_at: string | null;
  created_at: string;
  updated_at: string;
  customer_name?: string;
  product_name?: string;
  product_unit?: string;
  product_code?: string;
  requirement_qty?: number;
  requirement_month?: number;
  requirement_year?: number;
  requirement_status?: string;
  fulfilled_by_name?: string;
  invoice_created_at?: string;
  invoice_status?: string;
};
