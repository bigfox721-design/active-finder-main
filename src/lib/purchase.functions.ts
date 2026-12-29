import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireRole } from "@/integrations/supabase/role-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { UserRole } from "@/lib/types";

/**
 * Supplier purchase bill documents live in the private `supplier-invoices`
 * bucket. The browser never receives a service-role credential or a public
 * bucket URL: uploads and short-lived signed viewing URLs go through these
 * server functions, which re-check role, branch and purchase-order ownership.
 */

const admin = supabaseAdmin as unknown as SupabaseClient;

export const SUPPLIER_BILL_BUCKET = "supplier-invoices";
const SUPPLIER_BILL_ROLES = [
  "purchase",
  "manager",
  "accounts",
] as const satisfies readonly UserRole[];
const MAX_BILL_DOCUMENT_BYTES = 8 * 1024 * 1024; // 8 MB
const SIGNED_URL_TTL_SECONDS = 300;

type PoRef = {
  id: string;
  branch_id: string;
  status: string;
  po_number: string | null;
  raw_material_id?: string | null;
  stock_posted_at?: string | null;
};

type BillRef = {
  id: string;
  branch_id: string;
  purchase_order_id: string;
  invoice_document_url: string | null;
  supplier_invoice_number: string | null;
};

function errorText(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

async function assertPurchaseRole(supabase: SupabaseClient, userId: string): Promise<string> {
  await requireRole(supabase, userId, [...SUPPLIER_BILL_ROLES]);
  const { data, error } = await supabase.from("users").select("role").eq("id", userId).single();
  if (error || !data) throw new Error("Forbidden: User record not found");
  return String((data as { role?: string }).role ?? "");
}

async function assertPurchaseWriteRole(supabase: SupabaseClient, userId: string): Promise<void> {
  await requireRole(supabase, userId, ["purchase", "manager"]);
}

async function assertPurchaseBranchAccess(
  supabase: SupabaseClient,
  branchId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("purchase_user_can_access_branch", {
    p_branch_id: branchId,
  });
  if (error) {
    console.error("[purchase] Branch access check failed:", error.message);
    throw new Error("You do not have access to this branch.");
  }
  if (data !== true) throw new Error("You do not have access to this branch.");
}

function newFileUuid(): string {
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

type AllowedMime = "application/pdf" | "image/jpeg" | "image/png" | "image/webp";

const MIME_TO_EXT: Record<AllowedMime, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function resolveDeclaredMime(
  rawMime: string | null | undefined,
  fileName: string,
): AllowedMime | null {
  let mime = (rawMime ?? "").toLowerCase().split(";")[0].trim();
  if (mime === "image/jpg" || mime === "image/pjpeg") mime = "image/jpeg";

  if (!mime) {
    const ext = fileName.toLowerCase().split(".").pop() ?? "";
    if (ext === "pdf") mime = "application/pdf";
    else if (ext === "jpg" || ext === "jpeg") mime = "image/jpeg";
    else if (ext === "png") mime = "image/png";
    else if (ext === "webp") mime = "image/webp";
  }

  if (
    mime === "application/pdf" ||
    mime === "image/jpeg" ||
    mime === "image/png" ||
    mime === "image/webp"
  ) {
    return mime;
  }
  return null;
}

function startsWithBytes(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function detectMimeFromBytes(bytes: Uint8Array): AllowedMime | null {
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) return "image/webp";
  return null;
}

function decodeBase64(value: string): Uint8Array {
  const cleaned = value.includes(",") ? value.slice(value.indexOf(",") + 1) : value;
  const normalized = cleaned.replace(/\s+/g, "");
  if (
    normalized.length === 0 ||
    normalized.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)
  ) {
    throw new Error("The selected file could not be read. Please choose it again.");
  }
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Upload a supplier bill PDF/image into the private bucket and record the
 * supplier bill metadata in one server call. Stock is NEVER changed here.
 */
export const uploadPurchaseBillDocumentServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        poId: z.string().uuid(),
        supplierBillNumber: z.string().trim().min(1, "Supplier bill number is required").max(120),
        billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bill date must be YYYY-MM-DD"),
        billAmount: z
          .number()
          .finite()
          .positive("Bill amount must be greater than 0")
          .max(999999999999.99),
        remarks: z.string().max(1000).optional().nullable(),
        fileName: z.string().min(1).max(255),
        mimeType: z.string().max(128).optional().nullable(),
        contentBase64: z.string().min(1).max(12_000_000),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const userDb = supabase as unknown as SupabaseClient;
    await assertPurchaseRole(supabase, userId);

    const { data: poRow, error: poError } = await admin
      .from("purchase_orders")
      .select("id, branch_id, status, po_number")
      .eq("id", data.poId)
      .maybeSingle();

    if (poError) {
      console.error("[purchase] Could not load purchase order:", poError.message);
      throw new Error("Could not load the purchase order.");
    }
    const po = (poRow ?? null) as PoRef | null;
    if (!po) throw new Error("Purchase order not found.");
    if (po.status === "cancelled") {
      throw new Error("Supplier bills cannot be recorded for a cancelled purchase order.");
    }

    await assertPurchaseBranchAccess(supabase, po.branch_id);

    const declaredMime = resolveDeclaredMime(data.mimeType, data.fileName);
    if (!declaredMime) {
      throw new Error("Only PDF, JPG, PNG and WEBP bill documents are accepted.");
    }

    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(data.contentBase64);
    } catch (error) {
      throw new Error(errorText(error, "The selected file could not be read."));
    }

    if (bytes.byteLength === 0) throw new Error("The selected file is empty.");
    if (bytes.byteLength > MAX_BILL_DOCUMENT_BYTES) {
      throw new Error("Bill document must be 8 MB or smaller.");
    }

    const detectedMime = detectMimeFromBytes(bytes);
    if (!detectedMime) {
      throw new Error("The selected file is not a valid PDF or image document.");
    }
    if (detectedMime !== declaredMime) {
      throw new Error("The selected file content does not match its document type.");
    }

    const ext = MIME_TO_EXT[declaredMime];
    const path = `${po.branch_id}/${po.id}/${newFileUuid()}.${ext}`;

    const body = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;

    const { error: uploadError } = await admin.storage
      .from(SUPPLIER_BILL_BUCKET)
      .upload(path, body, {
        contentType: declaredMime,
        upsert: false,
        cacheControl: "3600",
      });

    if (uploadError) {
      console.error("[purchase] Could not store bill document:", uploadError.message);
      throw new Error("Could not upload the bill document. Please try again.");
    }

    const { data: recorded, error: rpcError } = await userDb.rpc("record_purchase_order_bill", {
      p_po_id: data.poId,
      p_supplier_bill_number: data.supplierBillNumber,
      p_bill_date: data.billDate,
      p_bill_amount: data.billAmount,
      p_document_path: path,
      p_remarks: data.remarks ?? null,
    });

    if (rpcError) {
      // Do not leave an unreferenced document behind if the bill was rejected.
      const { error: cleanupError } = await admin.storage.from(SUPPLIER_BILL_BUCKET).remove([path]);
      if (cleanupError) {
        console.error("[purchase] Could not clean up rejected bill upload:", cleanupError.message);
      }
      throw new Error(errorText(rpcError, "Could not record the supplier bill."));
    }

    const rawBill = (recorded && typeof recorded === "object" ? recorded : {}) as Record<
      string,
      unknown
    >;
    const billText = (value: unknown): string | null => (typeof value === "string" ? value : null);
    const billNumberValue = Number(rawBill.bill_amount);
    return {
      success: true,
      bill: {
        success: rawBill.success === true,
        bill_id: billText(rawBill.bill_id),
        bill_number: billText(rawBill.bill_number),
        po_id: billText(rawBill.po_id),
        supplier_bill_number: billText(rawBill.supplier_bill_number),
        bill_date: billText(rawBill.bill_date),
        bill_amount:
          rawBill.bill_amount !== null &&
          rawBill.bill_amount !== undefined &&
          Number.isFinite(billNumberValue)
            ? billNumberValue
            : null,
        document_path: billText(rawBill.document_path),
        message: billText(rawBill.message),
      },
      documentPath: path,
      fileName: data.fileName,
      mimeType: declaredMime,
      sizeBytes: bytes.byteLength,
    };
  });

/**
 * Upload the single order-level supplier bill for a multi-item purchase order.
 * Uses the dedicated multi-item RPC (never the legacy single-material RPC).
 * Stock is NEVER changed here.
 */
export const uploadPurchaseOrderBillServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        poId: z.string().uuid(),
        supplierBillNumber: z.string().trim().min(1, "Supplier bill number is required").max(120),
        billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bill date must be YYYY-MM-DD"),
        billAmount: z
          .number()
          .finite()
          .positive("Bill amount must be greater than 0")
          .max(999999999999.99),
        remarks: z.string().max(1000).optional().nullable(),
        fileName: z.string().min(1).max(255),
        mimeType: z.string().max(128).optional().nullable(),
        contentBase64: z.string().min(1).max(12_000_000),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const userDb = supabase as unknown as SupabaseClient;
    await assertPurchaseWriteRole(supabase, userId);

    const { data: poRow, error: poError } = await admin
      .from("purchase_orders")
      .select("id, branch_id, status, po_number, raw_material_id, stock_posted_at")
      .eq("id", data.poId)
      .maybeSingle();

    if (poError) {
      console.error("[purchase] Could not load purchase order:", poError.message);
      throw new Error("Could not load the purchase order.");
    }
    const po = (poRow ?? null) as PoRef | null;
    if (!po) throw new Error("Purchase order not found.");
    if (po.raw_material_id) {
      throw new Error("This purchase order uses the legacy single-material bill workflow.");
    }
    if (po.status === "cancelled") {
      throw new Error("Supplier bills cannot be recorded for a cancelled purchase order.");
    }
    if (po.stock_posted_at || po.status === "fully_received") {
      throw new Error("Stock has already been updated for this purchase order.");
    }

    await assertPurchaseBranchAccess(supabase, po.branch_id);

    const declaredMime = resolveDeclaredMime(data.mimeType, data.fileName);
    if (!declaredMime) {
      throw new Error("Only PDF, JPG, PNG and WEBP bill documents are accepted.");
    }

    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(data.contentBase64);
    } catch (error) {
      throw new Error(errorText(error, "The selected file could not be read."));
    }

    if (bytes.byteLength === 0) throw new Error("The selected file is empty.");
    if (bytes.byteLength > MAX_BILL_DOCUMENT_BYTES) {
      throw new Error("Bill document must be 8 MB or smaller.");
    }

    const detectedMime = detectMimeFromBytes(bytes);
    if (!detectedMime) {
      throw new Error("The selected file is not a valid PDF or image document.");
    }
    if (detectedMime !== declaredMime) {
      throw new Error("The selected file content does not match its document type.");
    }

    const ext = MIME_TO_EXT[declaredMime];
    const path = `${po.branch_id}/${po.id}/${newFileUuid()}.${ext}`;

    const body = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;

    const { error: uploadError } = await admin.storage
      .from(SUPPLIER_BILL_BUCKET)
      .upload(path, body, {
        contentType: declaredMime,
        upsert: false,
        cacheControl: "3600",
      });

    if (uploadError) {
      console.error("[purchase] Could not store bill document:", uploadError.message);
      throw new Error("Could not upload the bill document. Please try again.");
    }

    const { data: recorded, error: rpcError } = await userDb.rpc(
      "record_multi_item_purchase_order_bill",
      {
        p_po_id: data.poId,
        p_supplier_bill_number: data.supplierBillNumber,
        p_bill_date: data.billDate,
        p_bill_amount: data.billAmount,
        p_document_path: path,
        p_remarks: data.remarks ?? null,
      },
    );

    if (rpcError) {
      const { error: cleanupError } = await admin.storage.from(SUPPLIER_BILL_BUCKET).remove([path]);
      if (cleanupError) {
        console.error("[purchase] Could not clean up rejected bill upload:", cleanupError.message);
      }
      throw new Error(errorText(rpcError, "Could not record the supplier bill."));
    }

    const rawBill = (recorded && typeof recorded === "object" ? recorded : {}) as Record<
      string,
      unknown
    >;
    const billText = (value: unknown): string | null => (typeof value === "string" ? value : null);
    const billNumberValue = Number(rawBill.bill_amount);
    return {
      success: true,
      bill: {
        success: rawBill.success === true,
        bill_id: billText(rawBill.bill_id),
        bill_number: billText(rawBill.bill_number),
        po_id: billText(rawBill.po_id),
        supplier_bill_number: billText(rawBill.supplier_bill_number),
        bill_date: billText(rawBill.bill_date),
        bill_amount:
          rawBill.bill_amount !== null &&
          rawBill.bill_amount !== undefined &&
          Number.isFinite(billNumberValue)
            ? billNumberValue
            : null,
        document_path: billText(rawBill.document_path),
        message: billText(rawBill.message),
      },
      documentPath: path,
      fileName: data.fileName,
      mimeType: declaredMime,
      sizeBytes: bytes.byteLength,
    };
  });

function extractStoragePath(value: string): string {
  let raw = value.trim();
  if (/^https?:\/\//i.test(raw)) {
    let pathname: string;
    try {
      pathname = new URL(raw).pathname;
    } catch {
      throw new Error("Bill document path is invalid.");
    }
    const marker = "/supplier-invoices/";
    const idx = pathname.indexOf(marker);
    if (idx === -1) throw new Error("Bill document path is invalid.");
    try {
      raw = decodeURIComponent(pathname.slice(idx + marker.length));
    } catch {
      throw new Error("Bill document path is invalid.");
    }
  }

  raw = raw.replace(/^\/+/, "");
  // Object keys are stored relative to the bucket. New uploads use
  // `<branch_id>/<po_id>/<uuid>.<ext>`. Legacy uploads used
  // `supplier-invoices/<po_id>/<file>` as the key itself (including the
  // bucket-name prefix), so the prefix must be preserved, not stripped.
  if (!raw || raw.includes("..") || raw.includes("\\")) {
    throw new Error("Bill document path is invalid.");
  }
  return raw;
}

/**
 * Return a short-lived signed URL for a supplier bill document after checking
 * role, branch access and that the bill row exists. Works for both new
 * `<branch>/<po>/<file>` paths and legacy `<po>/<file>` storage paths.
 */
export const getSupplierBillDocumentUrlServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ billId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertPurchaseRole(supabase, userId);

    const { data: billRow, error: billError } = await admin
      .from("purchase_bills")
      .select("id, branch_id, purchase_order_id, invoice_document_url, supplier_invoice_number")
      .eq("id", data.billId)
      .maybeSingle();

    if (billError) {
      console.error("[purchase] Could not load purchase bill:", billError.message);
      throw new Error("Could not load the supplier bill.");
    }
    const bill = (billRow ?? null) as BillRef | null;
    if (!bill) throw new Error("Supplier bill not found.");

    await assertPurchaseBranchAccess(supabase, bill.branch_id);

    const storedDocument = (bill.invoice_document_url ?? "").trim();
    if (!storedDocument) throw new Error("No document is attached to this supplier bill.");

    const path = extractStoragePath(storedDocument);
    const { data: signed, error: signError } = await admin.storage
      .from(SUPPLIER_BILL_BUCKET)
      .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

    if (signError || !signed?.signedUrl) {
      console.error("[purchase] Could not create signed bill URL:", signError?.message);
      throw new Error("Could not create a secure link for this bill document.");
    }

    const fileName = path.split("/").pop() ?? "supplier-bill";

    return {
      signedUrl: signed.signedUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      fileName,
    };
  });
