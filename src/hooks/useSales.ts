import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "./useBranch";
import { useAuth } from "./useAuth";
import { useCreateActivityLog } from "./useActivityLog";
import { todayISO } from "@/lib/format";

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
  status: string | null;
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
  workflow_type?: string;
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

export const useSales = (opts?: {
  date?: string;
  productId?: string;
  status?: string;
  limit?: number;
}) => {
  const { branchId } = useBranch();
  const { date, productId, status, limit = 100 } = opts ?? {};
  return useQuery({
    queryKey: ["sales", branchId, date, productId, status],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("sales_entries")
        .select("*, products!inner(name)")
        .order("sale_date", { ascending: false })
        .limit(limit);
      if (branchId) q = q.eq("branch_id", branchId);
      if (date) q = q.eq("sale_date", date);
      if (productId) q = q.eq("product_id", productId);
      if (status) q = q.eq("status", status);
      const { data, error } = await q;
      if (error) throw error;
      return data as (SaleEntry & { products: { name: string } })[];
    },
  });
};

export const useBillingQueue = () => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["billing_queue", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("billing_queue_view")
        .select("*")
        .eq("branch_id", branchId!)
        .order("available_qty", { ascending: false });
      if (error) throw error;
      return data as BillingQueueItem[];
    },
  });
};

export const useBillingBlocked = () => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["billing_blocked", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("billing_blocked_view")
        .select("*")
        .eq("branch_id", branchId!)
        .order("produced_at", { ascending: false });
      if (error) throw error;
      return data as BillingBlockedItem[];
    },
  });
};

export const useRecordSale = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const { user } = useAuth();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: {
      product_id: string;
      quantity: number;
      sale_date?: string;
      reference_no?: string;
      override_approved_by?: string;
    }) => {
      const { data, error } = await (supabase as any).rpc("record_sale", {
        p_product_id: input.product_id,
        p_quantity: input.quantity,
        p_branch_id: branchId!,
        p_sale_date: input.sale_date ?? todayISO(),
        p_reference_no: input.reference_no ?? null,
        p_override_approved_by: input.override_approved_by ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, input) => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
      const isOverride = !!input.override_approved_by;
      logActivity.mutate({
        action: isOverride ? "override_granted" : "target_set",
        description: isOverride
          ? `Sale recorded with manager override${input.reference_no ? ` (${input.reference_no})` : ""}`
          : `Sale recorded${input.reference_no ? `: ${input.reference_no}` : ""}`,
        branch_id: branchId ?? undefined,
      });
    },
  });
};

export const useRecordSaleApproved = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: {
      product_id: string;
      quantity: number;
      sale_date?: string;
      reference_no?: string;
      finished_goods_id?: string;
      unit_price?: number;
      tax_rate?: number;
      customer_name?: string;
    }) => {
      const { data, error } = await (supabase as any).rpc("record_sale_approved", {
        p_product_id: input.product_id,
        p_quantity: input.quantity,
        p_branch_id: branchId!,
        p_sale_date: input.sale_date ?? todayISO(),
        p_reference_no: input.reference_no ?? null,
        p_finished_goods_id: input.finished_goods_id ?? null,
        p_unit_price: input.unit_price ?? 0,
        p_tax_rate: input.tax_rate ?? 0,
        p_customer_name: input.customer_name ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data, input) => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["approved_stock_summary"] });
      qc.invalidateQueries({ queryKey: ["billing_queue"] });
      logActivity.mutate({
        action: "target_set",
        description: `Draft invoice created${input.reference_no ? `: ${input.reference_no}` : ""}`,
        branch_id: branchId ?? undefined,
      });
    },
  });
};

export const useConfirmInvoice = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: { sale_id: string }) => {
      const { data, error } = await (supabase as any).rpc("confirm_invoice", {
        p_sale_id: input.sale_id,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
      qc.invalidateQueries({ queryKey: ["approved_stock_summary"] });
      qc.invalidateQueries({ queryKey: ["billing_queue"] });
      logActivity.mutate({
        action: "target_set",
        description: "Invoice confirmed — approved stock deducted",
        branch_id: branchId ?? undefined,
      });
    },
  });
};

export const useCancelInvoice = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: { sale_id: string; cancel_reason?: string }) => {
      const { data, error } = await (supabase as any).rpc("cancel_invoice", {
        p_sale_id: input.sale_id,
        p_cancel_reason: input.cancel_reason ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
      qc.invalidateQueries({ queryKey: ["approved_stock_summary"] });
      qc.invalidateQueries({ queryKey: ["billing_queue"] });
      logActivity.mutate({
        action: "target_set",
        description: "Invoice cancelled — stock restored if confirmed",
        branch_id: branchId ?? undefined,
      });
    },
  });
};

export const useReverseSale = () => {
  const qc = useQueryClient();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: { sale_id: string; reason?: string }) => {
      const { data, error } = await (supabase as any).rpc("reverse_sale", {
        p_sale_id: input.sale_id,
        p_reason: input.reason ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
      logActivity.mutate({
        action: "transfer_complete",
        description: "Sale reversed — stock restored",
      });
    },
  });
};
