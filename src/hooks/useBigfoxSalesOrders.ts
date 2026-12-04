import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type {
  BigfoxSalesOrder,
  BigfoxSalesOrderAuditEvent,
  BigfoxSalesOrderDocument,
  BigfoxSalesOrderInvoiceLink,
  BigfoxSalesOrderLine,
} from "@/lib/bigfox-sales-order";
import { BIGFOX_SO_BUCKET } from "@/lib/bigfox-sales-order";

const db = supabase as any;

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
  return useQuery({
    queryKey: ["bfso-signed-url", path],
    enabled: !!path,
    staleTime: 4 * 60_000,
    refetchInterval: 4 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<string | null> => {
      if (!path) return null;
      const { data, error } = await supabase.storage
        .from(BIGFOX_SO_BUCKET)
        .createSignedUrl(path, 300);
      if (error) throw error;
      return data?.signedUrl ?? null;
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
      orderDate: string;
      notes: string | null;
      extractedPayload: Record<string, any> | null;
      lines: Array<Record<string, any>>;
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
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["bfso-orders", v.branchId] });
    },
  });
}

export function useUpdateBigfoxSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      header: Record<string, any>;
      lines: Array<Record<string, any>>;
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