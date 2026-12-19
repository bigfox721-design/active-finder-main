import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { getBigfoxSoDocumentUrlServer } from "@/lib/bigfox.functions";
import type {
  BigfoxSalesOrder,
  BigfoxSalesOrderAuditEvent,
  BigfoxSalesOrderDocument,
  BigfoxSalesOrderInvoiceLink,
  BigfoxSalesOrderLine,
} from "@/lib/bigfox-sales-order";
import { BIGFOX_SO_BUCKET } from "@/lib/bigfox-sales-order";

// The generated Database type does not include the BigFox workflow tables yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** Loosely-typed RPC payload: the create/update RPCs accept arbitrary JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RpcPayload = Record<string, any>;

export function useBigfoxSalesOrders(branchId: string | null) {
  return useQuery({
    queryKey: ["bfso-orders", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<BigfoxSalesOrder[]> => {
      const { data, error } = await db
        .from("bigfox_sales_orders")
        .select("*")
        .eq("branch_id", branchId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxSalesOrder[];
    },
  });
}

export function useBigfoxSalesOrder(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-order", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxSalesOrder | null> => {
      const { data, error } = await db
        .from("bigfox_sales_orders")
        .select("*")
        .eq("id", orderId)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as BigfoxSalesOrder | null;
    },
  });
}

export function useBigfoxSalesOrderLines(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-lines", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxSalesOrderLine[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_lines")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as BigfoxSalesOrderLine[];
    },
  });
}

export function useBigfoxSalesOrderDocuments(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-docs", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxSalesOrderDocument[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_documents")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("uploaded_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxSalesOrderDocument[];
    },
  });
}

export function useBigfoxSalesOrderInvoiceLinks(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-links", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxSalesOrderInvoiceLink[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoice_links")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxSalesOrderInvoiceLink[];
    },
  });
}

export function useBigfoxSalesOrderAudit(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-audit", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxSalesOrderAuditEvent[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_audit_events")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxSalesOrderAuditEvent[];
    },
  });
}

export function useBigfoxSignedUrl(path: string | null) {
  const getSignedUrl = useServerFn(getBigfoxSoDocumentUrlServer);
  return useQuery({
    queryKey: ["bfso-signed-url", path],
    enabled: !!path,
    staleTime: 4 * 60_000,
    refetchInterval: 4 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<string | null> => {
      if (!path) return null;
      // Signed server-side: client-side signing fails because an unrelated
      // storage policy (incoming PO) references a table the caller cannot read.
      const result = await getSignedUrl({
        data: { bucket: BIGFOX_SO_BUCKET, path },
      });
      return result?.signedUrl ?? null;
    },
  });
}

export function useCreateBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      branchId: string;
      customerId: string | null;
      customerName: string | null;
      customerGstin: string | null;
      soNumber: string;
      customerPoNumber?: string | null;
      orderDate: string;
      notes: string | null;
      extractedPayload: RpcPayload | null;
      lines: Array<RpcPayload>;
    }) => {
      const { data, error } = await db.rpc("create_bigfox_sales_order", {
        p_branch_id: input.branchId,
        p_customer_id: input.customerId,
        p_customer_name: input.customerName,
        p_customer_gstin: input.customerGstin,
        p_so_number: input.soNumber,
        p_order_date: input.orderDate,
        p_notes: input.notes,
        p_extracted_payload: input.extractedPayload,
        p_lines: input.lines,
      });
      if (error) throw error;

      // The customer PO reference (and therefore the Incoming PO link) is set
      // through its own RPC because create_bigfox_sales_order predates it.
      const orderId = (data as { sales_order_id?: string } | null)?.sales_order_id;
      let referenceError: string | null = null;
      if (orderId && input.customerPoNumber) {
        const { error: referenceRpcError } = await db.rpc("set_bigfox_sales_order_po_reference", {
          p_order_id: orderId,
          p_reference: input.customerPoNumber,
        });
        // The order already exists at this point, so a failed reference must
        // not fail the whole create — surface it to the caller instead.
        referenceError = referenceRpcError?.message ?? null;
      }

      return {
        ...(data as Record<string, unknown>),
        po_reference_error: referenceError,
      } as { sales_order_id?: string; po_reference_error: string | null };
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-orders", v.branchId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
    },
  });
}

/** Set or change the customer's PO number and re-resolve the Incoming PO link. */
export function useSetBigfoxSalesOrderPoReference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; reference: string | null }) => {
      const { data, error } = await db.rpc("set_bigfox_sales_order_po_reference", {
        p_order_id: input.orderId,
        p_reference: input.reference ?? "",
      });
      if (error) throw error;
      return data as {
        sales_order_id: string;
        customer_po_number: string | null;
        incoming_order_id: string | null;
        linked: boolean;
      };
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order"] });
    },
  });
}

/** Manager-only: reopen a sent order so its Incoming PO returns to Draft. */
export function useReopenBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("reopen_bigfox_sales_order", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
    },
  });
}

export function useUpdateBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      header: RpcPayload;
      lines: Array<RpcPayload>;
    }) => {
      const { data, error } = await db.rpc("update_bigfox_sales_order", {
        p_order_id: input.orderId,
        p_header: input.header,
        p_lines: input.lines,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-lines", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
    },
  });
}

export function useConfirmBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("confirm_bigfox_sales_order", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, orderId) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", orderId] });
    },
  });
}

export function useCancelBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("cancel_bigfox_sales_order", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
    },
  });
}

export function useRequestBigfoxSalesOrderCancellation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("request_bigfox_sales_order_cancellation", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
    },
  });
}

export function useCancelBigfoxSalesOrderDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("cancel_bigfox_sales_order_draft", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
    },
  });
}

export function useApproveBigfoxSalesOrderCancellation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string }) => {
      const { data, error } = await db.rpc("approve_bigfox_sales_order_cancellation", {
        p_order_id: input.orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
    },
  });
}

export function useRejectBigfoxSalesOrderCancellation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string }) => {
      const { data, error } = await db.rpc("reject_bigfox_sales_order_cancellation", {
        p_order_id: input.orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
    },
  });
}

export function useRecordBigfoxSoInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      lineId: string;
      qty: number;
      invoiceNumber: string | null;
      idempotencyKey: string;
    }) => {
      const { data, error } = await db.rpc("record_bigfox_so_invoice", {
        p_line_id: input.lineId,
        p_qty: input.qty,
        p_invoice_number: input.invoiceNumber,
        p_idempotency_key: input.idempotencyKey,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bfso-links"] });
      qc.invalidateQueries({ queryKey: ["bfso-lines"] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
    },
  });
}

export function useCancelBigfoxSoInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { linkId: string; reason: string }) => {
      const { data, error } = await db.rpc("cancel_bigfox_so_invoice", {
        p_link_id: input.linkId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bfso-links"] });
      qc.invalidateQueries({ queryKey: ["bfso-lines"] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
    },
  });
}

export function usePartiallyDispatchBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("partially_dispatch_bigfox_sales_order", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, orderId) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", orderId] });
    },
  });
}

export function useDispatchBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("dispatch_bigfox_sales_order", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, orderId) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", orderId] });
    },
  });
}

export function useRecordTriplicateReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      lineId: string;
      receivedQty: number;
      eWayBillNumber: string | null;
    }) => {
      const { data, error } = await db.rpc("record_triplicate_receipt", {
        p_order_id: input.orderId,
        p_line_id: input.lineId,
        p_received_qty: input.receivedQty,
        p_eway_bill_number: input.eWayBillNumber ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-lines"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
    },
  });
}

export function useRecordPartiallyDelivered() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { orderId: string; lineId: string; deliveredQty: number }) => {
      const { data, error } = await db.rpc("record_partially_delivered", {
        p_order_id: input.orderId,
        p_line_id: input.lineId,
        p_delivered_qty: input.deliveredQty,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", v.orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-lines"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", v.orderId] });
    },
  });
}

export function useMarkDelivered() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("mark_bigfox_sales_order_delivered", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, orderId) => {
      qc.invalidateQueries({ queryKey: ["bfso-order", orderId] });
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-lines"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit", orderId] });
    },
  });
}

export function useUploadInvoiceCopy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      branchId: string;
      orderId: string;
      lineId: string;
      copyType: "original" | "duplicate" | "triplicate";
      file: File;
    }) => {
      // Upload PDF to storage
      const suffix =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const path = `${input.branchId}/${input.orderId}/${suffix}-${input.copyType}.pdf`;
      const { error } = await supabase.storage
        .from("bigfox-sales-orders")
        .upload(path, input.file, {
          contentType: "application/pdf",
          cacheControl: "3600",
          upsert: false,
        });
      if (error) throw error;
      const buf = await input.file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      const sha256 = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      // Register the document via the SECURITY DEFINER RPC
      const { data: rpcData, dbError } = await db.rpc("register_bigfox_so_document", {
        p_order_id: input.orderId,
        p_storage_path: path,
        p_file_name: input.file.name,
        p_sha256: sha256,
        p_size_bytes: input.file.size,
      });
      if (dbError) throw dbError;
      return { path, sha256, size: input.file.size, fileName: input.file.name };
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-docs", v.orderId] });
    },
  });
}

export function useRecordEWayBill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { linkId: string; eWayBillNumber: string }) => {
      const { data, error } = await db.rpc("record_eway_bill", {
        p_link_id: input.linkId,
        p_eway_bill_number: input.eWayBillNumber,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-links"] });
    },
  });
}

export function useCreateBigfoxSalesOrderRevision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await db.rpc("create_bigfox_sales_order_revision", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bfso-orders"] });
      qc.invalidateQueries({ queryKey: ["bfso-order"] });
      qc.invalidateQueries({ queryKey: ["bfso-lines"] });
      qc.invalidateQueries({ queryKey: ["bfso-audit"] });
    },
  });
}

export async function uploadBigfoxSoPdf(
  branchId: string,
  orderId: string,
  file: File,
): Promise<{ path: string; fileName: string; sha256: string; size: number }> {
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const path = `${branchId}/${orderId}/${suffix}.pdf`;
  const { error } = await supabase.storage.from(BIGFOX_SO_BUCKET).upload(path, file, {
    contentType: "application/pdf",
    cacheControl: "3600",
    upsert: false,
  });
  if (error) throw error;
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const sha256 = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { path, fileName: file.name, sha256, size: file.size };
}

export function useRegisterBigfoxSoDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      branchId: string;
      path: string;
      fileName: string;
      sha256: string;
      size: number;
    }) => {
      // Documents are registered through a validated SECURITY DEFINER RPC.
      // Direct table inserts are not permitted (read-only RLS + SELECT grant).
      const { data, error } = await db.rpc("register_bigfox_so_document", {
        p_order_id: input.orderId,
        p_storage_path: input.path,
        p_file_name: input.fileName,
        p_sha256: input.sha256,
        p_size_bytes: input.size,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-docs", v.orderId] });
    },
  });
}
