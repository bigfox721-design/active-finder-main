import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "./useBranch";
import { useCreateActivityLog } from "./useActivityLog";
import { fmtTime12 } from "@/lib/format";

export type ProductionUpdate = {
  id: string;
  branch_id: string | null;
  product_id: string;
  entry_date: string;
  update_time: string;
  quantity: number;
  notes: string | null;
  created_by: string | null;
  created_at: string;
};

// Sub-products are stored in production_entries.product_id too; a mirrored
// products row is created on demand so FK constraints hold (same behaviour
// as useUpsertEntry in useProduction.ts).
const ensureProductExists = async (productId: string, branchId: string | null) => {
  const { data: prodExists } = await supabase
    .from("products")
    .select("id")
    .eq("id", productId)
    .maybeSingle();
  if (prodExists) return;
  const { data: sub } = await supabase
    .from("sub_products")
    .select("id, name, code, product_id, product:products(branch_id, unit)")
    .eq("id", productId)
    .maybeSingle();
  if (sub) {
    await supabase.from("products").insert({
      id: sub.id,
      name: sub.name,
      code: sub.code ?? null,
      branch_id: (sub as any).product?.branch_id ?? branchId,
      unit: (sub as any).product?.unit ?? "pcs",
      active: false,
    } as any);
  }
};

export const useProductionUpdates = (entryDate: string) => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["production_updates", branchId, entryDate],
    enabled: !!branchId && !!entryDate,
    queryFn: async () => {
      let q = (supabase as any)
        .from("production_updates")
        .select("*")
        .eq("entry_date", entryDate)
        .order("update_time", { ascending: true });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as ProductionUpdate[];
    },
  });
};

const assertValid = (update_time: string, quantity: number) => {
  if (!update_time) throw new Error("Time is required.");
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(quantity)) {
    throw new Error("Production quantity must be a whole number greater than 0.");
  }
  if (quantity > 1_000_000) throw new Error("Production quantity must be 1,000,000 or less.");
};

export const useAddProductionUpdate = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: {
      product_id: string;
      entry_date: string;
      update_time: string;
      quantity: number;
      notes?: string | null;
    }) => {
      assertValid(input.update_time, input.quantity);
      if (!input.product_id) throw new Error("Select a product context first.");
      if (!input.entry_date) throw new Error("Entry date is required.");

      await ensureProductExists(input.product_id, branchId);

      const { data: dup } = await (supabase as any)
        .from("production_updates")
        .select("id")
        .eq("product_id", input.product_id)
        .eq("entry_date", input.entry_date)
        .eq("update_time", input.update_time)
        .maybeSingle();
      if (dup) {
        throw new Error(
          `An update already exists at ${fmtTime12(input.update_time)} for this product/date.`,
        );
      }

      const user = (await supabase.auth.getUser()).data.user;
      const { error } = await (supabase as any).from("production_updates").insert({
        product_id: input.product_id,
        entry_date: input.entry_date,
        update_time: input.update_time,
        quantity: input.quantity,
        notes: input.notes?.trim() || null,
        branch_id: branchId,
        created_by: user?.id ?? null,
      });
      if (error) {
        if (error.code === "23505") {
          throw new Error(
            `An update already exists at ${fmtTime12(input.update_time)} for this product/date.`,
          );
        }
        throw new Error(error.message);
      }

      logActivity.mutate({
        branch_id: branchId ?? undefined,
        product_id: input.product_id,
        action: "production_update_added",
        description: `Production update added for ${input.entry_date} at ${fmtTime12(input.update_time)}: +${input.quantity} units`,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["production_updates"] });
      // Carry-forward derives completed production from updates — recalc
      // downstream shortfall/carry-forward after add/edit/delete (§21).
      qc.invalidateQueries({ queryKey: ["carry_forward_updates"] });
    },
  });
};

export const useUpdateProductionUpdate = () => {
  const qc = useQueryClient();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      product_id: string;
      entry_date: string;
      update_time: string;
      quantity: number;
      notes?: string | null;
    }) => {
      assertValid(input.update_time, input.quantity);

      const { data: dup } = await (supabase as any)
        .from("production_updates")
        .select("id")
        .eq("product_id", input.product_id)
        .eq("entry_date", input.entry_date)
        .eq("update_time", input.update_time)
        .neq("id", input.id)
        .maybeSingle();
      if (dup) {
        throw new Error(
          `An update already exists at ${fmtTime12(input.update_time)} for this product/date.`,
        );
      }

      const { error } = await (supabase as any)
        .from("production_updates")
        .update({
          update_time: input.update_time,
          quantity: input.quantity,
          notes: input.notes?.trim() || null,
        })
        .eq("id", input.id);
      if (error) {
        if (error.code === "23505") {
          throw new Error(
            `An update already exists at ${fmtTime12(input.update_time)} for this product/date.`,
          );
        }
        throw new Error(error.message);
      }

      logActivity.mutate({
        product_id: input.product_id,
        action: "production_update_updated",
        description: `Production update edited for ${input.entry_date} at ${fmtTime12(input.update_time)}: ${input.quantity} units`,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["production_updates"] });
      // Carry-forward derives completed production from updates — recalc
      // downstream shortfall/carry-forward after add/edit/delete (§21).
      qc.invalidateQueries({ queryKey: ["carry_forward_updates"] });
    },
  });
};

export const useDeleteProductionUpdate = () => {
  const qc = useQueryClient();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      product_id: string;
      entry_date: string;
      quantity: number;
    }) => {
      const { error } = await (supabase as any)
        .from("production_updates")
        .delete()
        .eq("id", input.id);
      if (error) throw new Error(error.message);

      logActivity.mutate({
        product_id: input.product_id,
        action: "production_update_deleted",
        description: `Production update deleted for ${input.entry_date}: -${input.quantity} units`,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["production_updates"] });
      // Carry-forward derives completed production from updates — recalc
      // downstream shortfall/carry-forward after add/edit/delete (§21).
      qc.invalidateQueries({ queryKey: ["carry_forward_updates"] });
    },
  });
};
