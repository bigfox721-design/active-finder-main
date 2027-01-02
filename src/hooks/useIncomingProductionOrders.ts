import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import {
  isPdfFile,
  type IncomingCustomer,
  type IncomingOrder,
  type IncomingOrderItem,
  type IncomingSubProduct,
} from "@/lib/incoming-po";
import {
  INCOMING_PO_DOCUMENT_COLUMNS,
  INCOMING_PO_ORDER_BASE_COLUMNS,
  INCOMING_PO_ORDER_COLUMNS,
  isMissingColumnError,
  toIncomingPoSafeDocument,
  type IncomingPoPdfView,
  type IncomingPoSafeDocument,
} from "@/lib/incoming-po-workflow";
import {
  createIncomingCustomerServer,
  deleteIncomingPoDocumentServer,
  deleteIncomingPoOrderServer,
  getIncomingPoDocumentUrlServer,
  registerIncomingPoDocumentServer,
  requestIncomingPoUploadServer,
} from "@/lib/incoming-po.functions";

// Draft Incoming PO tables are not in the generated Database type, so queries
// use the loosely-typed client shape. Only safe columns are selected below.
const db = supabase as unknown as SupabaseClient;

export function useIncomingCustomers(branchId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-customers", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<IncomingCustomer[]> => {
      const { data, error } = await db
        .from("customers")
        .select("id, branch_id, name, status, gst_number")
        .eq("branch_id", branchId)
        .order("name");
      if (error) throw error;
      return (data ?? []) as IncomingCustomer[];
    },
  });
}

export function useCreateIncomingCustomer() {
  const createCustomer = useServerFn(createIncomingCustomerServer);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => createCustomer({ data: { name } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incoming-po-customers"] });
    },
  });
}

export function useIncomingCatalog(branchId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-products", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<{products: {id: string; name: string}[]; subProducts: IncomingSubProduct[]}> => {
      const { data, error } = await db.rpc("get_incoming_po_catalog", {p_branch_id: branchId});
      if (error) throw error;
      return data;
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

/**
 * Run an Incoming PO order query with the lifecycle columns first, then retry
 * with the base columns when the database has not applied the lifecycle
 * migration yet. This keeps pre-existing orders visible instead of failing the
 * whole list/detail request with `column ... sent_at does not exist`.
 */
async function selectIncomingOrdersWithFallback<T>(
  run: (columns: string) => PromiseLike<{
    data: T | null;
    error: { code?: string | null; message?: string | null } | null;
  }>,
): Promise<T | null> {
  const primary = await run(INCOMING_PO_ORDER_COLUMNS);
  if (!primary.error) return primary.data;
  if (!isMissingColumnError(primary.error)) throw primary.error;
  const fallback = await run(INCOMING_PO_ORDER_BASE_COLUMNS);
  if (fallback.error) throw fallback.error;
  return fallback.data;
}

export function useIncomingOrders(branchId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-orders", branchId],
    enabled: !!branchId,
    queryFn: async (): Promise<IncomingOrder[]> => {
      const data = await selectIncomingOrdersWithFallback<IncomingOrder[]>((columns) =>
        db
          .from("incoming_production_orders")
          .select(columns)
          .eq("branch_id", branchId)
          .order("created_at", { ascending: false })
          .overrideTypes<IncomingOrder[], { merge: false }>(),
      );
      return data ?? [];
    },
  });
}

export function useIncomingOrder(orderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-order", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<IncomingOrder | null> => {
      const data = await selectIncomingOrdersWithFallback<IncomingOrder | null>((columns) =>
        db
          .from("incoming_production_orders")
          .select(columns)
          .eq("id", orderId)
          .maybeSingle()
          .overrideTypes<IncomingOrder, { merge: false }>(),
      );
      return data ?? null;
    },
  });
}

export function useIncomingOrderLines(orderId: string) {
  return useQuery({
    queryKey: ["incoming-po-lines",orderId],
    queryFn: async () => {
      const {data,error} = await db.from("incoming_production_order_items")
        .select("id, line_no, raw_description, product_id, sub_product_id, quantity, unit, unit_price, notes")
        .eq("order_id", orderId).order("line_no");
      if(error) throw error;
      return data as IncomingOrderItem[];
    },
  });
}

export function useIncomingHistory(orderId: string) {
  return useQuery({
    queryKey: ["incoming-po-history", orderId],
    queryFn: async () => {
      const {data,error} = await db.from("incoming_production_order_audit")
        .select("id, action, actor_role, created_at, reason").eq("order_id",orderId)
        .order("created_at",{ascending:false});
      if(error) throw error;
      return data as {id:string;action:string;actor_role:string;created_at:string;reason:string|null}[];
    },
  });
}

export function useIncomingLifecycle(order: IncomingOrder) {
  const cache=useQueryClient();
  return useMutation({
    mutationFn: async (input: {action:"edit"; header:object; items:object[]} | {action:"reject"; reason:string} | {action:"revise"}) => {
      const name = input.action==="edit" ? "save_incoming_production_order_draft" :
        input.action==="reject" ? "reject_incoming_production_order" : "create_incoming_production_order_revision";
      const params = input.action==="edit" ? {p_header:input.header,p_items:input.items} :
        input.action==="reject" ? {p_reason:input.reason} : {};
      const {data,error} = await db.rpc(name,{p_order_id:order.id,p_expected_edit_count:order.edit_count,...params});
      if(error) throw new Error(error.message);
      return input.action==="revise" ? String(data) : null;
    },
    onSettled: async () => {
      await Promise.all(["incoming-po-orders","incoming-po-order","incoming-po-lines","incoming-po-history"]
        .map(key=>cache.invalidateQueries({queryKey:[key]})));
    },
  });
}

export function useIncomingOrderDocuments(orderId: string | null) {
  return useQuery({
    queryKey: ["incoming-po-documents", orderId],
    enabled: !!orderId,
    queryFn: async (): Promise<IncomingPoSafeDocument[]> => {
      const { data, error } = await db
        .from("incoming_production_order_documents")
        .select(INCOMING_PO_DOCUMENT_COLUMNS)
        .eq("status", "active")
        .eq("order_id", orderId)
        .order("is_primary", { ascending: false })
        .order("uploaded_at", { ascending: false });
      if (error) throw error;
      return ((data ?? []) as unknown as Record<string, unknown>[]).map(toIncomingPoSafeDocument);
    },
  });
}

/** Batch PDF summaries for the list page. Same safe columns as the detail page. */
export function useIncomingDocumentsForOrders(orderIds: string[]) {
  const sortedIds = [...orderIds].sort();
  return useQuery({
    queryKey: ["incoming-po-documents-batch", sortedIds.join(",")],
    enabled: sortedIds.length > 0,
    queryFn: async (): Promise<IncomingPoSafeDocument[]> => {
      const { data, error } = await db
        .from("incoming_production_order_documents")
        .select(INCOMING_PO_DOCUMENT_COLUMNS)
        .eq("status", "active")
        .in("order_id", sortedIds)
        .order("is_primary", { ascending: false })
        .order("uploaded_at", { ascending: false });
      if (error) throw error;
      return ((data ?? []) as unknown as Record<string, unknown>[]).map(toIncomingPoSafeDocument);
    },
  });
}

export type CreateIncomingOrderInput = {
  branchId: string;
  customerId: string;
  poNumber: string | null;
  poDate: string | null;
  requiredDeliveryDate: string | null;
};

export function useCreateIncomingOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateIncomingOrderInput): Promise<string> => {
      const { data, error } = await db.rpc("create_incoming_production_order", {
        p_branch_id: input.branchId,
        p_customer_id: input.customerId,
        p_customer_name_raw: null,
        p_po_number: input.poNumber,
        p_po_date: input.poDate,
        p_required_delivery_date: input.requiredDeliveryDate,
        p_notes: null,
        p_items: [],
        p_extraction_status: "manual",
        p_extraction_source: "manual",
        p_extraction_payload: {},
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["incoming-po-orders"] }),
  });
}

/**
 * Browser-side half of the signed-upload flow: request a server-generated path
 * and token, upload directly to Storage, then ask the server to verify the
 * stored bytes and register the document. No service-role key or permanent
 * storage credential ever reaches the browser.
 */
export function useUploadIncomingPoDocument() {
  const requestUpload = useServerFn(requestIncomingPoUploadServer);
  const registerDocument = useServerFn(registerIncomingPoDocumentServer);
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (input: { orderId: string; file: File; expectedDocumentId?: string | null }) => {
      if (!isPdfFile(input.file)) {
        throw new Error("Only PDF files up to 25 MB are accepted.");
      }

      const ticket = await requestUpload({
        data: {
          orderId: input.orderId,
          fileName: input.file.name,
          sizeBytes: input.file.size,
          mimeType: input.file.type || "application/pdf",
          expectedDocumentId: input.expectedDocumentId ?? null,
        },
      });

      const { error: uploadError } = await supabase.storage
        .from(ticket.bucket)
        .uploadToSignedUrl(ticket.path, ticket.token, input.file, {
          contentType: "application/pdf",
          cacheControl: "3600",
          upsert: false,
        });
      if (uploadError) throw new Error(uploadError.message);

      return registerDocument({
        data: {
          orderId: input.orderId,
          path: ticket.path,
          fileName: input.file.name,
        },
      });
    },
    onSuccess: (_result, variables) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-documents", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-documents-batch"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-document-url"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
    },
  });
}

export function useDeleteIncomingPoDocument() {
  const deleteDocument = useServerFn(deleteIncomingPoDocumentServer);
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (input: { orderId: string; documentId: string }) =>
      deleteDocument({ data: input }),
    onSettled: (_result, _error, variables) => {
      qc.invalidateQueries({ queryKey: ["incoming-po-documents", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-documents-batch"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-document-url"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
    },
  });
}

export function useDeleteIncomingPoOrder() {
  const deleteOrder = useServerFn(deleteIncomingPoOrderServer);
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (input: {order: IncomingOrder; documentId: string | null}) =>
      deleteOrder({ data: {orderId: input.order.id, editCount: input.order.edit_count,
        status: input.order.status, documentId: input.documentId} }),
    onSettled: (_result, _error, {order}) => {
      const orderId = order.id;
      qc.invalidateQueries({ queryKey: ["incoming-po-orders"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-order", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-documents", orderId] });
      qc.invalidateQueries({ queryKey: ["incoming-po-documents-batch"] });
      qc.invalidateQueries({ queryKey: ["incoming-po-document-url"] });
    },
  });
}

export function useIncomingPoDocumentUrl(orderId: string, documentId: string | null) {
  const getUrl = useServerFn(getIncomingPoDocumentUrlServer);
  return useQuery({
    queryKey: ["incoming-po-document-url", orderId, documentId],
    enabled: !!documentId,
    staleTime: 4 * 60_000,
    refetchInterval: 4 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<(IncomingPoPdfView & { pdf?: Blob }) | null> => {
      if (!documentId) return null;
      const view = await getUrl({ data: { orderId, documentId } });
      const prefix = "/api/files/incoming-read/";
      if (!view.signedUrl.startsWith(prefix)) return view;
      const { data, error } = await supabase.storage
        .from("incoming-production-orders")
        .download(view.signedUrl.slice(prefix.length));
      if (error) throw error;
      return { ...view, signedUrl: "", pdf: data };
    },
  });
}
