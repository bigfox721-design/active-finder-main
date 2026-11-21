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
      let query = (supabase as any)
        .from("dispatches")
        .select("*");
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
      let query = (supabase as any)
        .from("stock_allocations")
        .select("*");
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
      const { data: sale, error: saleError } = await (supabase as any)
        .from("sales_entries")
        .select(
          "id, branch_id, product_id, finished_goods_id, customer_id, quantity, status, workflow_type",
        )
        .eq("id", input.sale_id)
        .single();
      if (saleError) throw saleError;
      if (!sale) throw new Error("Sale not found");

      const { data: dispatch, error } = await (supabase as any)
        .from("dispatches")
        .insert({
          branch_id: sale.branch_id,
          sale_id: input.sale_id,
          customer_id: input.customer_id ?? sale.customer_id ?? null,
          product_id: sale.product_id,
          finished_goods_id: input.finished_goods_id ?? sale.finished_goods_id ?? null,
          invoice_number: input.invoice_number ?? null,
          dispatch_quantity: input.quantity,
          dispatch_date: input.dispatch_date ?? new Date().toISOString().slice(0, 10),
          delivery_quantity: input.delivery_quantity ?? 0,
          verified_delivery_quantity: 0,
          verification_status: "pending",
          cancelled: false,
        })
        .select()
        .single();
      if (error) throw error;

      const validation = await (supabase as any).rpc("validate_dispatch_quantities", {
        p_sale_id: input.sale_id,
        p_dispatch_id: dispatch.id,
        p_delivered_qty: input.delivery_quantity ?? 0,
      });

      return { dispatch, validation };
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
      if (input.signed_triplicate_invoice_url) {
        const { error: updateError } = await (supabase as any)
          .from("dispatches")
          .update({
            signed_triplicate_invoice_url: input.signed_triplicate_invoice_url,
            verification_status: "verified",
          })
          .eq("id", input.dispatch_id);
        if (updateError) throw updateError;
      }

      const { data, error } = await (supabase as any).rpc("deduct_stock_on_verified_delivery", {
        p_dispatch_id: input.dispatch_id,
        p_idempotency_key: input.idempotency_key ?? null,
        p_actual_delivered_qty: input.actual_delivered_qty,
      });
      if (error) throw error;

      const result = (data ?? {}) as Record<string, any>;
      if (result.success === false) {
        throw new Error(result.error ?? "Delivery verification failed");
      }

      await (supabase as any)
        .from("dispatches")
        .update({
          delivery_quantity: input.actual_delivered_qty,
          verified_delivery_quantity: input.actual_delivered_qty,
        })
        .eq("id", input.dispatch_id);

      return result;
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
