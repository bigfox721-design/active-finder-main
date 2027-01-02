import type { Product } from "@/lib/types";

export const INCOMING_PO_BUCKET = "incoming-production-orders";
export const INCOMING_PO_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Loose JSON payload as stored by the extraction pipeline. The exact shape is
 * produced by an external service, so it stays intentionally untyped.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JsonRecord = Record<string, any>;

export type IncomingPoStatus = "draft" | "sent" | "rejected" | "confirmed";
export type IncomingPoExtractionStatus =
  | "pending"
  | "extracted"
  | "needs_review"
  | "failed"
  | "manual";
export type IncomingPoExtractionSource = "text" | "ocr" | "manual";
export type IncomingPoMatchStatus = "matched" | "ambiguous" | "unknown" | "manual";

export type IncomingCustomer = {
  id: string;
  branch_id: string;
  name: string;
  status?: string | null;
  gst_number?: string | null;
};

export type IncomingSubProduct = {
  id: string;
  product_id: string;
  name: string;
  code: string | null;
};

export type IncomingOrder = {
  id: string;
  branch_id: string;
  customer_id: string | null;
  customer_name_raw: string | null;
  po_number: string | null;
  po_date: string | null;
  required_delivery_date: string | null;
  status: IncomingPoStatus;
  extraction_status: IncomingPoExtractionStatus;
  extraction_source: IncomingPoExtractionSource;
  extraction_payload: JsonRecord | null;
  currency: string;
  subtotal: number;
  tax_total: number;
  grand_total: number;
  notes: string | null;
  uploaded_by: string | null;
  uploaded_at: string;
  last_edited_by: string | null;
  last_edited_at: string | null;
  edit_count: number;
  confirmed_by: string | null;
  confirmed_at: string | null;
  confirmed_customer_name: string | null;
  rejected_by: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  revision_of: string | null;
  revision_no: number;
  /** Phase M1 (approved contract): immediately previous confirmed revision this row sources from. */
  revision_source_id?: string | null;
  /** Phase M1 (approved contract): immutable baseline snapshot columns. Never fabricated. */
  baseline_revision_no?: number | null;
  baseline_document_id?: string | null;
  baseline_storage_path?: string | null;
  baseline_file_name?: string | null;
  baseline_size_bytes?: number | null;
  baseline_sha256?: string | null;
  baseline_verified_sha256?: string | null;
  baseline_captured_at?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  /** Derived lifecycle: set automatically from the linked sales order. */
  sent_at: string | null;
  sent_by: string | null;
  /** Denormalized pointer to the one sales order raised from this PO. */
  sales_order_id: string | null;
  sales_order_number: string | null;
};

export type IncomingOrderItem = {
  id: string;
  order_id: string;
  branch_id: string;
  line_no: number;
  raw_code: string | null;
  raw_description: string | null;
  raw_quantity: number | null;
  raw_unit: string | null;
  raw_rate: number | null;
  raw_payload: JsonRecord | null;
  product_id: string | null;
  sub_product_id: string | null;
  match_status: IncomingPoMatchStatus;
  match_confidence: number | null;
  quantity: number | null;
  unit: string | null;
  unit_price: number;
  notes: string | null;
  confirmed_product_code: string | null;
  confirmed_product_name: string | null;
  confirmed_sub_product_code: string | null;
  confirmed_sub_product_name: string | null;
  created_at: string;
  updated_at: string;
};

export type IncomingOrderDocument = {
  id: string;
  order_id: string;
  branch_id: string;
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  is_primary: boolean;
  /** Phase M1 (approved contract): document lifecycle state. */
  status?: "active" | "superseded" | null;
  /** Phase M1 (approved contract): timestamp at which this document was superseded. */
  superseded_at?: string | null;
  /** Phase M1 (approved contract): document that superseded this document. */
  superseded_by_document_id?: string | null;
  uploaded_by: string | null;
  uploaded_at: string;
  created_at: string;
  /** Server-side verification outcome (written only by the trusted server path). */
  verification_status?: string | null;
  verified_at?: string | null;
  verified_by?: string | null;
  verified_sha256?: string | null;
};

export type IncomingOrderAudit = {
  id: string;
  branch_id: string;
  /** M1: nullable after order deletion (ON DELETE SET NULL tombstone retention). */
  order_id: string | null;
  entity_type: string;
  entity_id: string | null;
  action: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  before: JsonRecord | null;
  after: JsonRecord | null;
  reason: string | null;
  metadata: JsonRecord | null;
  created_at: string;
};

export type ProductMatch = {
  productId: string | null;
  subProductId: string | null;
  status: IncomingPoMatchStatus;
  confidence: number | null;
  reason?: string;
};

export type EditableIncomingItem = {
  key: string;
  id?: string;
  line_no: number;
  raw_code: string;
  raw_description: string;
  raw_quantity: number | null;
  raw_unit: string | null;
  raw_rate: number | null;
  raw_payload: JsonRecord | null;
  product_id: string;
  sub_product_id: string;
  match_status: IncomingPoMatchStatus;
  match_confidence: number | null;
  quantity: string;
  unit: string;
  unit_price: string;
  notes: string;
  confirmed_product_code?: string | null;
  confirmed_product_name?: string | null;
  confirmed_sub_product_code?: string | null;
  confirmed_sub_product_name?: string | null;
};

const normalise = (value: string | null | undefined) =>
  (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const sameText = (a: string | null | undefined, b: string | null | undefined) => {
  const left = normalise(a);
  const right = normalise(b);
  return !!left && !!right && (left === right || left.includes(right) || right.includes(left));
};

/**
 * Match an extracted product token against the authorised catalogue.
 *
 * Product codes are NOT assumed to be unique. When more than one row matches
 * the same code the result is `ambiguous`, and the reviewer must pick a row
 * manually before confirmation.
 */
export function matchProductLine(
  rawCode: string | null | undefined,
  rawDescription: string | null | undefined,
  products: Product[],
  subProducts: IncomingSubProduct[],
): ProductMatch {
  const code = normalise(rawCode);
  const description = normalise(rawDescription);

  if (!code && !description) {
    return { productId: null, subProductId: null, status: "unknown", confidence: null };
  }

  if (code) {
    const subCodeMatches = subProducts.filter((s) => normalise(s.code) === code);
    if (subCodeMatches.length === 1) {
      return {
        productId: subCodeMatches[0].product_id,
        subProductId: subCodeMatches[0].id,
        status: "matched",
        confidence: 0.98,
      };
    }
    if (subCodeMatches.length > 1) {
      return {
        productId: null,
        subProductId: null,
        status: "ambiguous",
        confidence: 0.4,
        reason: "More than one sub-product uses this code",
      };
    }

    const codeMatches = products.filter((p) => normalise(p.code) === code);
    if (codeMatches.length === 1) {
      return {
        productId: codeMatches[0].id,
        subProductId: null,
        status: "matched",
        confidence: 1,
      };
    }
    if (codeMatches.length > 1) {
      return {
        productId: null,
        subProductId: null,
        status: "ambiguous",
        confidence: 0.4,
        reason: "More than one product uses this code",
      };
    }
  }

  const subNameMatches = subProducts.filter((s) => description && sameText(s.name, description));
  if (subNameMatches.length === 1) {
    return {
      productId: subNameMatches[0].product_id,
      subProductId: subNameMatches[0].id,
      status: "matched",
      confidence: 0.85,
    };
  }
  if (subNameMatches.length > 1) {
    return {
      productId: null,
      subProductId: null,
      status: "ambiguous",
      confidence: 0.35,
      reason: "More than one sub-product matches this description",
    };
  }

  const nameMatches = products.filter((p) => description && sameText(p.name, description));
  if (nameMatches.length === 1) {
    return {
      productId: nameMatches[0].id,
      subProductId: null,
      status: "matched",
      confidence: 0.8,
    };
  }
  if (nameMatches.length > 1) {
    return {
      productId: null,
      subProductId: null,
      status: "ambiguous",
      confidence: 0.35,
      reason: "More than one product matches this description",
    };
  }

  return { productId: null, subProductId: null, status: "unknown", confidence: null };
}

export function parseQuantityInput(raw: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: null };
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { value: null, error: "Quantity must be a plain number" };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { value: null, error: "Quantity must be finite" };
  }
  if (value <= 0) {
    return { value: null, error: "Quantity must be greater than zero" };
  }
  if (value > 999999999) {
    return { value: null, error: "Quantity is unreasonably large" };
  }
  return { value: Math.round(value * 1000) / 1000, error: null };
}

export function itemTotalQuantity(items: IncomingOrderItem[]): number {
  return items.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
}

export function formatCustomerName(order: IncomingOrder, customers: IncomingCustomer[]): string {
  if (order.confirmed_customer_name) return order.confirmed_customer_name;
  if (order.customer_id) {
    const customer = customers.find((c) => c.id === order.customer_id);
    if (customer) return customer.name;
  }
  return order.customer_name_raw || "Unmatched customer";
}

export function statusClass(status: IncomingPoStatus): string {
  if (status === "sent") return "bg-success/10 text-success border-success/30";
  if (status === "rejected") return "bg-destructive/10 text-destructive border-destructive/30";
  return "bg-warning/10 text-warning border-warning/30";
}

/** Format a File's bytes as a lowercase hex SHA-256. Advisory only. */
export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Human-readable file size for a registered PDF. Returns "—" when unknown. */
export function formatFileSize(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isPdfFile(file: File): boolean {
  if (file.size <= 0 || file.size > INCOMING_PO_MAX_BYTES) return false;
  if (file.type && file.type !== "application/pdf") return false;
  return file.name.toLowerCase().endsWith(".pdf");
}
