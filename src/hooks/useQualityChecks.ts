import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "./useBranch";
import { useCreateActivityLog } from "./useActivityLog";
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
      const productIds = [...new Set((data ?? []).map((r: any) => r.product_id))];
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
      const parentIds = [...new Set((subs ?? []).map((s: any) => s.product_id).filter(Boolean))];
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

      console.log("quality_checks raw photo_before type:", typeof data?.[0]?.photo_before);

      return (data ?? []).map((row: any) => {
        const sub = subMap.get(row.product_id);
        const fixPhotos = (val: any): string[] => {
          if (!val) return [];
          let arr = val;
          // If it's a string, parse it
          if (typeof arr === "string") {
            try {
              arr = JSON.parse(arr);
            } catch {
              return [];
            }
          }
          // If it's still not an array (e.g. a single URL string), wrap it
          if (!Array.isArray(arr)) {
            return typeof arr === "string" && arr.startsWith("http") ? [arr] : [];
          }
          // Flatten and filter to only valid URLs
          return arr
            .flat(Infinity)
            .filter((u: any) => typeof u === "string" && u.startsWith("http"));
        };
        return {
          ...row,
          photo_before: fixPhotos(row.photo_before),
          photo_after: fixPhotos(row.photo_after),
          photo_rejection: fixPhotos(row.photo_rejection),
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
        .gte("entry_date", date ?? "2025-01-01");
      if (branchId) q = q.eq("branch_id", branchId);
      const { data: prodData } = await q;

      let qc = (supabase as any)
        .from("quality_checks")
        .select("passed_qty, rejected_qty, delivered_qty");
      if (branchId) qc = qc.eq("branch_id", branchId);
      if (date) {
        qc = qc.gte("checked_at", `${date}T00:00:00`).lte("checked_at", `${date}T23:59:59`);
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
  const logActivity = useCreateActivityLog();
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
      const user = (await supabase.auth.getUser()).data.user;

      // Check the PREVIOUS quality check for this product (the one right before this new one)
      const { data: prevCheck } = await supabase
        .from("quality_checks")
        .select("id, rejected_qty, created_at")
        .eq("product_id", input.product_id)
        .eq("branch_id", branchId)
        .lt("created_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const wasRejected = (prevCheck?.rejected_qty ?? 0) > 0;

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
          checked_by: user?.id ?? null,
          checked_at: input.checked_at ?? todayISO(),
          photo_before: input.photo_before ?? [],
          photo_after: input.photo_after ?? [],
          photo_rejection: input.photo_rejection ?? [],
        })
        .select()
        .single();
      if (error) throw error;

      // Get product name
      const { data: prod } = await (supabase as any)
        .from("products")
        .select("name")
        .eq("id", input.product_id)
        .maybeSingle();
      const productName = prod?.name ?? input.product_id;

      logActivity.mutate({
        branch_id: branchId ?? undefined,
        product_id: input.product_id,
        action: "quality_check_recorded",
        description: `Quality check recorded for ${productName}: ${input.passed_qty} passed, ${input.rejected_qty} rejected, ${input.delivered_qty} delivered`,
      });

      // --- NOTIFICATION LOGIC ---
      // Use the create_notification RPC (SECURITY DEFINER + 5-minute dedup):
      // direct client inserts into `notifications` are subject to RLS and can
      // fail silently, which is how these alerts went missing before.
      const notify = (type: string, title: string, message: string, targetRole: string) =>
        (supabase as any)
          .rpc("create_notification", {
            p_branch_id: branchId,
            p_type: type,
            p_title: title,
            p_message: message,
            p_reference_id: data.id,
            p_target_role: targetRole,
          })
          .then(({ error }: any) => {
            // Best-effort: the quality check itself is already saved
            if (error) console.error("[quality notification]", targetRole, type, error);
          });

      // 1. REJECTED → notify manager, user and accounts with rejection details
      if (input.rejected_qty > 0) {
        const rejectionMsg = `Product REJECTED during quality check:\n\nProduct: ${productName}\nRejected Qty: ${input.rejected_qty}\nReason: ${input.rejection_reason || "Not specified"}\n\nPlease rectify and resubmit for quality checking.`;

        for (const role of ["manager", "user", "accounts"]) {
          await notify("quality_rejection", `Rejected: ${productName}`, rejectionMsg, role);
        }
      }

      // 2. PASSED → notify manager for approval and user that the QC passed.
      //    Accounts receives the billing notification once the manager
      //    approves via process_qa_result / the QC approvals flow.
      if (input.rejected_qty === 0 && input.passed_qty > 0) {
        const passMsg = wasRejected
          ? `Product has PASSED quality check after previous rejection:\n\nProduct: ${productName}\nPassed Qty: ${input.passed_qty}\n\nThe product is now approved.`
          : `Product has PASSED quality check:\n\nProduct: ${productName}\nPassed Qty: ${input.passed_qty}\n\nThe product is now approved.`;

        // Manager is notified for approval; user is also notified that the
        // quality check passed.
        await notify("quality_passed", `Passed: ${productName}`, passMsg, "manager");
        await notify("quality_passed", `Passed: ${productName}`, passMsg, "user");

        // Quality team is told when a previously rejected product passes
        if (wasRejected) {
          await notify("quality_passed", `Passed: ${productName}`, passMsg, "quality");
        }
      }

      // 3. RESUBMISSION (manager/user submitting after a rejection) → notify quality team
      if (wasRejected && user) {
        const { data: userProfile } = await supabase
          .from("users")
          .select("role")
          .eq("id", user.id)
          .maybeSingle();
        const userRole = userProfile?.role;

        if (userRole === "manager" || userRole === "user") {
          const resubmitMsg = `Product has been resubmitted for quality checking:\n\nProduct: ${productName}\nResubmitted by: ${userRole === "manager" ? "Manager" : "User"}\nPassed Qty: ${input.passed_qty}\n\nPlease perform quality check.`;

          await (supabase as any).from("notifications").insert({
            branch_id: branchId,
            type: "quality_resubmission",
            title: `Resubmitted: ${productName}`,
            message: resubmitMsg,
            reference_id: data.id,
            target_role: "quality",
            is_read: false,
          });
        }
      }

      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quality_checks"] });
      qc.invalidateQueries({ queryKey: ["quality_dashboard"] });
      qc.invalidateQueries({ queryKey: ["rejection_reasons"] });
      qc.invalidateQueries({ queryKey: ["product_quality_summary"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
};
