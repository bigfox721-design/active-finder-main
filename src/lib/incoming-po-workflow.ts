import { INCOMING_PO_MAX_BYTES } from "@/lib/incoming-po";

/**
 * Safe, client-readable column lists.
 *
 * The Incoming PO workflow deliberately never sends storage paths, bucket
 * names, uploader ids, verification actors or extraction payloads to the
 * browser. All privileged reads/writes go through server functions using the
 * service-role client after explicit role + branch checks.
 */
/**
 * Columns that existed before the sent-lifecycle feature. These are always
 * present, so this list is the safe fallback when a lifecycle migration has
 * not run against the connected database yet.
 */
export const INCOMING_PO_ORDER_BASE_COLUMNS =
  "id, branch_id, customer_id, customer_name_raw, po_number, po_date, " +
  "required_delivery_date, status, currency, subtotal, tax_total, grand_total, " +
  "notes, uploaded_at, created_at, updated_at, confirmed_at, confirmed_customer_name";

/**
 * Lifecycle columns added by 20261215000001_incoming_po_sent_lifecycle.sql:
 * `sent_at`, `sent_by`, `sales_order_id`, `sales_order_number`.
 *
 * The full list is queried first. If the database has not run that migration,
 * PostgREST returns `42703` and readers retry with
 * `INCOMING_PO_ORDER_BASE_COLUMNS` so existing orders stay visible while the
 * additive DDL is pending.
 */
export const INCOMING_PO_ORDER_LIFECYCLE_COLUMNS =
  "sent_at, sent_by, sales_order_id, sales_order_number, edit_count, revision_no, revision_of, " +
  "revision_source_id, baseline_document_id, baseline_file_name, rejection_reason";

export const INCOMING_PO_ORDER_COLUMNS =
  `${INCOMING_PO_ORDER_BASE_COLUMNS}, ${INCOMING_PO_ORDER_LIFECYCLE_COLUMNS}`;

/**
 * Detect the PostgREST "column ... does not exist" error (SQLSTATE 42703).
 * Older/proxied responses may omit the code, so the message is also inspected.
 */
export function isMissingColumnError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42703") return true;
  return /column\b.*\bdoes not exist/i.test(String(error.message ?? ""));
}

/**
 * Precise, non-leaking explanation for a branch-wide PDF content conflict. The
 * conflicting order is named by its PO number so the user knows exactly which
 * order already owns the file. The branch-level protection itself is kept.
 */
export function formatIncomingPoDuplicateContentMessage(
  poNumber: string | null | undefined,
): string {
  const label = String(poNumber ?? "").trim();
  if (!label) {
    return (
      "This PDF is already attached to another production order in this branch. " +
      "The same PDF cannot be attached to two different orders."
    );
  }
  return (
    `This PDF is already attached to production order ${label}. ` +
    "The same PDF cannot be attached to two different orders in this branch."
  );
}

export const INCOMING_PO_DOCUMENT_COLUMNS =
  "id, order_id, branch_id, file_name, mime_type, size_bytes, is_primary, " +
  "verification_status, uploaded_at, created_at";

export type IncomingPoSafeDocument = {
  id: string;
  order_id: string;
  branch_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  is_primary: boolean;
  verification_status: string | null;
  uploaded_at: string | null;
  created_at: string | null;
};

export type IncomingPoPdfView = {
  documentId: string;
  orderId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string | null;
  expiresInSeconds: number;
  signedUrl: string;
};

export type IncomingPoOrderRef = {
  id: string;
  branch_id: string;
  status: string;
};

export type IncomingPoDocumentRef = {
  id: string;
  order_id: string;
  branch_id: string;
};

export type IncomingPoDocumentAction = "view" | "upload" | "delete";

export type IncomingPoActionDecision =
  | { allowed: true }
  | {
      allowed: false;
      code:
        | "FORBIDDEN"
        | "ORDER_NOT_FOUND"
        | "BRANCH_FORBIDDEN"
        | "INVALID_STATUS"
        | "DOCUMENT_NOT_FOUND"
        | "DOCUMENT_MISMATCH";
      message: string;
    };

const UUID_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_FILE_RE = new RegExp(`^${UUID_SOURCE}\\.pdf$`, "i");
const UUID_RE = new RegExp(`^${UUID_SOURCE}$`, "i");

export function isManagerOrUserRole(role: string | null | undefined): boolean {
  return role === "manager" || role === "user";
}

export function isAccountsRole(role: string | null | undefined): boolean {
  return role === "accounts";
}

/**
 * The PO document is editable only while the order is a draft. Once every
 * triplicate is received the order becomes `sent` and its evidence is locked.
 */
export function canUploadPdfForStatus(status: string | null | undefined): boolean {
  return status === "draft";
}

/**
 * Central authorization decision for every PDF action. The server functions
 * call this after resolving the database-authoritative role, order and branch
 * access result. Keeping it pure makes the permission matrix testable.
 */
export function authorizeIncomingPoDocumentAction(input: {
  action: IncomingPoDocumentAction;
  role: string | null | undefined;
  order: IncomingPoOrderRef | null;
  document?: IncomingPoDocumentRef | null;
  hasBranchAccess: boolean;
}): IncomingPoActionDecision {
  const { action, role, order, document, hasBranchAccess } = input;

  if (!order) {
    return {
      allowed: false,
      code: "ORDER_NOT_FOUND",
      message: "Incoming production order not found.",
    };
  }

  if (!hasBranchAccess) {
    return {
      allowed: false,
      code: "BRANCH_FORBIDDEN",
      message: "You do not have access to this branch.",
    };
  }

  if (action === "view") {
    if (!isManagerOrUserRole(role) && !isAccountsRole(role)) {
      return { allowed: false, code: "FORBIDDEN", message: "Forbidden: unsupported role." };
    }
    if (document && (document.order_id !== order.id || document.branch_id !== order.branch_id)) {
      return {
        allowed: false,
        code: "DOCUMENT_MISMATCH",
        message: "The PDF does not belong to this order.",
      };
    }
    return { allowed: true };
  }

  if (!isManagerOrUserRole(role)) {
    return {
      allowed: false,
      code: "FORBIDDEN",
      message: "Read-only access: Accounts cannot upload, replace or delete PDFs.",
    };
  }

  if (!canUploadPdfForStatus(order.status)) {
    return {
      allowed: false,
      code: "INVALID_STATUS",
      message: "PDFs can only be uploaded or deleted while the order is a Draft.",
    };
  }

  if (action === "delete") {
    if (!document) {
      return {
        allowed: false,
        code: "DOCUMENT_NOT_FOUND",
        message: "No registered PDF was found for this order.",
      };
    }
    if (document.order_id !== order.id || document.branch_id !== order.branch_id) {
      return {
        allowed: false,
        code: "DOCUMENT_MISMATCH",
        message: "The PDF does not belong to this order.",
      };
    }
  }

  return { allowed: true };
}

export function buildIncomingPoStoragePath(
  branchId: string,
  orderId: string,
  fileUuid: string,
): string {
  return `${branchId}/${orderId}/${fileUuid}.pdf`;
}

export function parseIncomingPoStoragePath(
  path: string,
): { branchId: string; orderId: string; fileName: string } | null {
  const parts = String(path ?? "").split("/");
  if (parts.length !== 3) return null;
  const [branchId, orderId, fileName] = parts;
  if (!UUID_RE.test(branchId) || !UUID_RE.test(orderId) || !UUID_FILE_RE.test(fileName)) {
    return null;
  }
  return { branchId, orderId, fileName };
}

export function isValidIncomingPoStoragePath(
  path: string,
  branchId: string,
  orderId: string,
): boolean {
  const parsed = parseIncomingPoStoragePath(path);
  return !!parsed && parsed.branchId === branchId && parsed.orderId === orderId;
}

export type IncomingPoDocumentRegistrationPayload = {
  order_id: string;
  branch_id: string;
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  mime_type: "application/pdf";
  size_bytes: number;
  sha256: string;
  is_primary: true;
  uploaded_by: string;
  uploaded_at: string;
  verification_status: "verified";
  verified_at: string;
  verified_by: string;
  verified_sha256: string;
};

/**
 * Build the document insert payload. `order_id` and `branch_id` are required
 * because the documents table uses a composite FK to the order and marks both
 * columns NOT NULL; omitting them makes the first upload (and every re-upload
 * after deletion) fail.
 */
export function buildIncomingPoDocumentRegistrationPayload(input: {
  order: IncomingPoOrderRef;
  storageBucket: string;
  storagePath: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  uploadedAt: string;
}): IncomingPoDocumentRegistrationPayload {
  return {
    order_id: input.order.id,
    branch_id: input.order.branch_id,
    storage_bucket: input.storageBucket,
    storage_path: input.storagePath,
    file_name: input.fileName,
    mime_type: "application/pdf",
    size_bytes: input.sizeBytes,
    sha256: input.sha256,
    is_primary: true,
    uploaded_by: input.uploadedBy,
    uploaded_at: input.uploadedAt,
    verification_status: "verified",
    verified_at: input.uploadedAt,
    verified_by: input.uploadedBy,
    verified_sha256: input.sha256,
  };
}

export type IncomingPoStorageReference = {
  storage_bucket: string;
  storage_path: string;
};

/** True when a registered document row still points at this exact object. */
export function isIncomingPoStorageObjectReferenced(
  references: ReadonlyArray<IncomingPoStorageReference>,
  bucket: string,
  path: string,
): boolean {
  return references.some((row) => row.storage_bucket === bucket && row.storage_path === path);
}

/**
 * Decide whether a failed registration upload may be removed from Storage.
 * A `null` reference list means the lookup failed; in that case the object is
 * kept because deleting a possibly-registered PDF is worse than leaving an
 * orphan behind.
 */
export function canRemoveUnregisteredIncomingPoUpload(input: {
  bucket: string;
  path: string;
  references: ReadonlyArray<IncomingPoStorageReference> | null;
}): boolean {
  if (input.references === null) return false;
  return !isIncomingPoStorageObjectReferenced(input.references, input.bucket, input.path);
}

/**
 * Filter superseded object paths down to those no surviving document row
 * references. This prevents replacing a PDF from deleting a file that a failed
 * document-row cleanup still points at.
 */
export function selectUnreferencedIncomingPoObjectPaths(
  candidates: readonly string[],
  references: ReadonlyArray<IncomingPoStorageReference>,
  bucket: string,
): string[] {
  const seen = new Set<string>();
  const removable: string[] = [];
  for (const candidate of candidates) {
    const path = String(candidate ?? "");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    if (isIncomingPoStorageObjectReferenced(references, bucket, path)) continue;
    removable.push(path);
  }
  return removable;
}

/** Keep a display/download name safe without ever using it to build a path. */
export function sanitizeIncomingPoFileName(
  name: string | null | undefined,
  fallback = "production-order.pdf",
): string {
  const raw =
    String(name ?? "")
      .split(/[\\/]/)
      .pop() ?? "";
  // Strip ASCII control characters without embedding them in a regex literal
  // (`no-control-regex`); the file name is display-only and never a path.
  const withoutControlChars = Array.from(raw)
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join("");
  const cleaned = withoutControlChars
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  const withoutPdf = cleaned.replace(/\.pdf$/i, "").trim();
  const base = withoutPdf || "production-order";
  return `${base}.pdf`;
}

export function hasPdfByteSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export type IncomingPoPdfInspection =
  | { ok: true; sizeBytes: number; sha256: string }
  | { ok: false; reason: "EMPTY" | "TOO_LARGE" | "NOT_PDF"; message: string };

/**
 * Verify the actual stored bytes. This runs only on the server after the
 * browser has uploaded to the signed URL; client-supplied size/type/hash are
 * never trusted for registration.
 */
export async function inspectIncomingPoPdfBytes(
  bytes: Uint8Array,
  maxBytes: number = INCOMING_PO_MAX_BYTES,
): Promise<IncomingPoPdfInspection> {
  if (bytes.length <= 0) {
    return { ok: false, reason: "EMPTY", message: "The uploaded PDF is empty." };
  }
  if (bytes.length > maxBytes) {
    return {
      ok: false,
      reason: "TOO_LARGE",
      message: "The uploaded PDF exceeds the 25 MB limit.",
    };
  }
  if (!hasPdfByteSignature(bytes)) {
    return {
      ok: false,
      reason: "NOT_PDF",
      message: "The uploaded file is not a valid PDF (missing %PDF- signature).",
    };
  }

  const digestInput = new Uint8Array(bytes.byteLength);
  digestInput.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", digestInput);
  const sha256 = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return { ok: true, sizeBytes: bytes.length, sha256 };
}

/**
 * Convert a privileged document row into the only shape the browser may see.
 * Storage path, bucket, uploader and verification actor ids are stripped.
 */
export function toIncomingPoSafeDocument(row: Record<string, unknown>): IncomingPoSafeDocument {
  return {
    id: String(row.id ?? ""),
    order_id: String(row.order_id ?? ""),
    branch_id: String(row.branch_id ?? ""),
    file_name: String(row.file_name ?? "production-order.pdf"),
    mime_type: String(row.mime_type ?? "application/pdf"),
    size_bytes: Number(row.size_bytes ?? 0),
    // Strictly boolean: a missing/null flag is never promoted to the active PDF.
    is_primary: row.is_primary === true,
    verification_status:
      typeof row.verification_status === "string" ? row.verification_status : null,
    uploaded_at: typeof row.uploaded_at === "string" ? row.uploaded_at : null,
    created_at: typeof row.created_at === "string" ? row.created_at : null,
  };
}

export type IncomingPoOrderDeleteOutcome = {
  success: boolean;
  found: boolean;
  storageDeleted: boolean;
  documentsDeleted: boolean;
  itemsDeleted: boolean;
  orderDeleted: boolean;
  partial: boolean;
  code:
    | "ORDER_NOT_FOUND"
    | "STORAGE_DELETE_FAILED"
    | "DOCUMENT_DELETE_FAILED"
    | "ITEM_DELETE_FAILED"
    | "ORDER_DELETE_FAILED"
    | "ORDER_DELETE_SUCCESS";
  message: string;
  storageError?: string | null;
  documentError?: string | null;
  itemError?: string | null;
  orderError?: string | null;
};

/**
 * Decide whether the signed-in role may delete a full incoming production order.
 * Accounts stay read-only. Manager/User require branch access (checked separately
 * before this decision is made).
 */
export function canDeleteIncomingPoOrder(input: {
  role: string | null | undefined;
  order: IncomingPoOrderRef | null;
  hasBranchAccess: boolean;
}): IncomingPoActionDecision {
  const { role, order, hasBranchAccess } = input;

  if (!order) {
    return {
      allowed: false,
      code: "ORDER_NOT_FOUND",
      message: "Incoming production order not found.",
    };
  }

  if (!hasBranchAccess) {
    return {
      allowed: false,
      code: "BRANCH_FORBIDDEN",
      message: "You do not have access to this branch.",
    };
  }

  if (!isManagerOrUserRole(role)) {
    return {
      allowed: false,
      code: "FORBIDDEN",
      message: "Read-only access: Accounts cannot delete incoming production orders.",
    };
  }

  return { allowed: true };
}

/**
 * The customer master record shape used by the Incoming PO customer creation flow.
 */
export type IncomingPoCustomerRecord = {
  id: string;
  branch_id: string;
  name: string;
  status: string;
};

export type IncomingPoCustomerCreateOutcome = {
  success: boolean;
  duplicate: boolean;
  branchId: string | null;
  customer: IncomingPoCustomerRecord | null;
  code: "CUSTOMER_CREATE_SUCCESS" | "DUPLICATE_CUSTOMER" | "BRANCH_NOT_FOUND";
  message: string;
};

/**
 * Decide whether the signed-in role may create a customer master record for an
 * incoming production order. Accounts stay read-only. Manager/User require branch
 * access (checked separately before this decision is made).
 */
export function canCreateIncomingPoCustomer(input: {
  role: string | null | undefined;
  hasBranchAccess: boolean;
}): { allowed: boolean; code: string; message: string } {
  const { role, hasBranchAccess } = input;

  if (!hasBranchAccess) {
    return {
      allowed: false,
      code: "BRANCH_FORBIDDEN",
      message: "You do not have access to this branch.",
    };
  }

  if (!isManagerOrUserRole(role)) {
    return {
      allowed: false,
      code: "FORBIDDEN",
      message: "Read-only access: Accounts cannot create incoming production order customers.",
    };
  }

  return { allowed: true, code: "OK", message: "" };
}

/**
 * Build the customer creation outcome. `success` is only true when a brand-new
 * customer row was created; duplicates keep the existing record and report
 * `duplicate: true` so the UI can inform the user without failing the request.
 */
export function buildIncomingPoCustomerCreateOutcome(input: {
  branchId: string | null;
  customer: IncomingPoCustomerRecord | null;
  duplicate: boolean;
  success: boolean;
}): IncomingPoCustomerCreateOutcome {
  const { branchId, customer, duplicate, success } = input;

  if (!branchId) {
    return {
      success: false,
      duplicate: false,
      branchId: null,
      customer: null,
      code: "BRANCH_NOT_FOUND",
      message: "No active branch is available for this account.",
    };
  }

  if (duplicate) {
    return {
      success: false,
      duplicate: true,
      branchId,
      customer,
      code: "DUPLICATE_CUSTOMER",
      message: "A customer with this name already exists for this branch.",
    };
  }

  return {
    success,
    duplicate: false,
    branchId,
    customer,
    code: "CUSTOMER_CREATE_SUCCESS",
    message: "Customer created.",
  };
}

/**
 * Collect the exact Storage object paths that belong to the selected incoming
 * production order and that must be physically removed on deletion.
 * Only paths owned by documents of this order (and matching the expected bucket)
 * are returned; unrelated documents are never considered.
 */
export function selectIncomingPoOrderStoragePathsToDelete<
  T extends { storage_bucket?: string | null; storage_path?: string | null },
>(documents: ReadonlyArray<T>, bucket: string): string[] {
  const paths = new Set<string>();
  for (const document of documents) {
    const documentBucket = String(document.storage_bucket ?? "");
    const path =
      typeof document.storage_path === "string"
        ? document.storage_path
        : String(document.storage_path ?? "");
    if (documentBucket !== bucket || !path) continue;
    paths.add(path);
  }
  return [...paths];
}

/**
 * Classify a full incoming PO delete: Storage files first, then the owning
 * document/item/order rows. Storage failure means the database is left untouched;
 * a database failure is reported as partial so the caller can retry safely.
 */
export function buildIncomingPoOrderDeleteOutcome(input: {
  orderExists: boolean;
  storageDeleteError?: string | null;
  documentDeleteError?: string | null;
  itemDeleteError?: string | null;
  orderDeleteError?: string | null;
  storageDeleted?: boolean;
  documentDeleted?: boolean;
  itemDeleted?: boolean;
  orderDeleted?: boolean;
}): IncomingPoOrderDeleteOutcome {
  const storageDeleted = input.storageDeleted ?? !input.storageDeleteError;
  const documentDeleted = input.documentDeleted ?? true;
  const itemDeleted = input.itemDeleted ?? true;
  const orderDeleted = input.orderDeleted ?? true;

  if (!input.orderExists) {
    return {
      success: false,
      found: false,
      storageDeleted: false,
      documentsDeleted: false,
      itemsDeleted: false,
      orderDeleted: false,
      partial: false,
      code: "ORDER_NOT_FOUND",
      message: "No incoming production order was found for this delete.",
      storageError: null,
      documentError: null,
      itemError: null,
      orderError: null,
    };
  }

  if (input.storageDeleteError || !storageDeleted) {
    return {
      success: false,
      found: true,
      storageDeleted: false,
      documentsDeleted: false,
      itemsDeleted: false,
      orderDeleted: false,
      partial: false,
      code: "STORAGE_DELETE_FAILED",
      message:
        "The order's PDF file could not be removed from storage. The order was not deleted; please retry.",
      storageError: input.storageDeleteError ?? "Unknown storage deletion failure.",
      documentError: null,
      itemError: null,
      orderError: null,
    };
  }

  if (input.documentDeleteError) {
    return {
      success: false,
      found: true,
      storageDeleted: true,
      documentsDeleted: false,
      itemsDeleted: itemDeleted,
      orderDeleted: orderDeleted,
      partial: true,
      code: "DOCUMENT_DELETE_FAILED",
      message:
        "The order's PDF records could not all be deleted. The order was not deleted; please retry.",
      storageError: null,
      documentError: input.documentDeleteError,
      itemError: input.itemDeleteError ?? null,
      orderError: input.orderDeleteError ?? null,
    };
  }

  if (input.itemDeleteError) {
    return {
      success: false,
      found: true,
      storageDeleted: true,
      documentsDeleted: documentDeleted,
      itemsDeleted: false,
      orderDeleted: orderDeleted,
      partial: true,
      code: "ITEM_DELETE_FAILED",
      message:
        "The order's line item records could not all be deleted. The order was not deleted; please retry.",
      storageError: null,
      documentError: null,
      itemError: input.itemDeleteError,
      orderError: input.orderDeleteError ?? null,
    };
  }

  if (input.orderDeleteError || !orderDeleted) {
    return {
      success: false,
      found: true,
      storageDeleted: true,
      documentsDeleted: documentDeleted,
      itemsDeleted: itemDeleted,
      orderDeleted: false,
      partial: true,
      code: "ORDER_DELETE_FAILED",
      message:
        "The order record could not be deleted. The PDF files were removed; please retry the order deletion.",
      storageError: null,
      documentError: null,
      itemError: null,
      orderError: input.orderDeleteError ?? "Order row was not deleted.",
    };
  }

  return {
    success: true,
    found: true,
    storageDeleted: true,
    documentsDeleted: true,
    itemsDeleted: true,
    orderDeleted: true,
    partial: false,
    code: "ORDER_DELETE_SUCCESS",
    message: "Incoming production order and its associated records were deleted.",
    storageError: null,
    documentError: null,
    itemError: null,
    orderError: null,
  };
}

/**
 * Only a primary document may be treated as the active PDF. There is no
 * "first document" fallback: a legacy non-primary row is not an active PDF.
 */
export function selectPrimaryIncomingPoDocument<T extends { is_primary: boolean }>(
  documents: ReadonlyArray<T>,
): T | null {
  return documents.find((document) => document.is_primary === true) ?? null;
}

/** Group active PDFs by order, ignoring every non-primary row. */
export function groupPrimaryIncomingPoDocumentsByOrder<
  T extends { order_id: string; is_primary: boolean },
>(documents: ReadonlyArray<T>): Map<string, T> {
  const map = new Map<string, T>();
  for (const document of documents) {
    if (document.is_primary !== true) continue;
    if (!map.has(document.order_id)) map.set(document.order_id, document);
  }
  return map;
}

export type IncomingPoVerificationState = "verified" | "pending" | "failed";

/** Map the stored verification_status to a truthful display state. */
export function getIncomingPoVerificationState(
  status: string | null | undefined,
): IncomingPoVerificationState {
  const normalized = String(status ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "verified") return "verified";
  if (normalized === "failed") return "failed";
  // Unknown, missing or legacy values are never presented as verified.
  return "pending";
}

export type IncomingPoVerificationBadge = {
  state: IncomingPoVerificationState;
  label: string;
  description: string;
};

export function describeIncomingPoVerificationStatus(
  status: string | null | undefined,
): IncomingPoVerificationBadge {
  const state = getIncomingPoVerificationState(status);
  if (state === "verified") {
    return {
      state,
      label: "Verified PDF",
      description: "The stored bytes were verified by the server.",
    };
  }
  if (state === "failed") {
    return {
      state,
      label: "Verification failed",
      description: "This PDF did not pass server-side verification.",
    };
  }
  return {
    state,
    label: "Verification pending",
    description: "This PDF has not been verified yet.",
  };
}

export function toIncomingPoPdfView(
  row: Record<string, unknown>,
  signedUrl: string,
  expiresInSeconds: number,
): IncomingPoPdfView {
  return {
    documentId: String(row.id ?? ""),
    orderId: String(row.order_id ?? ""),
    fileName: String(row.file_name ?? "production-order.pdf"),
    mimeType: String(row.mime_type ?? "application/pdf"),
    sizeBytes: Number(row.size_bytes ?? 0),
    uploadedAt: typeof row.uploaded_at === "string" ? row.uploaded_at : null,
    expiresInSeconds,
    signedUrl,
  };
}

export type IncomingPoDeleteOutcome = {
  success: boolean;
  storageDeleted: boolean;
  documentDeleted: boolean;
  partial: boolean;
  code:
    | "DELETED"
    | "STORAGE_DELETE_FAILED"
    | "DOCUMENT_DELETE_FAILED"
    | "DOCUMENT_NOT_FOUND"
    | "INVALID_BUCKET";
  message: string;
};

/**
 * Classify a two-step deletion (Storage object first, then document row).
 * Never suggests deleting the order or customer.
 */
export function classifyIncomingPoDeleteOutcome(input: {
  storageDeleteError?: string | null;
  documentDeleteError?: string | null;
  documentDeleted?: boolean;
  invalidBucket?: boolean;
}): IncomingPoDeleteOutcome {
  if (input.invalidBucket) {
    return {
      success: false,
      storageDeleted: false,
      documentDeleted: false,
      partial: false,
      code: "INVALID_BUCKET",
      message: "Refusing to delete a PDF outside the Incoming Production Orders storage.",
    };
  }

  if (input.storageDeleteError) {
    return {
      success: false,
      storageDeleted: false,
      documentDeleted: false,
      partial: false,
      code: "STORAGE_DELETE_FAILED",
      message: "The PDF file could not be removed from storage. Nothing was deleted; please retry.",
    };
  }

  if (input.documentDeleteError || input.documentDeleted === false) {
    return {
      success: false,
      storageDeleted: true,
      documentDeleted: false,
      partial: true,
      code: "DOCUMENT_DELETE_FAILED",
      message:
        "The PDF file was removed, but its document record could not be deleted. Please retry the deletion.",
    };
  }

  return {
    success: true,
    storageDeleted: true,
    documentDeleted: true,
    partial: false,
    code: "DELETED",
    message: "PDF deleted. The order and customer were kept; you can upload another PDF.",
  };
}
