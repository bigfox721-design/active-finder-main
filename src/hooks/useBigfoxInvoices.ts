import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type {
  BigfoxInvoiceDocument,
  BigfoxInvoiceDocumentType,
  BigfoxInvoiceReceipt,
  BigfoxSalesOrderInvoice,
  BigfoxStockMovement,
  BigfoxWorkflowSetting,
} from "@/lib/bigfox-sales-order";
import { BIGFOX_SO_BUCKET } from "@/lib/bigfox-sales-order";

// The generated Database type does not include the BigFox workflow tables yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

// During a rolling deploy the old confirmation RPC would still deduct stock.
async function requireInvoicePosting() {
  const { error } = await db
    .from("bigfox_sales_order_stock_movements")
    .select("movement_kind")
    .limit(0);
  if (error?.code === "42703" || error?.code === "PGRST204") {
    throw new Error(
      "Invoice stock migration pending. Ask the administrator to apply 20261229000003 before saving.",
    );
  }
  if (error) throw error;
}

function invalidateInvoiceWorkflow(
  qc: ReturnType<typeof useQueryClient>,
  ids: { orderId?: string | null; invoiceId?: string | null },
) {
  qc.invalidateQueries({ queryKey: ["bfso-invoices"] });
  qc.invalidateQueries({ queryKey: ["bfso-invoice"] });
  qc.invalidateQueries({ queryKey: ["bfso-invoice-docs"] });
  qc.invalidateQueries({ queryKey: ["bfso-order-invoice-docs"] });
  qc.invalidateQueries({ queryKey: ["bfso-receipts"] });
  qc.invalidateQueries({ queryKey: ["bfso-stock-moves"] });
  qc.invalidateQueries({ queryKey: ["bfso-links"] });
  qc.invalidateQueries({ queryKey: ["bfso-lines"] });
  qc.invalidateQueries({ queryKey: ["bfso-order"] });
  qc.invalidateQueries({ queryKey: ["bfso-orders"] });
  qc.invalidateQueries({ queryKey: ["bfso-audit"] });
  // Triplicate/invoice changes drive the derived Incoming PO lifecycle.
  qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
  qc.invalidateQueries({ queryKey: ["incoming-po-order"] });
  qc.invalidateQueries({ queryKey: ["inventory"] });
  qc.invalidateQueries({ queryKey: ["inventory_logs"] });
  if (ids.orderId) {
    qc.invalidateQueries({ queryKey: ["bfso-invoices", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-order", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-links", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-lines", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-audit", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-order-invoice-docs", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-receipts", ids.orderId] });
    qc.invalidateQueries({ queryKey: ["bfso-stock-moves", ids.orderId] });
  }
  if (ids.invoiceId) {
    qc.invalidateQueries({ queryKey: ["bfso-invoice", ids.invoiceId] });
    qc.invalidateQueries({ queryKey: ["bfso-invoice-docs", ids.invoiceId] });
    qc.invalidateQueries({ queryKey: ["bfso-invoice-receipt", ids.invoiceId] });
    qc.invalidateQueries({ queryKey: ["bfso-invoice-stock-moves", ids.invoiceId] });
  }
}

export function useBigfoxOrderInvoices(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-invoices", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxSalesOrderInvoice[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoices")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxSalesOrderInvoice[];
    },
  });
}

export function useBigfoxInvoice(invoiceId: string | null) {
  return useQuery({
    queryKey: ["bfso-invoice", invoiceId],
    enabled: !!invoiceId,
    queryFn: async (): Promise<BigfoxSalesOrderInvoice | null> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoices")
        .select("*")
        .eq("id", invoiceId)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as BigfoxSalesOrderInvoice | null;
    },
  });
}

export function useBigfoxInvoiceDocuments(invoiceId: string | null) {
  return useQuery({
    queryKey: ["bfso-invoice-docs", invoiceId],
    enabled: !!invoiceId,
    queryFn: async (): Promise<BigfoxInvoiceDocument[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoice_documents")
        .select("*")
        .eq("invoice_id", invoiceId)
        .order("uploaded_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxInvoiceDocument[];
    },
  });
}

export function useBigfoxOrderInvoiceDocuments(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-order-invoice-docs", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxInvoiceDocument[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoice_documents")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("uploaded_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxInvoiceDocument[];
    },
  });
}

// Queries are newest first. Preserve individual receipts for the audit trail.
function summarizeReceipts(rows: BigfoxInvoiceReceipt[]) {
  const byInvoice = new Map<string, BigfoxInvoiceReceipt>();
  for (const row of rows) {
    const summary = byInvoice.get(row.invoice_id);
    if (summary) {
      summary.confirmed_qty += row.confirmed_qty;
      summary.history?.push(row);
    } else byInvoice.set(row.invoice_id, { ...row, history: [row] });
  }
  return Array.from(byInvoice.values());
}

export function useBigfoxOrderReceipts(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-receipts", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxInvoiceReceipt[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoice_receipts")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("confirmed_at", { ascending: false });
      if (error) throw error;
      return summarizeReceipts(data ?? []);
    },
  });
}

export function useBigfoxInvoiceReceipt(invoiceId: string | null) {
  return useQuery({
    queryKey: ["bfso-invoice-receipt", invoiceId],
    enabled: !!invoiceId,
    queryFn: async (): Promise<BigfoxInvoiceReceipt | null> => {
      const { data, error } = await db
        .from("bigfox_sales_order_invoice_receipts")
        .select("*")
        .eq("invoice_id", invoiceId)
        .order("confirmed_at", { ascending: false });
      if (error) throw error;
      return summarizeReceipts(data ?? [])[0] ?? null;
    },
  });
}

export function useBigfoxOrderStockMovements(orderId: string | null) {
  return useQuery({
    queryKey: ["bfso-stock-moves", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<BigfoxStockMovement[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_stock_movements")
        .select("*")
        .eq("sales_order_id", orderId)
        .order("transaction_date", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxStockMovement[];
    },
  });
}

export function useBigfoxInvoiceStockMovements(invoiceId: string | null) {
  return useQuery({
    queryKey: ["bfso-invoice-stock-moves", invoiceId],
    enabled: !!invoiceId,
    queryFn: async (): Promise<BigfoxStockMovement[]> => {
      const { data, error } = await db
        .from("bigfox_sales_order_stock_movements")
        .select("*")
        .eq("invoice_id", invoiceId)
        .order("transaction_date", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BigfoxStockMovement[];
    },
  });
}

export function useBigfoxEwayThreshold() {
  return useQuery({
    queryKey: ["bfso-eway-threshold"],
    staleTime: 60_000,
    queryFn: async (): Promise<number> => {
      const { data, error } = await db
        .from("bigfox_workflow_settings")
        .select("*")
        .eq("setting_key", "eway_bill_threshold")
        .maybeSingle();
      if (error) throw error;
      const setting = data as BigfoxWorkflowSetting | null;
      return Number(setting?.setting_value ?? 50000);
    },
  });
}

export function useCreateBigfoxInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      orderId: string;
      lineId: string;
      invoiceNumber: string;
      invoiceDate: string;
      qty: number;
      unitPrice: number;
      taxRate: number;
      notes: string | null;
      idempotencyKey: string;
    }) => {
      await requireInvoicePosting();
      const { data, error } = await db.rpc("create_bigfox_so_invoice", {
        p_order_id: input.orderId,
        p_line_id: input.lineId,
        p_invoice_number: input.invoiceNumber,
        p_invoice_date: input.invoiceDate,
        p_qty: input.qty,
        p_unit_price: input.unitPrice,
        p_tax_rate: input.taxRate,
        p_notes: input.notes,
        p_idempotency_key: input.idempotencyKey,
      });
      if (error) throw error;
      return data as {
        success: boolean;
        invoice_id: string;
        link_id: string;
        total_amount: number;
      };
    },
    onSuccess: (data, input) => {
      invalidateInvoiceWorkflow(qc, { orderId: input.orderId, invoiceId: data?.invoice_id });
    },
  });
}

export function useUpdateBigfoxInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      invoiceId: string;
      orderId: string;
      invoiceNumber: string;
      invoiceDate: string;
      qty: number;
      unitPrice: number;
      taxRate: number;
      notes: string | null;
    }) => {
      await requireInvoicePosting();
      const { data, error } = await db.rpc("update_bigfox_so_invoice", {
        p_invoice_id: input.invoiceId,
        p_invoice_number: input.invoiceNumber,
        p_invoice_date: input.invoiceDate,
        p_qty: input.qty,
        p_unit_price: input.unitPrice,
        p_tax_rate: input.taxRate,
        p_notes: input.notes,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, input) => {
      invalidateInvoiceWorkflow(qc, { orderId: input.orderId, invoiceId: input.invoiceId });
    },
  });
}

export function useCancelBigfoxInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { invoiceId: string; orderId: string; reason: string }) => {
      await requireInvoicePosting();
      const { data, error } = await db.rpc("cancel_bigfox_so_invoice_v2", {
        p_invoice_id: input.invoiceId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, input) => {
      invalidateInvoiceWorkflow(qc, { orderId: input.orderId, invoiceId: input.invoiceId });
    },
  });
}

export async function uploadBigfoxInvoicePdf(
  branchId: string,
  orderId: string,
  documentType: BigfoxInvoiceDocumentType,
  file: File,
): Promise<{ path: string; fileName: string; sha256: string; size: number }> {
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  // The storage policy requires exactly {branch}/{order}/{file}.pdf.
  const path = `${branchId}/${orderId}/${documentType}-${suffix}.pdf`;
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

export function useRegisterBigfoxInvoiceDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      invoiceId: string;
      orderId: string;
      documentType: BigfoxInvoiceDocumentType;
      path: string;
      fileName: string;
      sha256: string;
      size: number;
    }) => {
      const { data, error } = await db.rpc("register_bigfox_invoice_document", {
        p_invoice_id: input.invoiceId,
        p_document_type: input.documentType,
        p_storage_path: input.path,
        p_file_name: input.fileName,
        p_sha256: input.sha256,
        p_size_bytes: input.size,
      });
      if (error) throw error;
      return data as {
        document_id: string;
        version: number;
        document_type: BigfoxInvoiceDocumentType;
      };
    },
    onSuccess: (_data, input) => {
      invalidateInvoiceWorkflow(qc, { orderId: input.orderId, invoiceId: input.invoiceId });
    },
  });
}

export function useConfirmBigfoxTriplicateReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      invoiceId: string;
      orderId: string;
      documentId: string;
      receivedDate: string;
      receivedBy: string;
      confirmedQty: number;
      notes: string | null;
      idempotencyKey: string;
    }) => {
      await requireInvoicePosting();
      const { data, error } = await db.rpc("confirm_bigfox_invoice_triplicate_receipt", {
        p_invoice_id: input.invoiceId,
        p_document_id: input.documentId,
        p_received_date: input.receivedDate,
        p_confirmed_qty: input.confirmedQty,
        p_idempotency_key: input.idempotencyKey,
        p_received_by: input.receivedBy,
        p_notes: input.notes,
      });
      if (error) throw error;
      return data as {
        success: boolean;
        idempotent?: boolean;
        receipt_id: string;
        receipt_reference: string;
        confirmed_qty: number;
        received_date?: string;
        received_by_name?: string;
      };
    },
    onSuccess: (_data, input) => {
      invalidateInvoiceWorkflow(qc, { orderId: input.orderId, invoiceId: input.invoiceId });
    },
  });
}

export function useSetBigfoxEwayThreshold() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (value: number) => {
      const { data, error } = await db.rpc("set_bigfox_eway_threshold", { p_value: value });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bfso-eway-threshold"] });
    },
  });
}
