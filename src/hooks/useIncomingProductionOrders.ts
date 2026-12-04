import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Product } from "@/lib/types";
import {
  INCOMING_PO_BUCKET,
  INCOMING_PO_MAX_BYTES,
  isPdfFile,
  sha256Hex,
  type IncomingCustomer,
  type IncomingOrder,
  type IncomingOrderAudit,
  type IncomingOrderDocument,
  type IncomingOrderItem,
  type IncomingSubProduct,
} from "@/lib/incoming-po";

const db = supabase as any;

export function useIncomingCustomers(branchId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-customers", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<IncomingCustomer[]> => {
      const { data, error } = await db
        .from("customers")
        .select("id, branch_id, name, status")
        .eq("branch_id", branchId)
        .order("name");
      if (error) throw error;
      return (data ?? []) as IncomingCustomer[];
    },
  });
}

export function useIncomingProducts(branchId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-products", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<Product[]> => {
      const { data, error } = await db
        .from("products")
        .select("*")
        .or(`branch_id.is.null,branch_id.eq.${branchId}`)
        .order("name");
      if (error) throw error;
      return (data ?? []) as Product[];
    },
  });
}

export function useIncomingSubProducts() {
  return useQuery({
    queryKey: ["sub_products"],
    queryFn: async (): Promise<IncomingSubProduct[]> => {
      const { data, error } = await db
        .from("sub_products")
        .select("id, product_id, name, code")
        .order("name");
      if (error) throw error;
      return (data ?? []) as IncomingSubProduct[];
    },
  });
}

export function useIncomingOrders(branchId: string | null, accountsOnly: boolean) {
  return useQuery({
    queryKey: ["incoming-po-orders", branchId, accountsOnly],
    enabled: !!branchId,
    queryFn: async (): Promise<IncomingOrder[]> => {
      let query = db
        .from("incoming_production_orders")
        .select("*")
        .eq("branch_id", branchId)
        .order("created_at", { ascending: false });
      if (accountsOnly) query = query.eq("status", "confirmed");
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as IncomingOrder[];
    },
  });
}

export function useIncomingOrder(orderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-order", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<IncomingOrder | null> => {
      const { data, error } = await db
        .from("incoming_production_orders")
        .select("*")
        .eq("id", orderId)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as IncomingOrder | null;
    },
  });
}

export function useIncomingOrderItems(orderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-items", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<IncomingOrderItem[]> => {
      const { data, error } = await db
        .from("incoming_production_order_items")
        .select("*")
        .eq("order_id", orderId)
        .order("line_no");
      if (error) throw error;
      return (data ?? []) as IncomingOrderItem[];
    },
  });
}

export type IncomingItemSummary = { order_id: string; quantity: number | null };

export function useIncomingItemSummary(branchId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-item-summary", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<IncomingItemSummary[]> => {
      const { data, error } = await db
        .from("incoming_production_order_items")
        .select("order_id, quantity")
        .eq("branch_id", branchId);
      if (error) throw error;
      return (data ?? []) as IncomingItemSummary[];
    },
  });
}

export function useIncomingOrderDocuments(orderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-documents", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<IncomingOrderDocument[]> => {
      const { data, error } = await db
        .from("incoming_production_order_documents")
        .select("*")
        .eq("order_id", orderId)
        .order("uploaded_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as IncomingOrderDocument[];
    },
  });
}

export function useIncomingOrderAudit(orderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-audit", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<IncomingOrderAudit[]> => {
      const { data, error } = await db
        .from("incoming_production_order_audit")
        .select("*")
        .eq("order_id", orderId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as IncomingOrderAudit[];
    },
  });
}

export function useIncomingRevisionChain(rootOrderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-revisions", rootOrderId],
    enabled: !!rootOrderId,
    queryFn: async (): Promise<IncomingOrder[]> => {
      const { data, error } = await db
        .from("incoming_production_orders")
        .select("*")
        .or(`id.eq.${rootOrderId},revision_of.eq.${rootOrderId}`)
        .order("revision_no", { ascending: true });
      if (error) throw error;
      return (data ?? []) as IncomingOrder[];
    },
  });
}

export function useIncomingSignedUrl(path: string | null) {
  return useQuery({
    queryKey: ["incoming-po-signed-url", path],
    enabled: !!path,
    // The signed URL is valid for 300s. Refresh before it expires so a viewer
    // left open keeps working and a range request cannot hit an expired token.
    staleTime: 4 * 60_000,
    refetchInterval: 4 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<string | null> => {
      if (!path) return null;
      const { data, error } = await supabase.storage
        .from(INCOMING_PO_BUCKET)
        .createSignedUrl(path, 300);
      if (error) throw error;
      return data?.signedUrl ?? null;
    },
  });
}

/**
 * Trusted server-side verification path for incoming customer Production Order
 * PDFs.
 *
 * Runs inside a TanStack Start server function (Cloudflare Workers runtime) with
 * the `requireSupabaseAuth` middleware. The object bytes are downloaded through
 * the server-only service-role client, checked for the `%PDF-` byte signature,
 * size-capped and SHA-256 hashed from the actual stored bytes; the result is then
 * recorded through the `mark_incoming_production_order_document_verification`
 * SECURITY DEFINER RPC. Nothing here runs in the browser and no service-role
 * credential is exposed to the client.
 */
export const verifyIncomingPoDocumentServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        orderId: z.string().uuid(),
        documentId: z.string().uuid().nullable().optional(),
        storagePath: z.string().min(1).max(512),
        expectedSha256: z.string().regex(/^[0-9a-f]{64}$/i),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const markVerification = async (
      documentId: string,
      outcome: string,
      sha256?: string | null,
      actorId?: string | null,
    ) => {
      const { error } = await (supabaseAdmin as any).rpc(
        "mark_incoming_production_order_document_verification",
        {
          p_document_id: documentId,
          p_outcome: outcome,
          p_sha256: sha256 ?? null,
          p_actor_id: actorId ?? null,
        },
      );
      if (error) throw new Error(error.message);
    };
    const { orderId, documentId, storagePath, expectedSha256 } = data;

    // Resolve the order through the user-scoped (RLS-enforced) client.
    const { data: order, error: orderError } = await (supabase as any)
      .from("incoming_production_orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (orderError) throw new Error(orderError.message);
    if (!order) throw new Error("Incoming production order not found");

    const branchId: string = order.branch_id;
    const rootId: string = order.revision_of ?? order.id;

    // The original PDF may live on this order or on the root order it revises.
    const { data: docs, error: docsError } = await (supabase as any)
      .from("incoming_production_order_documents")
      .select("*")
      .or(`order_id.eq.${orderId},order_id.eq.${rootId}`)
      .order("created_at", { ascending: false });
    if (docsError) throw new Error(docsError.message);

    const doc =
      (documentId ? (docs ?? []).find((d: any) => d.id === documentId) : null) ??
      (docs ?? []).find((d: any) => d.is_primary) ??
      null;

    if (!doc) throw new Error("No registered PDF document found for this order");

    if (doc.branch_id !== branchId) {
      throw new Error("The registered PDF does not belong to the order branch");
    }
    if (doc.storage_bucket !== INCOMING_PO_BUCKET) {
      throw new Error("The registered PDF is not in the incoming production orders bucket");
    }

    const parts = String(doc.storage_path ?? "").split("/");
    const UUID_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i;
    if (
      parts.length !== 3 ||
      parts[0] !== branchId ||
      parts[1] !== doc.order_id ||
      !UUID_FILE_RE.test(parts[2])
    ) {
      throw new Error("The registered PDF storage path is invalid");
    }
    if (storagePath !== doc.storage_path) {
      throw new Error("The requested storage path does not match the registered PDF");
    }
    if (String(expectedSha256).toLowerCase() !== String(doc.sha256 ?? "").toLowerCase()) {
      throw new Error("The client-supplied SHA-256 does not match the registered document hash");
    }

    // Trusted server-side byte verification: download through the server-only
    // service-role client, require the %PDF- byte signature, enforce the size
    // cap and compute SHA-256 from the actual stored bytes.
    const { data: download, error: downloadError } = await (supabaseAdmin as any).storage
      .from(INCOMING_PO_BUCKET)
      .download(doc.storage_path);
    if (downloadError) throw new Error(downloadError.message);
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    const byteLength = bytes.length;
    const isPdfSignature =
      byteLength >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d;
    if (!isPdfSignature) {
      await markVerification(doc.id, "failed", null, userId);
      throw new Error("The uploaded object is not a valid PDF (missing %PDF- byte signature)");
    }
    if (byteLength <= 0 || byteLength > INCOMING_PO_MAX_BYTES) {
      await markVerification(doc.id, "failed", null, userId);
      throw new Error("The uploaded PDF is missing or exceeds the 25 MB limit");
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const computedSha256 = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (computedSha256 !== String(doc.sha256 ?? "").toLowerCase()) {
      await markVerification(doc.id, "failed", null, userId);
      throw new Error("Server-side SHA-256 verification failed for the uploaded PDF");
    }
    if (Number(doc.size_bytes) !== byteLength) {
      await markVerification(doc.id, "failed", null, userId);
      throw new Error("The stored PDF size does not match the registered document size");
    }

    await markVerification(doc.id, "verified", computedSha256, userId);

    return {
      success: true,
      document_id: doc.id,
      verification_status: "verified",
      sha256: computedSha256,
      size_bytes: byteLength,
    };
  });

export function useVerifyIncomingPoDocument() {
  const verifyServer = useServerFn(verifyIncomingPoDocumentServer);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      documentId: string | null;
      storagePath: string;
      expectedSha256: string;
    }) => {
      const result = await verifyServer({
        data: {
          orderId: input.orderId,
          documentId: input.documentId,
          storagePath: input.storagePath,
          expectedSha256: input.expectedSha256,
        },
      });
      return result;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incoming-po-documents"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit"] });
    },
  });
}

type ItemPayload = {
  id?: string;
  raw_code?: string | null;
  raw_description?: string | null;
  raw_quantity?: number | null;
  raw_unit?: string | null;
  raw_rate?: number | null;
  raw_payload?: Record<string, any> | null;
  product_id?: string | null;
  sub_product_id?: string | null;
  match_status?: string;
  match_confidence?: number | null;
  quantity?: number | null;
  unit?: string | null;
  unit_price?: number | null;
  notes?: string | null;
};

export type CreateIncomingOrderInput = {
  branchId: string;
  customerId: string | null;
  customerNameRaw: string | null;
  poNumber: string | null;
  poDate: string | null;
  requiredDeliveryDate: string | null;
  notes: string | null;
  extractionStatus: string;
  extractionSource: string;
  extractionPayload: Record<string, any>;
  items: ItemPayload[];
};

export function useCreateIncomingOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateIncomingOrderInput): Promise<string> => {
      const { data, error } = await db.rpc("create_incoming_production_order", {
        p_branch_id: input.branchId,
        p_customer_id: input.customerId,
        p_customer_name_raw: input.customerNameRaw,
        p_po_number: input.poNumber,
        p_po_date: input.poDate,
        p_required_delivery_date: input.requiredDeliveryDate,
        p_notes: input.notes,
        p_extraction_status: input.extractionStatus,
        p_extraction_source: input.extractionSource,
        p_extraction_payload: input.extractionPayload,
        p_items: input.items,
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["incoming-po-orders"] }),
  });
}

export type UploadedPdf = {
  path: string;
  sha256: string;
  fileName: string;
  size: number;
};

export async function uploadIncomingPoPdf(
  branchId: string,
  orderId: string,
  file: File,
): Promise<UploadedPdf> {
  if (!isPdfFile(file)) {
    throw new Error("Only PDF files up to 25 MB are accepted");
  }
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const path = `${branchId}/${orderId}/${suffix}.pdf`;
  const { error } = await supabase.storage.from(INCOMING_PO_BUCKET).upload(path, file, {
    contentType: "application/pdf",
    cacheControl: "3600",
    upsert: false,
  });
  if (error) throw error;
  const sha256 = await sha256Hex(await file.arrayBuffer());
  return { path, sha256, fileName: file.name, size: file.size };
}

export function useRegisterIncomingDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      path: string;
      fileName: string;
      sha256: string;
    }): Promise<string> => {
      const { data, error } = await db.rpc("register_incoming_production_order_document", {
        p_order_id: input.orderId,
        p_storage_path: input.path,
        p_file_name: input.fileName,
        p_sha256: input.sha256,
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-documents", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit", variables.orderId] });
    },
  });
}

export function useReplaceIncomingDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      path: string;
      fileName: string;
      sha256: string;
    }) => {
      const { data, error } = await db.rpc("replace_incoming_production_order_document", {
        p_order_id: input.orderId,
        p_storage_path: input.path,
        p_file_name: input.fileName,
        p_sha256: input.sha256,
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-documents", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit", variables.orderId] });
    },
  });
}

export function useSaveIncomingDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      header: Record<string, any>;
      items: ItemPayload[];
    }) => {
      const { data, error } = await db.rpc("save_incoming_production_order_draft", {
        p_order_id: input.orderId,
        p_header: input.header,
        p_items: input.items,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-order", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-items", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit", variables.orderId] });
    },
  });
}

export function useConfirmIncomingOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("confirm_incoming_production_order", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, orderId) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-order", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-items", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-revisions"] });
    },
  });
}

export function useRejectIncomingOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("reject_incoming_production_order", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-order", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit", variables.orderId] });
    },
  });
}

export function useCreateIncomingRevision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string): Promise<string> => {
      const { data, error } = await db.rpc("create_incoming_production_order_revision", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-revisions"] });
    },
  });
}

export function useDeleteIncomingOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("delete_incoming_production_order", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, orderId) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-order", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-items", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-documents", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-audit", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-revisions"] });
    },
  });
}
