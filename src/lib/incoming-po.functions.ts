import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireRole } from "@/integrations/supabase/role-middleware";
import { INCOMING_PO_BUCKET } from "@/lib/incoming-po";
import {
  authorizeIncomingPoDocumentAction,
  buildIncomingPoCustomerCreateOutcome,
  buildIncomingPoDocumentRegistrationPayload,
  buildIncomingPoOrderDeleteOutcome,
  buildIncomingPoStoragePath,
  canCreateIncomingPoCustomer,
  canDeleteIncomingPoOrder,
  canRemoveUnregisteredIncomingPoUpload,
  classifyIncomingPoDeleteOutcome,
  formatIncomingPoDuplicateContentMessage,
  inspectIncomingPoPdfBytes,
  isValidIncomingPoStoragePath,
  sanitizeIncomingPoFileName,
  selectIncomingPoOrderStoragePathsToDelete,
  selectUnreferencedIncomingPoObjectPaths,
  toIncomingPoPdfView,
  type IncomingPoCustomerRecord,
  type IncomingPoDocumentRef,
  type IncomingPoOrderRef,
  type IncomingPoStorageReference,
} from "@/lib/incoming-po-workflow";
import type { UserRole } from "@/lib/types";

// The generated Database type predates the Incoming PO draft tables, so the
// service-role client is widened to the loosely-typed SupabaseClient shape.

const INCOMING_PO_DOCUMENT_ACTIONS = ["manager", "user"] as const satisfies readonly UserRole[];
const INCOMING_PO_VIEW_ACTIONS = [
  "manager",
  "user",
  "accounts",
] as const satisfies readonly UserRole[];
const INCOMING_PO_CUSTOMER_ACTIONS = ["manager", "user"] as const satisfies readonly UserRole[];

async function resolveCallerRole(
  supabase: SupabaseClient,
  userId: string,
  allowedRoles: readonly UserRole[],
): Promise<string> {
  await requireRole(supabase, userId, [...allowedRoles]);
  const { data, error } = await supabase.from("users").select("role").eq("id", userId).single();
  if (error || !data) throw new Error("Forbidden: User record not found");
  return String(data.role);
}

async function assertIncomingPoBranchAccess(
  supabase: SupabaseClient,
  branchId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("user_can_access_incoming_po_branch", {
    p_branch_id: branchId,
  });
  if (error) {
    console.error("[incoming-po] Branch access check failed:", error.message);
    throw new Error("You do not have access to this branch.");
  }
  if (data !== true) throw new Error("You do not have access to this branch.");
}

async function loadOrderRow(admin: SupabaseClient, orderId: string): Promise<IncomingPoOrderRef | null> {
  const { data, error } = await admin
    .from("incoming_production_orders")
    .select("id, branch_id, status")
    .eq("id", orderId)
    .maybeSingle();
  if (error) {
    console.error("[incoming-po] Could not load the order:", error.message);
    throw new Error("Could not load the production order.");
  }
  return (data ?? null) as IncomingPoOrderRef | null;
}

/**
 * Resolve the server-authoritative active branch for a caller creating a
 * customer master record. Managers use their server-side branch selection;
 * users use their own branch. The branch is never taken from client input.
 */
async function resolveIncomingPoCustomerBranch(
  supabase: SupabaseClient,
  userId: string,
  role: string,
): Promise<string | null> {
  if (role === "manager") {
    const { data, error } = await supabase
      .from("user_branch_selection")
      .select("selected_branch_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      console.error("[incoming-po] Could not load the branch selection:", error.message);
      throw new Error("Could not resolve the active branch.");
    }
    const branchId =
      (data as { selected_branch_id?: string | null } | null)?.selected_branch_id ?? null;
    if (!branchId) throw new Error("No active branch is selected for this account.");
    return branchId;
  }

  const { data, error } = await supabase
    .from("users")
    .select("branch_id")
    .eq("id", userId)
    .single();
  if (error || !data) throw new Error("Could not resolve the active branch.");
  const branchId = (data as { branch_id?: string | null }).branch_id ?? null;
  if (!branchId) throw new Error("No active branch is set for this account.");
  return branchId;
}

type PrivilegedDocumentRow = IncomingPoDocumentRef & {
  storage_bucket: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  verification_status: string | null;
  uploaded_at: string | null;
};

function assertOwnedPdfPath(order: IncomingPoOrderRef, path: string): void {
  if (!isValidIncomingPoStoragePath(path, order.branch_id, order.id)) {
    throw new Error("The PDF storage path does not belong to this order.");
  }
}

async function loadDocumentRow(admin: SupabaseClient, documentId: string): Promise<PrivilegedDocumentRow | null> {
  const { data, error } = await admin
    .from("incoming_production_order_documents")
    .select(
      "id, order_id, branch_id, storage_bucket, storage_path, file_name, mime_type, " +
        "size_bytes, verification_status, uploaded_at",
    )
    .eq("id", documentId)
    .maybeSingle();
  if (error) {
    console.error("[incoming-po] Could not load the document row:", error.message);
    throw new Error("Could not load the PDF record.");
  }
  return (data ?? null) as PrivilegedDocumentRow | null;
}

/**
 * Resolve which of the given paths are still referenced by a registered
 * document row. Returns `null` when the lookup itself failed so callers can
 * avoid deleting a possibly-live object.
 */
async function loadStorageReferences(admin: SupabaseClient,
  paths: readonly string[],
): Promise<IncomingPoStorageReference[] | null> {
  const uniquePaths = [...new Set(paths.filter((path) => !!path))];
  if (uniquePaths.length === 0) return [];
  const { data, error } = await admin
    .from("incoming_production_order_documents")
    .select("storage_bucket, storage_path")
    .eq("storage_bucket", INCOMING_PO_BUCKET)
    .in("storage_path", uniquePaths);
  if (error) {
    console.error("[incoming-po] Could not check storage object references:", error.message);
    return null;
  }
  return (data ?? []) as IncomingPoStorageReference[];
}

/**
 * Best-effort rollback for a failed registration. The object is removed only
 * when no registered document references the exact bucket/path. If the check
 * cannot be completed the object is kept as an abandoned upload.
 */
async function removeUploadedObject(admin: SupabaseClient, path: string): Promise<void> {
  const references = await loadStorageReferences(admin, [path]);
  if (
    !canRemoveUnregisteredIncomingPoUpload({
      bucket: INCOMING_PO_BUCKET,
      path,
      references,
    })
  ) {
    console.warn(
      "[incoming-po] Kept an upload during cleanup because it could not be proven unused.",
    );
    return;
  }
  try {
    await admin.storage.from(INCOMING_PO_BUCKET).remove([path]);
  } catch (error) {
    // Best-effort rollback. The caller still reports the original failure.
    console.warn(
      "[incoming-po] Could not remove an unregistered upload:",
      error instanceof Error ? error.message : "unknown storage error",
    );
  }
}

/**
 * Resolve every order that references the given incoming production order through
 * revision ancestry (newer revisions of the same root). Deletion is refused when
 * such references exist so chains are never orphaned.
 */
async function findIncomingPoOrderRevisions(admin: SupabaseClient, orderId: string): Promise<string[]> {
  const { data: directData, error: directError } = await admin
    .from("incoming_production_orders")
    .select("id")
    .eq("revision_of", orderId)
    .limit(1);
  const { data: sourcedData, error: sourcedError } = await admin
    .from("incoming_production_orders")
    .select("id")
    .eq("revision_source_id", orderId)
    .limit(1);

  const directRows = (directError ? [] : ((directData as unknown[]) ?? [])) as Array<{
    id?: string;
  }>;
  const sourcedRows = (sourcedError ? [] : ((sourcedData as unknown[]) ?? [])) as Array<{
    id?: string;
  }>;

  const ids = new Set<string>();
  for (const row of [...directRows, ...sourcedRows]) {
    if (row?.id) ids.add(String(row.id));
  }
  return [...ids];
}

function friendlyRegistrationError(message: string): string {
  if (/duplicate key|unique constraint|already registered|already exists/i.test(message)) {
    return "A PDF with the same content already exists in this branch.";
  }
  console.error("[incoming-po] Registration failed:", message);
  return "The PDF could not be registered. Please retry.";
}

/** Shape of a document row that shares the branch-wide PDF content. */
type IncomingPoDuplicateDocumentRow = {
  id: string;
  order_id: string;
  file_name: string | null;
  verification_status: string | null;
  uploaded_at: string | null;
};

function isDuplicateKeyError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "23505") return true;
  return /duplicate key|unique constraint/i.test(String(error.message ?? ""));
}

/**
 * Find the single document row (per branch) whose sha256 matches. This mirrors
 * the branch-wide unique index on (branch_id, sha256) so the exact conflict
 * can be reported precisely.
 */
async function findIncomingPoDocumentByBranchAndSha(admin: SupabaseClient,
  branchId: string,
  sha256: string,
): Promise<IncomingPoDuplicateDocumentRow | null> {
  const { data, error } = await admin
    .from("incoming_production_order_documents")
    .select("id, order_id, file_name, verification_status, uploaded_at")
    .eq("branch_id", branchId)
    .eq("sha256", sha256)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[incoming-po] Could not check duplicate PDF content:", error.message);
    return null;
  }
  return (data ?? null) as IncomingPoDuplicateDocumentRow | null;
}

/**
 * Build the precise conflict message, naming the PO number of the order that
 * already owns the file.
 */
async function describeIncomingPoDuplicateConflict(admin: SupabaseClient,
  conflict: IncomingPoDuplicateDocumentRow,
): Promise<string> {
  let poNumber: string | null = null;
  const { data } = await admin
    .from("incoming_production_orders")
    .select("po_number")
    .eq("id", conflict.order_id)
    .maybeSingle();
  poNumber = (data as { po_number?: string | null } | null)?.po_number ?? null;
  return formatIncomingPoDuplicateContentMessage(poNumber);
}

/**
 * Translate an update/insert failure into a user-facing message. When the
 * database reports the branch-wide uniqueness violation, the conflicting
 * row is looked up so the message names the existing order's PO number
 * instead of the generic duplicate message.
 */
async function registrationFailureMessage(admin: SupabaseClient,
  error: { code?: string | null; message?: string | null } | null | undefined,
  order: IncomingPoOrderRef,
  sha256: string,
  fallback: string,
): Promise<string> {
  if (isDuplicateKeyError(error)) {
    const duplicate = await findIncomingPoDocumentByBranchAndSha(admin, order.branch_id, sha256);
    if (duplicate && duplicate.order_id !== order.id) {
      return describeIncomingPoDuplicateConflict(admin, duplicate);
    }
  }
  return friendlyRegistrationError(String(error?.message ?? fallback));
}

/** Always produce a UUID that satisfies the server path convention. */
function newUploadFileUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Issue a short-lived signed upload URL for one server-generated path. */
export const requestIncomingPoUploadServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        orderId: z.string().uuid(),
        fileName: z.string().min(1).max(255),
        sizeBytes: z
          .number()
          .int()
          .positive()
          .max(25 * 1024 * 1024),
        mimeType: z.string().max(128).optional(),
        expectedDocumentId: z.string().uuid().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId, serverDb } = context;
    const admin = serverDb as unknown as SupabaseClient;
    const role = await resolveCallerRole(supabase, userId, INCOMING_PO_DOCUMENT_ACTIONS);

    if (data.mimeType && data.mimeType !== "application/pdf") {
      throw new Error("Only PDF files are accepted.");
    }
    if (!data.fileName.toLowerCase().endsWith(".pdf")) {
      throw new Error("Only PDF files are accepted.");
    }

    const order = await loadOrderRow(admin, data.orderId);
    if (!order) throw new Error("Incoming production order not found.");
    await assertIncomingPoBranchAccess(supabase, order.branch_id);

    const decision = authorizeIncomingPoDocumentAction({
      action: "upload",
      role,
      order,
      hasBranchAccess: true,
    });
    if (!decision.allowed) throw new Error(decision.message);

    if (serverDb.incomingDocuments) {
      const { data: ticket, error } = await serverDb.incomingDocuments.ticket(order.id, {
        fileName: data.fileName,
        sizeBytes: data.sizeBytes,
        expectedDocumentId: data.expectedDocumentId,
      });
      if (error) throw error;
      return ticket;
    }
    const fileUuid = newUploadFileUuid();
    const path = buildIncomingPoStoragePath(order.branch_id, order.id, fileUuid);

    const { data: ticket, error } = await admin.storage
      .from(INCOMING_PO_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !ticket?.token) {
      console.error("[incoming-po] Could not create a signed upload link:", error?.message);
      throw new Error("Could not create a signed upload link.");
    }

    // The browser only receives the server-generated bucket/path + token. It
    // never receives the service-role key or a permanent storage credential.
    return { bucket: INCOMING_PO_BUCKET, path, token: ticket.token as string };
  });

/**
 * Verify the uploaded object's actual bytes and register it as the single
 * active PDF for the order. Existing documents are replaced in place so the
 * one-active-PDF invariant is preserved without exposing a delete step.
 */
export const registerIncomingPoDocumentServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        orderId: z.string().uuid(),
        path: z.string().min(1).max(512),
        fileName: z.string().min(1).max(255),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId, serverDb } = context;
    const admin = serverDb as unknown as SupabaseClient;
    const role = await resolveCallerRole(supabase, userId, INCOMING_PO_DOCUMENT_ACTIONS);

    const order = await loadOrderRow(admin, data.orderId);
    if (!order) throw new Error("Incoming production order not found.");
    await assertIncomingPoBranchAccess(supabase, order.branch_id);

    const decision = authorizeIncomingPoDocumentAction({
      action: "upload",
      role,
      order,
      hasBranchAccess: true,
    });
    if (!decision.allowed) throw new Error(decision.message);

    if (serverDb.incomingDocuments) {
      const result = await serverDb.incomingDocuments.register(data);
      if (result.error) throw result.error;
      return result.data;
    }
    if (!isValidIncomingPoStoragePath(data.path, order.branch_id, order.id)) {
      throw new Error("The upload path is not valid for this order.");
    }

    const { data: download, error: downloadError } = await admin.storage
      .from(INCOMING_PO_BUCKET)
      .download(data.path);
    if (downloadError || !download) {
      console.error("[incoming-po] Could not read the uploaded object:", downloadError?.message);
      await removeUploadedObject(admin, data.path);
      throw new Error("The uploaded PDF could not be read from storage.");
    }

    const bytes = new Uint8Array(await download.arrayBuffer());
    const inspection = await inspectIncomingPoPdfBytes(bytes);
    if (!inspection.ok) {
      await removeUploadedObject(admin, data.path);
      throw new Error(inspection.message);
    }

    const safeName = sanitizeIncomingPoFileName(data.fileName);
    const now = new Date().toISOString();

    // Branch-wide PDF content protection: the same bytes may only be attached
    // to one order in the branch (enforced by the (branch_id, sha256)
    // unique index). Re-uploading the same content to the same order is
    // idempotent: the existing document row and storage object are kept and
    // the duplicate upload is removed. The same content to a different
    // order is rejected, with a message that names the existing order.
    const duplicateContent = await findIncomingPoDocumentByBranchAndSha(admin,
      order.branch_id,
      inspection.sha256,
    );
    if (duplicateContent) {
      if (duplicateContent.order_id === order.id) {
        await removeUploadedObject(admin, data.path);
        return {
          success: true,
          documentId: duplicateContent.id,
          fileName: String(duplicateContent.file_name ?? safeName),
          sizeBytes: inspection.sizeBytes,
          uploadedAt: duplicateContent.uploaded_at ?? now,
          verificationStatus: duplicateContent.verification_status ?? "verified",
          cleanupWarning: null,
        };
      }
      await removeUploadedObject(admin, data.path);
      throw new Error(await describeIncomingPoDuplicateConflict(admin, duplicateContent));
    }

    const { data: existingRows, error: existingError } = await admin
      .from("incoming_production_order_documents")
      .select("id, storage_bucket, storage_path, is_primary, uploaded_at")
      .eq("order_id", order.id)
      .order("is_primary", { ascending: false })
      .order("uploaded_at", { ascending: false });
    if (existingError) {
      console.error("[incoming-po] Could not check existing PDFs:", existingError.message);
      await removeUploadedObject(admin, data.path);
      throw new Error("Could not check the existing PDF for this order.");
    }

    const existing = (existingRows ?? []) as Array<{
      id: string;
      storage_bucket: string;
      storage_path: string;
      is_primary: boolean;
      uploaded_at: string | null;
    }>;
    for (const row of existing) {
      if (row.storage_bucket !== INCOMING_PO_BUCKET ||
          !isValidIncomingPoStoragePath(row.storage_path, order.branch_id, order.id)) {
        await removeUploadedObject(admin, data.path);
        throw new Error("The existing PDF storage path does not belong to this order.");
      }
    }
    // Server-side only: promote an existing row in place when possible so a
    // legacy non-primary row is repaired instead of left behind. The UI never
    // falls back to a non-primary document.
    const primary = existing.find((row) => row.is_primary) ?? existing[0] ?? null;

    const payload = buildIncomingPoDocumentRegistrationPayload({
      order,
      storageBucket: INCOMING_PO_BUCKET,
      storagePath: data.path,
      fileName: safeName,
      sizeBytes: inspection.sizeBytes,
      sha256: inspection.sha256,
      uploadedBy: userId,
      uploadedAt: now,
    });

    let documentId: string;
    if (primary) {
      const { data: updated, error: updateError } = await admin
        .from("incoming_production_order_documents")
        .update(payload)
        .eq("id", primary.id)
        .eq("order_id", order.id)
        .select("id")
        .maybeSingle();
      if (updateError || !updated) {
        await removeUploadedObject(admin, data.path);
        throw new Error(
          await registrationFailureMessage(admin,
            updateError ?? null,
            order,
            inspection.sha256,
            "Registration failed.",
          ),
        );
      }
      documentId = String(updated.id);
    } else {
      const { data: inserted, error: insertError } = await admin
        .from("incoming_production_order_documents")
        .insert(payload)
        .select("id")
        .single();
      if (insertError || !inserted) {
        await removeUploadedObject(admin, data.path);
        throw new Error(
          await registrationFailureMessage(admin,
            insertError ?? null,
            order,
            inspection.sha256,
            "Registration failed.",
          ),
        );
      }
      documentId = String(inserted.id);
    }

    let cleanupWarning: string | null = null;

    const otherIds = existing.map((row) => row.id).filter((id) => id !== documentId);
    if (otherIds.length > 0) {
      const { error: legacyError } = await admin
        .from("incoming_production_order_documents")
        .delete()
        .in("id", otherIds);
      if (legacyError) {
        cleanupWarning = "An older PDF record could not be removed from the database.";
      }
    }

    const oldPaths = existing
      .map((row) => String(row.storage_path ?? ""))
      .filter((path) => path && path !== data.path);
    if (oldPaths.length > 0) {
      // Re-check references after the row cleanup above. If a document row
      // still points at an old path (for example because the delete failed),
      // its file must not be removed.
      const references = await loadStorageReferences(admin, oldPaths);
      if (references === null) {
        cleanupWarning =
          "The new PDF is active, but older PDF files could not be checked for removal.";
      } else {
        const removablePaths = selectUnreferencedIncomingPoObjectPaths(
          oldPaths,
          references,
          INCOMING_PO_BUCKET,
        );
        if (removablePaths.length > 0) {
          const { error: storageCleanupError } = await admin.storage
            .from(INCOMING_PO_BUCKET)
            .remove(removablePaths);
          if (storageCleanupError) {
            cleanupWarning =
              "The new PDF is active, but an older PDF file could not be removed from storage.";
          }
        }
      }
    }

    return {
      success: true,
      documentId,
      fileName: safeName,
      sizeBytes: inspection.sizeBytes,
      uploadedAt: now,
      verificationStatus: "verified",
      cleanupWarning,
    };
  });

/** Create a short-lived signed viewing URL plus safe metadata only. */
export const getIncomingPoDocumentUrlServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ orderId: z.string().uuid(), documentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId, serverDb } = context;
    const admin = serverDb as unknown as SupabaseClient;
    const role = await resolveCallerRole(supabase, userId, INCOMING_PO_VIEW_ACTIONS);

    const document = await loadDocumentRow(admin, data.documentId);
    if (!document) throw new Error("PDF not found.");
    if (document.order_id !== data.orderId) throw new Error("The PDF does not belong to this order.");
    const order = await loadOrderRow(admin, data.orderId);
    if (!order) throw new Error("Incoming production order not found.");

    await assertIncomingPoBranchAccess(supabase, order.branch_id);

    const decision = authorizeIncomingPoDocumentAction({
      action: "view",
      role,
      order,
      document,
      hasBranchAccess: true,
    });
    if (!decision.allowed) throw new Error(decision.message);

    if (document.storage_bucket !== INCOMING_PO_BUCKET) {
      throw new Error("Refusing to sign a PDF outside the Incoming Production Orders storage.");
    }
    assertOwnedPdfPath(order, document.storage_path);

    const expiresInSeconds = 300;
    const { data: signed, error } = serverDb.incomingDocuments
      ? await serverDb.incomingDocuments.sign(order.id, document.id)
      : await admin.storage.from(INCOMING_PO_BUCKET).createSignedUrl(document.storage_path, expiresInSeconds);
    if (error || !signed?.signedUrl) {
      console.error("[incoming-po] Could not create a signed PDF link:", error?.message);
      throw new Error("Could not create a signed PDF link.");
    }

    return toIncomingPoPdfView(
      {
        id: document.id,
        order_id: document.order_id,
        file_name: document.file_name,
        mime_type: document.mime_type,
        size_bytes: document.size_bytes,
        uploaded_at: document.uploaded_at,
      },
      signed.signedUrl,
      expiresInSeconds,
    );
  });

/**
 * Remove the active PDF while retaining files referenced by order history.
 */
export const deleteIncomingPoDocumentServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ orderId: z.string().uuid(), documentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId, serverDb } = context;
    const admin = serverDb as unknown as SupabaseClient;
    const role = await resolveCallerRole(supabase, userId, INCOMING_PO_DOCUMENT_ACTIONS);

    const document = await loadDocumentRow(admin, data.documentId);
    if (!document) {
      return {
        success: false,
        storageDeleted: false,
        documentDeleted: false,
        partial: false,
        code: "DOCUMENT_NOT_FOUND" as const,
        message: "No registered PDF was found for this order.",
        documentId: data.documentId,
      };
    }

    if (document.order_id !== data.orderId) throw new Error("The PDF does not belong to this order.");
    const order = await loadOrderRow(admin, data.orderId);
    if (!order) throw new Error("Incoming production order not found.");
    await assertIncomingPoBranchAccess(supabase, order.branch_id);

    const decision = authorizeIncomingPoDocumentAction({
      action: "delete",
      role,
      order,
      document,
      hasBranchAccess: true,
    });
    if (!decision.allowed) throw new Error(decision.message);

    if (document.storage_bucket !== INCOMING_PO_BUCKET) {
      return {
        ...classifyIncomingPoDeleteOutcome({ invalidBucket: true }),
        documentId: document.id,
      };
    }

    assertOwnedPdfPath(order, document.storage_path);
    if (serverDb.incomingDocuments) {
      const result = await serverDb.incomingDocuments.remove(order.id, document.id);
      if (result.error) throw result.error;
      return result.data;
    }
    const { error: storageError } = await admin.storage
      .from(INCOMING_PO_BUCKET)
      .remove([document.storage_path]);
    if (storageError) {
      return {
        ...classifyIncomingPoDeleteOutcome({ storageDeleteError: storageError.message }),
        documentId: document.id,
      };
    }

    const { data: deletedRows, error: deleteError } = await admin
      .from("incoming_production_order_documents")
      .delete()
      .eq("id", document.id)
      .select("id");

    const documentDeleted = !deleteError && Array.isArray(deletedRows) && deletedRows.length > 0;

    return {
      ...classifyIncomingPoDeleteOutcome({
        documentDeleteError: deleteError?.message ?? null,
        documentDeleted,
      }),
      documentId: document.id,
    };
  });

/**
 * Delete the order and its children with an audit tombstone and private file retention.
 */
export const deleteIncomingPoOrderServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({
    orderId: z.string().uuid(),
    editCount: z.number().int().nonnegative().optional(),
    status: z.enum(["draft","sent","rejected","confirmed"]).optional(),
    documentId: z.string().uuid().nullable().optional(),
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId, serverDb } = context;
    const admin = serverDb as unknown as SupabaseClient;
    const role = await resolveCallerRole(supabase, userId, INCOMING_PO_DOCUMENT_ACTIONS);

    const order = await loadOrderRow(admin, data.orderId);
    if (!order) {
      return buildIncomingPoOrderDeleteOutcome({ orderExists: false });
    }

    await assertIncomingPoBranchAccess(supabase, order.branch_id);

    const decision = canDeleteIncomingPoOrder({
      role,
      order,
      hasBranchAccess: true,
    });
    if (!decision.allowed) throw new Error(decision.message);

    if (serverDb.incomingDocuments) {
      const {data: result, error} = await admin.rpc("delete_incoming_production_order", {
        p_order_id: data.orderId,
        p_expected_edit_count: data.editCount,
        p_expected_status: data.status,
        p_expected_document_id: data.documentId,
      });
      if (error) throw new Error(error.message);
      return result;
    }
    const referencingOrders = await findIncomingPoOrderRevisions(admin, data.orderId);
    if (referencingOrders.length > 0) {
      throw new Error(
        "This order is referenced by a later revision and cannot be deleted; delete the newest revision first.",
      );
    }

    const { data: documents, error: documentsError } = await admin
      .from("incoming_production_order_documents")
      .select("id, storage_bucket, storage_path")
      .eq("order_id", data.orderId);
    if (documentsError) {
      throw new Error("Could not load the order's PDF records for deletion.");
    }

    const paths = selectIncomingPoOrderStoragePathsToDelete(documents ?? [], INCOMING_PO_BUCKET);
    for (const path of paths) assertOwnedPdfPath(order, path);

    let storageDeleteError: string | null = null;
    if (paths.length > 0) {
      const { error: storageErrorResult } = await admin.storage
        .from(INCOMING_PO_BUCKET)
        .remove(paths);
      storageDeleteError = storageErrorResult?.message ?? null;
    }

    const outcome = buildIncomingPoOrderDeleteOutcome({
      orderExists: true,
      storageDeleteError,
      documentDeleteError: null,
      itemDeleteError: null,
      orderDeleteError: null,
      storageDeleted: !storageDeleteError,
      documentDeleted: true,
      itemDeleted: true,
      orderDeleted: true,
    });

    if (outcome.code === "STORAGE_DELETE_FAILED") {
      // Storage failure: leave the database rows untouched and report the failure.
      return outcome;
    }

    const { data: deletedDocuments, error: documentDeleteError } = await admin
      .from("incoming_production_order_documents")
      .delete()
      .eq("order_id", data.orderId)
      .select("id");
    const documentsDeleted = !documentDeleteError && Array.isArray(deletedDocuments);

    const { data: deletedItems, error: itemDeleteError } = await admin
      .from("incoming_production_order_items")
      .delete()
      .eq("order_id", data.orderId)
      .select("id");
    const itemsDeleted = !itemDeleteError && Array.isArray(deletedItems);

    const { data: deletedOrders, error: orderDeleteError } = await admin
      .from("incoming_production_orders")
      .delete()
      .eq("id", data.orderId)
      .select("id");
    const orderDeleted =
      !orderDeleteError && Array.isArray(deletedOrders) && deletedOrders.length > 0;

    return buildIncomingPoOrderDeleteOutcome({
      orderExists: true,
      storageDeleteError,
      documentDeleteError: documentDeleteError?.message ?? null,
      itemDeleteError: itemDeleteError?.message ?? null,
      orderDeleteError: orderDeleteError?.message ?? null,
      storageDeleted: !storageDeleteError,
      documentDeleted: documentsDeleted,
      itemDeleted: itemsDeleted,
      orderDeleted,
    });
  });

/**
 * Create a Customer Master record for an incoming production order. The branch
 * is resolved server-side from the authorized caller's active branch (manager:
 * user_branch_selection; user: users.branch_id) and is never client-supplied.
 * Status is always set to 'active'; duplicates within the same branch are rejected
 * without modifying existing customer records.
 */
export const createIncomingCustomerServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ name: z.string().trim().min(1).max(120) }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId, serverDb } = context;
    const admin = serverDb as unknown as SupabaseClient;
    const role = await resolveCallerRole(supabase, userId, INCOMING_PO_CUSTOMER_ACTIONS);

    const branchId = await resolveIncomingPoCustomerBranch(supabase, userId, role);
    if (!branchId) {
      return buildIncomingPoCustomerCreateOutcome({
        branchId: null,
        customer: null,
        duplicate: false,
        success: false,
      });
    }
    await assertIncomingPoBranchAccess(supabase, branchId);

    const decision = canCreateIncomingPoCustomer({ role, hasBranchAccess: true });
    if (!decision.allowed) throw new Error(decision.message);

    const name = data.name.trim();
    const { data: existingRows, error: existingError } = await admin
      .from("customers")
      .select("id, branch_id, name, status")
      .eq("branch_id", branchId)
      .eq("name", name)
      .limit(1);
    const existingCustomer = (
      (existingError ? [] : ((existingRows as unknown[]) ?? [])) as IncomingPoCustomerRecord[]
    )[0];
    if (existingError) {
      console.error("[incoming-po] Could not check existing customers:", existingError.message);
      throw new Error("Could not check existing customers.");
    }

    if (existingCustomer) {
      return buildIncomingPoCustomerCreateOutcome({
        branchId,
        customer: existingCustomer,
        duplicate: true,
        success: false,
      });
    }

    const { data: inserted, error: insertError } = await admin
      .from("customers")
      .insert({ branch_id: branchId, name, status: "active" })
      .select("id, branch_id, name, status");
    const createdCustomer = (
      Array.isArray(inserted) ? inserted[0] : inserted
    ) as IncomingPoCustomerRecord | null;

    if (insertError || !createdCustomer) {
      console.error("[incoming-po] Customer creation failed:", insertError?.message);
      throw new Error("The customer could not be created. Please retry.");
    }

    return buildIncomingPoCustomerCreateOutcome({
      branchId,
      customer: createdCustomer,
      duplicate: false,
      success: true,
    });
  });
