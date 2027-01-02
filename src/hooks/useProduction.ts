import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Product, ProductionEntry } from "@/lib/types";
import { todayISO } from "@/lib/format";
import { useBranch } from "./useBranch";
import { useCreateActivityLog } from "./useActivityLog";
import type { Tables } from "@/integrations/supabase/types";
import type { SupabaseClient } from "@supabase/supabase-js";

// The MySQL notification fields are missing from the legacy generated type.
const notifications = (supabase as SupabaseClient).from("notifications");

export const useProducts = () => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["products", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = supabase.from("products").select("*").eq("active", true).order("name");
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });
};

export const useEntries = (opts?: { from?: string; to?: string }) => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["entries", branchId, opts?.from, opts?.to],
    enabled: !!branchId,
    queryFn: async () => {
      let q = supabase
        .from("production_entries")
        .select("*, product:products(*)")
        .order("entry_date", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      if (opts?.from) q = q.gte("entry_date", opts.from);
      if (opts?.to) q = q.lte("entry_date", opts.to);
      const { data, error } = await q;
      if (error) throw error;
      return data as (ProductionEntry & { product: Product })[];
    },
  });
};

export const useTodayEntries = () => useEntries({ from: todayISO(), to: todayISO() });

export const useUpsertEntry = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (input: {
      product_id: string;
      entry_date: string;
      target_qty?: number;
      completed_qty?: number;
      notes?: string;
      manpower?: number;
      delay_reason?: string | null;
    }) => {
      const user = (await supabase.auth.getUser()).data.user;
      const userName = user?.email?.split("@")[0] ?? "Unknown";
      const { data: prodExists } = await supabase
        .from("products")
        .select("id")
        .eq("id", input.product_id)
        .maybeSingle();
      if (!prodExists) {
        const { data: sub } = await supabase
          .from("sub_products")
          .select("id, name, code, product_id, product:products(branch_id, unit)")
          .eq("id", input.product_id)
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
      }

      const { data: existing } = await supabase
        .from("production_entries")
        .select("*")
        .eq("product_id", input.product_id)
        .eq("entry_date", input.entry_date)
        .maybeSingle();

      const isUpdate = !!existing;
      const prevCompleted = existing?.completed_qty ?? 0;
      const newCompleted = input.completed_qty ?? 0;
      const delta = newCompleted - prevCompleted;
      const justCompleted =
        newCompleted > 0 &&
        (prevCompleted === 0 || prevCompleted === null || prevCompleted === undefined);

      // Stock check: if production qty increased, check raw material stock
      let allMats: Array<{ raw_material_id: string; quantity: number }> = [];
      if (delta > 0 && branchId) {
        // Check product materials
        const { data: productMats } = await (supabase as any)
          .from("product_materials")
          .select("raw_material_id, quantity")
          .eq("product_id", input.product_id);

        // Check sub-product materials
        const { data: subMats } = await (supabase as any)
          .from("sub_product_materials")
          .select("raw_material_id, quantity")
          .eq("sub_product_id", input.product_id);

        allMats = [...(productMats ?? []), ...(subMats ?? [])];
        if (allMats.length > 0) {
          const materialIds = allMats.map((m: any) => m.raw_material_id).filter(Boolean);
          if (materialIds.length > 0) {
            const { data: stockData } = await (supabase as any)
              .from("raw_material_stock")
              .select("raw_material_id, quantity")
              .eq("branch_id", branchId)
              .in("raw_material_id", materialIds);

            const stockMap = new Map<string, number>();
            (stockData ?? []).forEach((s: any) => stockMap.set(s.raw_material_id, s.quantity));

            const { data: rmData } = await supabase
              .from("raw_materials")
              .select("id, name")
              .in("id", materialIds);

            const rmNameMap = new Map<string, string>();
            (rmData ?? []).forEach((r: any) => rmNameMap.set(r.id, r.name));

            const outOfStock: string[] = [];
            for (const mat of allMats) {
              const required = (mat.quantity ?? 0) * delta;
              const available = stockMap.get(mat.raw_material_id) ?? 0;
              if (required > 0 && available < required) {
                const name = rmNameMap.get(mat.raw_material_id) ?? mat.raw_material_id;
                outOfStock.push(`${name} (need ${required}, have ${available})`);
              }
            }

            if (outOfStock.length > 0) {
              const { data: prodInfo } = await supabase
                .from("products")
                .select("name")
                .eq("id", input.product_id)
                .maybeSingle();
              const productName = prodInfo?.name ?? input.product_id;
              const stockMsg = `Raw material out of stock for ${productName}:\n${outOfStock.map((s) => `• ${s}`).join("\n")}`;

              // Notify purchase team
              const { error: notificationError } = await notifications.insert({
                branch_id: branchId,
                type: "stock_alert",
                title: "Out of Stock - Purchase Required",
                message: stockMsg,
                is_read: false,
                target_role: "purchase",
              });
              if (notificationError) throw notificationError;

              throw new Error(
                `Out of stock: ${outOfStock.join(", ")}. Purchase team has been notified.`,
              );
            }
          }
        }
      }

      let entryId = existing?.id ?? null;
      if (existing) {
        const patch: Record<string, number | string | null> = {};
        if (input.target_qty !== undefined) patch.target_qty = input.target_qty;
        if (input.completed_qty !== undefined) patch.completed_qty = input.completed_qty;
        if (input.notes !== undefined) patch.notes = input.notes;
        if (input.manpower !== undefined) patch.manpower = input.manpower;
        if (input.delay_reason !== undefined) patch.delay_reason = input.delay_reason;
        const { error } = await supabase
          .from("production_entries")
          .update(patch as Tables<"production_entries">)
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const { data: inserted, error } = await supabase
          .from("production_entries")
          .insert({
            product_id: input.product_id,
            entry_date: input.entry_date,
            target_qty: input.target_qty ?? 0,
            completed_qty: 0,
            notes: input.notes ?? null,
            manpower: input.manpower ?? null,
            delay_reason: input.delay_reason ?? null,
            created_by: user?.id ?? null,
            branch_id: branchId,
          } as any)
          .select("id")
          .maybeSingle();
        if (error) throw error;
        entryId = inserted?.id ?? null;
        if (entryId && newCompleted > 0) {
          const {error: completionError}=await supabase.from("production_entries")
            .update({completed_qty:newCompleted}).eq("id",entryId);
          if(completionError) throw completionError;
        }
      }

      const { data: prod } = await supabase
        .from("products")
        .select("name")
        .eq("id", input.product_id)
        .maybeSingle();
      const productName = prod?.name ?? input.product_id;

      if (justCompleted && branchId) {
        const msg = `${productName} - ${newCompleted} units completed on ${input.entry_date}. Ready for quality check.`;

        await notifications.insert({
          branch_id: branchId,
          type: "production_completed",
          title: "Production Completed - QC Required",
          message: msg,
          reference_id: entryId,
          is_read: false,
          target_role: "quality",
        });
      }

      logActivity.mutate({
        branch_id: branchId ?? undefined,
        product_id: input.product_id,
        action: isUpdate ? "entry_updated" : "entry_created",
        description: isUpdate
          ? `Production entry updated for ${productName}: ${Object.keys(input)
              .filter((k) => k !== "product_id" && k !== "entry_date")
              .join(", ")}`
          : `Production entry created for ${productName}`,
        user_name: userName,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entries"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
      qc.invalidateQueries({ queryKey: ["accessory_inventory"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock_summary"] });
      qc.invalidateQueries({ queryKey: ["raw_materials"] });
      // Carry-forward + Monthly Target read the same production data —
      // keep them fresh when a day's target/completed changes (§20/§21).
      qc.invalidateQueries({ queryKey: ["carry_forward_entries"] });
      qc.invalidateQueries({ queryKey: ["monthly_entries_readonly"] });
    },
  });
};

export const useAddProduct = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  return useMutation({
    mutationFn: async ({ name, code }: { name: string; code?: string | null }) => {
      const trimmed = name.trim();
      const productCode = code?.trim() || null;

      // Deleted products are soft-deleted (active = false) and still occupy
      // the (branch_id, name) unique index. Look up any existing row first so
      // re-adding a deleted product restores it instead of failing with 23505.
      let existingQuery = supabase.from("products").select("id, active").eq("name", trimmed);
      existingQuery = branchId
        ? existingQuery.eq("branch_id", branchId)
        : existingQuery.is("branch_id", null);
      const { data: existing, error: lookupError } = await existingQuery.maybeSingle();
      if (lookupError) throw lookupError;

      if (existing) {
        if (existing.active) {
          throw new Error(`A product named "${trimmed}" already exists in this branch.`);
        }
        const { error: restoreError } = await supabase
          .from("products")
          .update({ active: true, code: productCode })
          .eq("id", existing.id);
        if (restoreError) throw restoreError;
        return existing.id;
      }

      const { data, error } = await supabase
        .from("products")
        .insert({ name: trimmed, branch_id: branchId, code: productCode })
        .select("id")
        .single();
      if (error) {
        if (error.code === "23505") {
          throw new Error(`A product named "${trimmed}" already exists in this branch.`);
        }
        throw error;
      }
      return data.id;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["products"] }),
  });
};

export const useDeleteProduct = () => {
  const qc = useQueryClient();
  const logActivity = useCreateActivityLog();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data: prod } = await supabase
        .from("products")
        .select("name")
        .eq("id", id)
        .maybeSingle();
      const name = prod?.name ?? id;
      const { error } = await supabase
        .from("products")
        .update({ active: false } as any)
        .eq("id", id);
      if (error) throw error;
      logActivity.mutate({
        action: "product_deleted",
        description: `Product "${name}" deleted`,
        product_id: id,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["products"] }),
  });
};
