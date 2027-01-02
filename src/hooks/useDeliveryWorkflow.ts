import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type DispatchRecord = {
  id: string;
  branch_id: string;
  sale_id: string;
  customer_id?: string | null;
  product_id: string;
  finished_goods_id?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  invoice_document_url?: string | null;
  eway_bill_applicable?: boolean | null;
  eway_bill_number?: string | null;
  eway_bill_document_url?: string | null;
  eway_bill_date?: string | null;
  dispatch_quantity: number;
  dispatch_date?: string | null;
  delivery_quantity: number;
  verified_delivery_quantity: number;
  signed_triplicate_invoice_url?: string | null;
  verification_status?: string | null;
  discrepancy_reason?: string | null;
  discrepancy_quantity?: number | null;
  discrepancy_authorized?: boolean | null;
  discrepancy_authorized_by?: string | null;
  discrepancy_authorized_at?: string | null;
  cancelled?: boolean | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  cancel_reason?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export const useDispatches = (opts?: { branch_id?: string; sale_id?: string }) => {
  return useQuery({
    queryKey: ["dispatches", opts?.branch_id ?? null, opts?.sale_id ?? null],
    enabled: !!(opts?.branch_id || opts?.sale_id),
    queryFn: async () => {
      let query = (supabase as any).from("dispatches").select("*");
      if (opts?.branch_id) query = query.eq("branch_id", opts.branch_id);
      if (opts?.sale_id) query = query.eq("sale_id", opts.sale_id);
      const { data, error } = await query.order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as DispatchRecord[];
    },
  });
};

export const useStockAllocations = (opts?: { branch_id?: string; sale_id?: string }) => {
  return useQuery({
    queryKey: ["stock_allocations", opts?.branch_id ?? null, opts?.sale_id ?? null],
    enabled: !!(opts?.branch_id || opts?.sale_id),
    queryFn: async () => {
      let query = (supabase as any).from("stock_allocations").select("*");
      if (opts?.branch_id) query = query.eq("branch_id", opts.branch_id);
      if (opts?.sale_id) query = query.eq("sale_id", opts.sale_id);
      const { data, error } = await query.order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
  });
};

export const useCreateDispatch = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      sale_id: string;
      quantity: number;
      delivery_quantity?: number;
      dispatch_date?: string;
      customer_id?: string | null;
      finished_goods_id?: string | null;
      invoice_number?: string | null;
    }) => {
      const { data, error } = await supabase.rpc("create_account_dispatch", {
        p_sale_id: input.sale_id,
        p_quantity: input.quantity,
        p_dispatch_date: input.dispatch_date ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dispatches"] });
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["stock_allocations"] });
      qc.invalidateQueries({ queryKey: ["billing_queue"] });
    },
  });
};

export const useVerifyDelivery = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      dispatch_id: string;
      idempotency_key?: string | null;
      actual_delivered_qty: number;
      signed_triplicate_invoice_url?: string | null;
    }) => {
      const { data, error } = await supabase.rpc("deduct_stock_on_verified_delivery", {
        p_dispatch_id: input.dispatch_id,
        p_actual_delivered_qty: input.actual_delivered_qty,
        p_idempotency_key: input.idempotency_key ?? null,
        p_signed_triplicate_invoice_url: input.signed_triplicate_invoice_url ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dispatches"] });
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["stock_allocations"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
    },
  });
};
