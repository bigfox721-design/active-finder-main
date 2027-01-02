import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "./useBranch";
import { qcPhotoIds } from "@/components/QcImage";
import { todayISO } from "@/lib/format";

export type QualityCheck = {
  id: string;
  branch_id: string;
  product_id: string;
  production_entry_id: string | null;
  total_produced: number;
  passed_qty: number;
  rejected_qty: number;
  delivered_qty: number;
  rejection_reason: string | null;
  quality_notes: string | null;
  photo_before: string[];
  photo_after: string[];
  photo_rejection: string[];
  checked_by: string | null;
  checked_at: string;
  created_at: string;
  displayName: string;
  products?: { name: string };
};

export const COMMON_REJECTION_REASONS = [
  "Defective material",
  "Dimension error",
  "Surface defect",
  "Assembly issue",
  "Color mismatch",
  "Packaging damage",
  "Weight variation",
  "Strength failure",
  "Finishing defect",
  "Contamination",
  "Calibration error",
  "Other",
] as const;

export const useQualityChecks = () => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["quality_checks", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("quality_checks")
        .select("*")
        .order("checked_at", { ascending: false });
      if (error) throw error;

      // Get unique product_ids to resolve names
      const productIds = [...new Set<string>((data ?? []).map((r: any) => r.product_id))];
      const { data: prods } = await supabase
        .from("products")
        .select("id, name")
        .in("id", productIds);
      const { data: subs } = await supabase
        .from("sub_products")
        .select("id, name, product_id")
        .in("id", productIds);
      const prodMap = new Map<string, string>((prods ?? []).map((p: any) => [p.id, p.name]));

      // Also fetch parent products for sub_products
      const parentIds = [...new Set<string>((subs ?? []).map((s: any) => s.product_id).filter(Boolean))];
      if (parentIds.length > 0) {
        const { data: parentProds } = await supabase
          .from("products")
          .select("id, name")
          .in("id", parentIds);
        (parentProds ?? []).forEach((p: any) => prodMap.set(p.id, p.name));
      }

      const subMap = new Map<string, { name: string; parentName: string }>(
        (subs ?? []).map((s: any) => [
          s.id,
          { name: s.name, parentName: prodMap.get(s.product_id) ?? "" },
        ]),
      );


      return (data ?? []).map((row: any) => {
        const sub = subMap.get(row.product_id);
        return {
          ...row,
          photo_before: qcPhotoIds(row.photo_before),
          photo_after: qcPhotoIds(row.photo_after),
          photo_rejection: qcPhotoIds(row.photo_rejection),
          displayName: sub
            ? `${sub.name} (${sub.parentName})`
            : (prodMap.get(row.product_id) ?? row.product_id),
        };
      }) as QualityCheck[];
    },
  });
};

export const useQualityDashboard = (date?: string) => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["quality_dashboard", branchId, date ?? "all"],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("production_entries")
        .select("completed_qty")
        .gte("entry_date", date ?? "2025-01-01")
        .lte("entry_date", date ?? "9999-12-31");
      if (branchId) q = q.eq("branch_id", branchId);
      const { data: prodData } = await q;

      let qc = (supabase as any)
        .from("quality_checks")
        .select("passed_qty, rejected_qty, delivered_qty");
      if (branchId) qc = qc.eq("branch_id", branchId);
      if (date) {
        qc = qc.eq("checked_at", date);
      }
      const { data: qcData } = await qc;

      const totalProduced = (prodData ?? []).reduce(
        (s: number, r: any) => s + (r.completed_qty ?? 0),
        0,
      );
      const passed = (qcData ?? []).reduce((s: number, r: any) => s + (r.passed_qty ?? 0), 0);
      const rejected = (qcData ?? []).reduce((s: number, r: any) => s + (r.rejected_qty ?? 0), 0);
      const delivered = (qcData ?? []).reduce((s: number, r: any) => s + (r.delivered_qty ?? 0), 0);

      return { totalProduced, passed, rejected, delivered };
    },
  });
};

export const useRejectionReasons = () => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["rejection_reasons", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("quality_checks")
        .select("rejection_reason, rejected_qty")
        .not("rejection_reason", "is", null)
        .not("rejection_reason", "eq", "");
      if (branchId) q = q.eq("branch_id", branchId);
      const { data } = await q;
      const map: Record<string, number> = {};
      (data ?? []).forEach((r: any) => {
        const reason = r.rejection_reason as string;
        map[reason] = (map[reason] ?? 0) + (r.rejected_qty ?? 0);
      });
      return Object.entries(map)
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count);
    },
  });
};

export const useProductQualitySummary = () => {
  const { branchId } = useBranch();
  return useQuery({
    queryKey: ["product_quality_summary", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("quality_checks")
        .select("product_id, passed_qty, rejected_qty, delivered_qty, products(name)");
      if (branchId) q = q.eq("branch_id", branchId);
      const { data } = await q;
      const map: Record<
        string,
        { name: string; passed: number; rejected: number; delivered: number }
      > = {};
      (data ?? []).forEach((r: any) => {
        const pid = r.product_id as string;
        if (!map[pid]) {
          map[pid] = { name: r.products?.name ?? pid, passed: 0, rejected: 0, delivered: 0 };
        }
        map[pid].passed += r.passed_qty ?? 0;
        map[pid].rejected += r.rejected_qty ?? 0;
        map[pid].delivered += r.delivered_qty ?? 0;
      });
      return Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
    },
  });
};

export const useRecordQualityCheck = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  return useMutation({
    mutationFn: async (input: {
      product_id: string;
      total_produced: number;
      passed_qty: number;
      rejected_qty: number;
      delivered_qty: number;
      rejection_reason?: string;
      quality_notes?: string;
      production_entry_id?: string;
      checked_at?: string;
      photo_before?: string[];
      photo_after?: string[];
      photo_rejection?: string[];
    }) => {
      const { data, error } = await (supabase as any)
        .from("quality_checks")
        .insert({
          branch_id: branchId,
          product_id: input.product_id,
          production_entry_id: input.production_entry_id ?? null,
          total_produced: input.total_produced,
          passed_qty: input.passed_qty,
          rejected_qty: input.rejected_qty,
          delivered_qty: input.delivered_qty,
          rejection_reason: input.rejection_reason ?? null,
          quality_notes: input.quality_notes ?? null,
          checked_at: input.checked_at ?? todayISO(),
          photo_before: input.photo_before ?? [],
          photo_after: input.photo_after ?? [],
          photo_rejection: input.photo_rejection ?? [],
        })
        .select()
        .single();
      if (error) throw error;

      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quality_checks"] });
      qc.invalidateQueries({ queryKey: ["entries"] });
      qc.invalidateQueries({ queryKey: ["pending_resubmissions"] });
      qc.invalidateQueries({ queryKey: ["activity_logs"] });
      qc.invalidateQueries({ queryKey: ["quality_dashboard"] });
      qc.invalidateQueries({ queryKey: ["rejection_reasons"] });
      qc.invalidateQueries({ queryKey: ["product_quality_summary"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
};
