import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLocation } from "@/lib/router-shim";
import { useBranch } from "@/hooks/useBranch";
import { useCreateActivityLog } from "@/hooks/useActivityLog";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { fmtNum, todayISO } from "@/lib/format";
import {
  Loader2,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Factory,
  AlertTriangle,
  Camera,
  History,
  Send,
} from "lucide-react";

type PhotoSet = { before: string[]; after: string[]; rejection: string[] };

type ActionKind = "approve" | "reject" | "rework";
type PendingAction = { kind: ActionKind; batch: any } | null;
type QcAction = { kind: "approved" | "rejected"; check: any } | null;

const parsePhotos = (value: any): string[] => {
  if (!value) return [];
  let arr = value;
  if (typeof arr === "string") {
    try {
      arr = JSON.parse(arr);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) {
    return typeof arr === "string" && arr.startsWith("http") ? [arr] : [];
  }
  return arr.flat(Infinity).filter((url: any) => typeof url === "string" && url.startsWith("http"));
};

const formatDateTime = (value?: string | null) => {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const statusLabel = (qaStatus: string) =>
  qaStatus === "pending_reinspection" ? "Reinspection" : "Awaiting Approval";

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

const HISTORY_DAYS = 30;

export default function QcApprovalsPage() {
  const { branchId, branches } = useBranch();
  const location = useLocation();
  const queryClient = useQueryClient();

  const qcId = useMemo(() => {
    const params = new URLSearchParams(location.search || "");
    return params.get("qc");
  }, [location.search]);

  // A history row can be opened without changing the URL; a notification deep
  // link still wins on first load via qcId.
  const [focusedInspectionId, setFocusedInspectionId] = useState<string | null>(null);
  const inspectionId = focusedInspectionId ?? qcId;

  const [action, setAction] = useState<PendingAction>(null);
  const [reason, setReason] = useState("");
  const [reworkQty, setReworkQty] = useState(0);
  const [qcAction, setQcAction] = useState<QcAction>(null);
  const [qcReason, setQcReason] = useState("");
  const logActivity = useCreateActivityLog();
  const today = todayISO();
  const [photoViewer, setPhotoViewer] = useState<
    (PhotoSet & { title: string; caption?: string }) | null
  >(null);

  const branchName = branches.find((b) => b.id === branchId)?.name ?? "";

  // Accounts must be told when a manager approves a QC result. Returns the
  // outcome so the UI can show a failure instead of silently losing the alert.
  const notifyAccountsOfApproval = async (check: any) => {
    if (!branchId) return { ok: false, error: "No branch selected" };

    const productName = check.productName ?? check.resolvedProductName ?? "Product";
    const title = `QA Approved — ${productName}`;
    const message = `${productName}: ${fmtNum(check.passed_qty ?? 0)} units approved by manager after QC inspection on ${formatDate(
      check.checked_at,
    )}.`;

    const readBack = async () => {
      const { data } = await (supabase as any)
        .from("notifications")
        .select("id, created_at")
        .eq("branch_id", branchId)
        .eq("type", "qa_approved_billing")
        .eq("reference_id", check.id)
        .eq("target_role", "accounts")
        .order("created_at", { ascending: false })
        .limit(1);
      return data?.[0] ?? null;
    };

    try {
      const { error } = await (supabase as any).rpc("create_notification", {
        p_branch_id: branchId,
        p_type: "qa_approved_billing",
        p_title: title,
        p_message: message,
        p_reference_id: check.id,
        p_target_role: "accounts",
      });

      if (error) {
        // Fallback: a manager may insert notifications for their own branch
        // under the branch-scoped RLS policy.
        const { error: insertError } = await (supabase as any).from("notifications").insert({
          branch_id: branchId,
          type: "qa_approved_billing",
          title,
          message,
          reference_id: check.id,
          target_role: "accounts",
        });
        if (insertError) return { ok: false, error: insertError.message };
      }

      const saved = await readBack();
      if (!saved) return { ok: false, error: "Notification was not saved" };
      return { ok: true, createdAt: saved.created_at };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? "Failed to notify Accounts" };
    }
  };

  const {
    data: batches = [],
    isLoading,
    isError,
    error: batchesError,
    refetch,
  } = useQuery({
    queryKey: ["qc_approvals_batches", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("finished_goods")
        .select(
          "*, product:products(name, unit, product_code), sub_product:sub_products(name), production_order:production_orders(quantity, status, created_at)",
        )
        .in("qa_status", ["pending", "pending_reinspection"])
        .eq("branch_id", branchId)
        .order("produced_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  const {
    data: inspection,
    isLoading: inspectionLoading,
    isError: inspectionIsError,
  } = useQuery({
    queryKey: ["qc_approval_inspection", inspectionId],
    enabled: !!inspectionId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("quality_checks")
        .select("*, product:products(name, unit)")
        .eq("id", inspectionId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;

      // quality_checks.product_id normally references products, but some
      // legacy rows store a sub_product id. Resolve either case for display.
      let resolvedProductName: string | null = data.product?.name ?? null;
      let resolvedProductUnit: string | null = data.product?.unit ?? null;
      if (!resolvedProductName) {
        const { data: sub } = await (supabase as any)
          .from("sub_products")
          .select("name, product:products(name, unit)")
          .eq("id", data.product_id)
          .maybeSingle();
        if (sub) {
          resolvedProductName = sub.name ?? null;
          resolvedProductUnit = sub.product?.unit ?? null;
        }
      }

      let inspectorName: string | null = null;
      if (data.checked_by) {
        const { data: userRow } = await (supabase as any)
          .from("users")
          .select("name, email")
          .eq("id", data.checked_by)
          .maybeSingle();
        inspectorName = userRow?.name ?? userRow?.email ?? null;
      }

      return {
        ...data,
        resolvedProductName,
        resolvedProductUnit,
        inspectorName,
        photos: {
          before: parsePhotos(data.photo_before),
          after: parsePhotos(data.photo_after),
          rejection: parsePhotos(data.photo_rejection),
        } as PhotoSet,
      };
    },
  });

  // QC inspection history. This is the record behind manager notifications and
  // is intentionally independent of finished_goods: daily-production QC never
  // creates a batch, so history is the only place those checks can be seen.
  const {
    data: history = [],
    isLoading: historyLoading,
    isError: historyIsError,
    refetch: refetchHistory,
  } = useQuery({
    queryKey: ["qc_approval_history", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const since = new Date();
      since.setDate(since.getDate() - HISTORY_DAYS);
      const sinceIso = since.toISOString().slice(0, 10);

      const { data: checks, error } = await (supabase as any)
        .from("quality_checks")
        .select(
          "id, product_id, production_entry_id, total_produced, passed_qty, rejected_qty, checked_at, created_at, checked_by",
        )
        .eq("branch_id", branchId!)
        .gte("checked_at", sinceIso)
        .order("checked_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      if (!checks || checks.length === 0) return [];

      const productIds: string[] = Array.from(
        new Set<string>(
          (checks as any[])
            .map((c: any) => c.product_id as string)
            .filter((id: string | null | undefined): id is string => !!id),
        ),
      );

      // Manager alerts for QC passes. reference_id is the quality_checks.id.
      const { data: notificationRows } = await (supabase as any)
        .from("notifications")
        .select("id, reference_id, is_read, created_at, target_role")
        .eq("branch_id", branchId!)
        .eq("type", "quality_passed")
        .order("created_at", { ascending: false })
        .limit(300);
      const notificationByRef = new Map<string, any>();
      for (const n of notificationRows ?? []) {
        if (n.target_role && n.target_role !== "manager") continue;
        if (!n.reference_id || notificationByRef.has(n.reference_id)) continue;
        notificationByRef.set(n.reference_id, n);
      }

      const nameMap = new Map<string, { name: string; unit: string | null }>();
      if (productIds.length > 0) {
        const { data: productRows } = await (supabase as any)
          .from("products")
          .select("id, name, unit")
          .in("id", productIds);
        for (const p of productRows ?? []) nameMap.set(p.id, { name: p.name, unit: p.unit });

        const unresolved = productIds.filter((id) => !nameMap.has(id));
        if (unresolved.length > 0) {
          const { data: subRows } = await (supabase as any)
            .from("sub_products")
            .select("id, name, product:products(unit)")
            .in("id", unresolved);
          for (const s of subRows ?? []) {
            nameMap.set(s.id, { name: s.name, unit: s.product?.unit ?? null });
          }
        }
      }

      return checks.map((c: any) => ({
        ...c,
        productName: nameMap.get(c.product_id)?.name ?? "Unknown product",
        productUnit: nameMap.get(c.product_id)?.unit ?? null,
        notification: notificationByRef.get(c.id) ?? null,
      }));
    },
  });

  // Manager decisions are recorded in activity_logs so they survive for QC
  // rows that have no linked production entry (legacy rows).
  const { data: qcDecisions = [] } = useQuery({
    queryKey: ["qc_manager_decisions", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("activity_logs")
        .select("id, action, metadata, created_at, user_name")
        .eq("branch_id", branchId!)
        .in("action", ["qc_manager_approved", "qc_manager_rejected"])
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) return [];
      return data ?? [];
    },
  });

  const decisionByQc = useMemo(() => {
    const map = new Map<string, any>();
    for (const decision of qcDecisions as any[]) {
      const qcId = decision?.metadata?.quality_check_id;
      if (!qcId || map.has(qcId)) continue;
      map.set(qcId, decision);
    }
    return map;
  }, [qcDecisions]);

  const historyRows = useMemo(
    () =>
      (history as any[]).map((row) => {
        const decision = decisionByQc.get(row.id) ?? null;
        return {
          ...row,
          decision,
          decisionKind: decision
            ? decision.action === "qc_manager_rejected"
              ? "rejected"
              : "approved"
            : null,
        };
      }),
    [history, decisionByQc],
  );

  // Accounts alerts created for manager-approved QC results. Their
  // reference_id is the quality_checks.id (batch approvals use finished_goods).
  const { data: accountsNotifications = [] } = useQuery({
    queryKey: ["qc_accounts_notifications", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("notifications")
        .select("id, reference_id, created_at")
        .eq("branch_id", branchId!)
        .eq("type", "qa_approved_billing")
        .eq("target_role", "accounts")
        .order("created_at", { ascending: false })
        .limit(300);
      return data ?? [];
    },
  });

  const accountsNotifiedByQc = useMemo(() => {
    const map = new Map<string, any>();
    for (const notification of accountsNotifications as any[]) {
      if (!notification.reference_id || map.has(notification.reference_id)) continue;
      map.set(notification.reference_id, notification);
    }
    return map;
  }, [accountsNotifications]);

  // QC inspections that still need a manager decision. Notified checks are
  // always included (so historical alerts are not lost); same-day checks are
  // included even if the notification was cleared.
  const pendingQc = useMemo(
    () =>
      historyRows.filter(
        (row: any) =>
          (row.passed_qty ?? 0) > 0 &&
          !row.decision &&
          (!!row.notification || row.checked_at === today),
      ),
    [historyRows, today],
  );

  const awaitingReviewCount = pendingQc.length;

  // When exactly one inspection needs a decision, open its details inline in
  // the approval queue so review and action happen in one place.
  const autoInspectionId = pendingQc.length === 1 ? pendingQc[0].id : null;
  useEffect(() => {
    if (!focusedInspectionId && !qcId && autoInspectionId) {
      setFocusedInspectionId(autoInspectionId);
    }
  }, [autoInspectionId, focusedInspectionId, qcId]);

  const refreshRelated = () => {
    queryClient.invalidateQueries({ queryKey: ["qc_approvals_batches"] });
    queryClient.invalidateQueries({ queryKey: ["finished_goods_pending"] });
    queryClient.invalidateQueries({ queryKey: ["finished_goods_reinspection"] });
    queryClient.invalidateQueries({ queryKey: ["finished_goods_pending_status"] });
    queryClient.invalidateQueries({ queryKey: ["finished_goods_reinspection_status"] });
    queryClient.invalidateQueries({ queryKey: ["finished_goods"] });
    queryClient.invalidateQueries({ queryKey: ["approved_stock_summary"] });
    queryClient.invalidateQueries({ queryKey: ["rework_orders"] });
    queryClient.invalidateQueries({ queryKey: ["notifications"] });
  };

  const approveMutation = useMutation({
    mutationFn: async (input: { batch: any; passedQty: number }) => {
      const { data, error } = await (supabase as any).rpc("process_qa_result", {
        p_finished_goods_id: input.batch.id,
        p_passed_qty: input.passedQty,
        p_rework_qty: 0,
        p_rework_reason: null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      toast.success(
        `Approved ${fmtNum(data?.passed_qty ?? 0)} units${
          data?.batch_number ? ` for batch ${data.batch_number}` : ""
        }.`,
      );
      setAction(null);
      refreshRelated();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to approve batch"),
  });

  const rejectMutation = useMutation({
    mutationFn: async (input: { batch: any; reason: string; reworkQty: number }) => {
      const { data, error } = await (supabase as any).rpc("reject_finished_goods", {
        p_finished_goods_id: input.batch.id,
        p_reason: input.reason,
        p_rework_qty: input.reworkQty,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      const qty = data?.rework_qty ?? 0;
      toast.success(
        qty > 0
          ? `Batch rejected — rework order created for ${fmtNum(qty)} units.`
          : "Batch rejected — it will not be available for billing.",
      );
      setAction(null);
      refreshRelated();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to reject batch"),
  });

  const reworkMutation = useMutation({
    mutationFn: async (input: { batch: any; reason: string; reworkQty: number }) => {
      const passedQty = Math.max(0, (input.batch.quantity ?? 0) - input.reworkQty);
      const { data, error } = await (supabase as any).rpc("process_qa_result", {
        p_finished_goods_id: input.batch.id,
        p_passed_qty: passedQty,
        p_rework_qty: input.reworkQty,
        p_rework_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      const qty = data?.rework_qty ?? 0;
      toast.success(
        qty > 0
          ? `Reinspection recorded — ${fmtNum(data?.passed_qty ?? 0)} passed, ${fmtNum(
              qty,
            )} sent for rework.`
          : "Reinspection approved.",
      );
      setAction(null);
      refreshRelated();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to update reinspection"),
  });

  const qcDecisionMutation = useMutation({
    mutationFn: async (input: { check: any; decision: "approved" | "rejected"; note?: string }) => {
      const { check, decision, note } = input;

      // Mirror the existing QC status transition when a production entry is
      // linked. No quantities, stock, or finished-goods rows are changed.
      if (check.production_entry_id) {
        const { error } = await (supabase as any)
          .from("production_entries")
          .update({
            status: decision === "approved" ? "qc_passed" : "qc_rejected",
            quality_check_id: check.id,
          })
          .eq("id", check.production_entry_id);
        if (error) throw error;
      }

      await logActivity.mutateAsync({
        branch_id: branchId ?? undefined,
        product_id: check.product_id,
        action: decision === "approved" ? "qc_manager_approved" : "qc_manager_rejected",
        description:
          decision === "approved"
            ? `Manager approved QC for ${check.productName ?? "product"} (${fmtNum(
                check.passed_qty ?? 0,
              )} passed)`
            : `Manager rejected QC for ${check.productName ?? "product"}${note ? `: ${note}` : ""}`,
        metadata: {
          quality_check_id: check.id,
          production_entry_id: check.production_entry_id ?? null,
          decision,
          note: note ?? null,
          checked_at: check.checked_at,
          passed_qty: check.passed_qty ?? 0,
          rejected_qty: check.rejected_qty ?? 0,
        },
      });

      // Accounts needs to know an approved result is billable. The decision
      // above is already durable, so a failed alert is reported, not thrown.
      const accountsResult =
        decision === "approved"
          ? await notifyAccountsOfApproval(check)
          : { ok: false, error: "Not applicable" };

      if (check.notification?.id) {
        await (supabase as any)
          .from("notifications")
          .update({ is_read: true })
          .eq("id", check.notification.id);
      }

      return { decision, accountsResult };
    },
    onSuccess: (data: any, variables) => {
      if (variables.decision === "approved") {
        if (data?.accountsResult?.ok) {
          toast.success("QC approved. Accounts has been notified.");
        } else {
          toast.warning(
            `QC approved, but the Accounts notification failed${
              data?.accountsResult?.error ? `: ${data.accountsResult.error}` : "."
            }`,
          );
        }
      } else {
        toast.success("QC rejected.");
      }
      setQcAction(null);
      setQcReason("");
      queryClient.invalidateQueries({ queryKey: ["qc_manager_decisions"] });
      queryClient.invalidateQueries({ queryKey: ["qc_approval_history"] });
      queryClient.invalidateQueries({ queryKey: ["qc_accounts_notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["manager_quality_today"] });
      queryClient.invalidateQueries({ queryKey: ["qc_approvals_batches"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to record QC decision"),
  });

  // Lets a manager re-send the Accounts alert for an already-approved QC
  // result (e.g. one approved before the alert existed). Idempotent in effect:
  // an existing alert is detected by the read-back check.
  const notifyAccountsMutation = useMutation({
    mutationFn: async (check: any) => notifyAccountsOfApproval(check),
    onSuccess: (result: any) => {
      if (result?.ok) {
        toast.success("Accounts has been notified.");
      } else {
        toast.error(`Failed to notify Accounts: ${result?.error ?? "unknown error"}`);
      }
      queryClient.invalidateQueries({ queryKey: ["qc_accounts_notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to notify Accounts"),
  });

  const confirmQcDecision = () => {
    if (!qcAction) return;
    qcDecisionMutation.mutate({
      check: qcAction.check,
      decision: qcAction.kind,
      note: qcAction.kind === "rejected" ? qcReason.trim() : undefined,
    });
  };

  const openAction = (kind: ActionKind, batch: any) => {
    setReason("");
    setReworkQty(kind === "rework" ? (batch.quantity ?? 0) : 0);
    setAction({ kind, batch });
  };

  const pendingBusy =
    approveMutation.isPending || rejectMutation.isPending || reworkMutation.isPending;

  const confirmAction = () => {
    if (!action) return;
    const { kind, batch } = action;

    if (kind === "approve") {
      approveMutation.mutate({ batch, passedQty: batch.quantity ?? 0 });
      return;
    }

    const qty = Math.max(0, Math.min(Number(reworkQty) || 0, batch.quantity ?? 0));

    if (kind === "reject") {
      rejectMutation.mutate({
        batch,
        reason: reason.trim() || "Failed QA inspection",
        reworkQty: qty,
      });
      return;
    }

    if (kind === "rework") {
      if (qty <= 0) {
        toast.error("Enter a rework quantity greater than 0.");
        return;
      }
      reworkMutation.mutate({
        batch,
        reason: reason.trim() || "Rework again",
        reworkQty: qty,
      });
    }
  };

  const inspectionPhotos: PhotoSet | null = inspection?.photos ?? null;
  const inspectionPhotoCount = inspectionPhotos
    ? inspectionPhotos.before.length +
      inspectionPhotos.after.length +
      inspectionPhotos.rejection.length
    : 0;
  const inspectionProductName =
    inspection?.resolvedProductName ?? inspection?.product?.name ?? "Unknown product";

  return (
    <AppShell>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Quality Control
            </p>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
              <ShieldCheck className="h-3 w-3" />
              Manager only
            </span>
          </div>
          <h1 className="font-display text-3xl md:text-4xl font-bold tracking-tight mt-1.5 text-gradient">
            QC <span className="text-gradient">Approvals</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Review QC inspections and finished-goods batches awaiting manager approval
            {branchName ? ` for ${branchName}` : ""}.
          </p>
        </div>
      </header>

      {inspectionId && inspectionLoading && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mb-6">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading linked QC inspection…
          </div>
        </Card>
      )}

      {inspectionId && inspectionIsError && (
        <Card className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 mb-6">
          <div className="flex items-center gap-2 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4" />
            Unable to load the linked QC inspection. Approval actions below are still available.
          </div>
        </Card>
      )}

      {inspectionId && !inspectionLoading && !inspectionIsError && !inspection && (
        <Card className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-5 mb-6">
          <div className="flex items-center gap-2 text-sm text-amber-700">
            <AlertTriangle className="h-4 w-4" />
            The inspection linked from the notification could not be found. It may have been
            removed, or the notification may point to a different record type.
          </div>
        </Card>
      )}

      <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mb-6">
        <div className="flex flex-wrap items-center gap-2 mb-1">
          <History className="h-4.5 w-4.5 text-blue-500" />
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            QC Inspection History
          </h2>
          <span className="text-xs bg-blue-500/10 text-blue-600 px-2 py-0.5 rounded-full font-medium">
            {historyRows.length}
          </span>
          {awaitingReviewCount > 0 && (
            <span className="text-xs bg-amber-500/10 text-amber-700 px-2 py-0.5 rounded-full font-medium">
              {awaitingReviewCount} awaiting decision
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground mb-4">
          Quality checks from the last {HISTORY_DAYS} days, including records created before this
          queue existed. Manager decisions are available in the approval queue below; open a record
          to see its details and photos.
        </p>

        {historyLoading ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
            <Loader2 className="h-5 w-5 animate-spin mr-2" />
            Loading QC history…
          </div>
        ) : historyIsError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
            <p className="text-sm text-destructive">Failed to load QC inspection history.</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchHistory()}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </div>
        ) : historyRows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">
            No QC inspections recorded in the last {HISTORY_DAYS} days.
          </p>
        ) : (
          <div className="space-y-2">
            {historyRows.map((row: any) => {
              const passed = (row.rejected_qty ?? 0) === 0;
              const hasAlert = !!row.notification;
              const decisionLabel =
                row.decisionKind === "approved"
                  ? "Approved"
                  : row.decisionKind === "rejected"
                    ? "Rejected"
                    : hasAlert
                      ? "Awaiting decision"
                      : "No manager alert";
              return (
                <div
                  key={row.id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${
                    focusedInspectionId === row.id
                      ? "border-primary/40 bg-primary/5"
                      : "border-border/60 bg-secondary/30"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{row.productName}</span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                          passed
                            ? "bg-emerald-500/10 text-emerald-700"
                            : "bg-amber-500/10 text-amber-700"
                        }`}
                      >
                        {passed ? "Pass" : "Partial"}
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                          row.decisionKind === "approved"
                            ? "bg-emerald-500/10 text-emerald-700"
                            : row.decisionKind === "rejected"
                              ? "bg-red-500/10 text-red-700"
                              : hasAlert
                                ? "bg-blue-500/10 text-blue-600"
                                : "bg-secondary/60 text-muted-foreground"
                        }`}
                      >
                        {decisionLabel}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {formatDate(row.checked_at)} · Passed {fmtNum(row.passed_qty ?? 0)} · Rejected{" "}
                      {fmtNum(row.rejected_qty ?? 0)}
                      {row.productUnit ? ` ${row.productUnit}` : ""}
                      {hasAlert
                        ? ` · Alert sent ${formatDateTime(row.notification.created_at)}`
                        : ""}
                      {row.decision?.created_at
                        ? ` · Decided ${formatDateTime(row.decision.created_at)}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {row.decisionKind === "approved" && !accountsNotifiedByQc.get(row.id) && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5 text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                        disabled={notifyAccountsMutation.isPending}
                        onClick={() => notifyAccountsMutation.mutate(row)}
                      >
                        <Send className="h-3.5 w-3.5" /> Notify Accounts
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => {
                        setFocusedInspectionId(row.id);
                        document
                          .getElementById("qc-approval-queue")
                          ?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" /> View
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card id="qc-approval-queue" className="rounded-xl border border-border/60 bg-card/60 p-5">
        <div className="flex items-center gap-2 mb-4">
          <Factory className="h-4.5 w-4.5 text-orange-500" />
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Batches Awaiting QC Approval
          </h2>
          <span className="text-xs bg-orange-500/10 text-orange-600 px-2 py-0.5 rounded-full font-medium">
            {batches.length + pendingQc.length}
          </span>
        </div>
        <p className="text-xs text-muted-foreground mb-4">
          Review QC inspections awaiting a manager decision and finished-goods batches awaiting
          approval. Approving a batch moves it to approved stock for billing; rejecting records the
          reason and can optionally create a rework order. QC quantities are never changed.
        </p>

        {inspection && (
          <Card
            id="qc-inspection-details"
            className="rounded-xl border border-primary/30 bg-card/60 p-5 mb-5 relative overflow-hidden"
          >
            <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/5 via-transparent to-primary/5 pointer-events-none" />
            <div className="relative">
              <div className="flex items-center gap-2 mb-4">
                <ShieldCheck className="h-4.5 w-4.5 text-emerald-600" />
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  Inspection Details
                </h2>
                <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-medium">
                  Selected inspection
                </span>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Product
                  </p>
                  <p className="text-sm font-semibold mt-0.5">{inspectionProductName}</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Inspector
                  </p>
                  <p className="text-sm font-medium mt-0.5">{inspection.inspectorName ?? "—"}</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Inspection date
                  </p>
                  <p className="text-sm font-medium mt-0.5">
                    {inspection.checked_at
                      ? formatDate(inspection.checked_at)
                      : formatDateTime(inspection.created_at)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Result
                  </p>
                  <p className="mt-0.5">
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                        (inspection.rejected_qty ?? 0) === 0
                          ? "bg-emerald-500/10 text-emerald-700"
                          : "bg-red-500/10 text-red-700"
                      }`}
                    >
                      {(inspection.rejected_qty ?? 0) === 0 ? "Pass" : "Fail"}
                    </span>
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                <div className="rounded-lg bg-secondary/40 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Total produced
                  </p>
                  <p className="text-lg font-semibold tabular-nums mt-0.5">
                    {fmtNum(inspection.total_produced ?? 0)}
                  </p>
                </div>
                <div className="rounded-lg bg-emerald-500/5 border border-emerald-500/10 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Passed
                  </p>
                  <p className="text-lg font-semibold tabular-nums mt-0.5 text-emerald-600">
                    {fmtNum(inspection.passed_qty ?? 0)}
                  </p>
                </div>
                <div className="rounded-lg bg-red-500/5 border border-red-500/10 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Rejected
                  </p>
                  <p className="text-lg font-semibold tabular-nums mt-0.5 text-red-500">
                    {fmtNum(inspection.rejected_qty ?? 0)}
                  </p>
                </div>
                <div className="rounded-lg bg-blue-500/5 border border-blue-500/10 p-3">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Delivered
                  </p>
                  <p className="text-lg font-semibold tabular-nums mt-0.5 text-blue-500">
                    {fmtNum(inspection.delivered_qty ?? 0)}
                  </p>
                </div>
              </div>

              {inspection.rejection_reason && (
                <p className="text-xs text-red-600 mb-1">
                  <span className="font-medium">Rejection reason:</span>{" "}
                  {inspection.rejection_reason}
                </p>
              )}
              {inspection.quality_notes && (
                <p className="text-xs text-muted-foreground mb-1">
                  <span className="font-medium">Inspection notes:</span> {inspection.quality_notes}
                </p>
              )}

              {inspectionPhotoCount > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5 mt-2"
                  onClick={() =>
                    setPhotoViewer({
                      ...inspection.photos,
                      title: `${inspectionProductName} — QC photos`,
                      caption: `Inspected ${
                        inspection.checked_at
                          ? formatDate(inspection.checked_at)
                          : formatDateTime(inspection.created_at)
                      }`,
                    })
                  }
                >
                  <Camera className="h-3.5 w-3.5" />
                  View QC photos ({inspectionPhotoCount})
                </Button>
              )}

              {(() => {
                const queueRow = historyRows.find((row: any) => row.id === inspection.id) ?? null;
                const decision = decisionByQc.get(inspection.id);
                if (decision) {
                  const rejected = decision.action === "qc_manager_rejected";
                  const accountsNote = accountsNotifiedByQc.get(inspection.id);
                  return (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                          rejected
                            ? "bg-red-500/10 text-red-700"
                            : "bg-emerald-500/10 text-emerald-700"
                        }`}
                      >
                        Manager {rejected ? "rejected" : "approved"}
                        {decision.created_at ? ` · ${formatDateTime(decision.created_at)}` : ""}
                      </span>
                      {!rejected &&
                        (accountsNote ? (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-emerald-500/10 text-emerald-700">
                            Accounts notified · {formatDateTime(accountsNote.created_at)}
                          </span>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5"
                            disabled={notifyAccountsMutation.isPending}
                            onClick={() =>
                              notifyAccountsMutation.mutate({
                                ...inspection,
                                productName: inspectionProductName,
                              })
                            }
                          >
                            <Send className="h-3.5 w-3.5" /> Notify Accounts
                          </Button>
                        ))}
                    </div>
                  );
                }
                if ((inspection.passed_qty ?? 0) <= 0) return null;
                const check = queueRow ?? { ...inspection, productName: inspectionProductName };
                return (
                  <div className="flex flex-wrap items-center justify-end gap-2 mt-3">
                    <Button
                      size="sm"
                      className="gap-1.5 bg-green-600 hover:bg-green-700"
                      disabled={qcDecisionMutation.isPending}
                      onClick={() => setQcAction({ kind: "approved", check })}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve QC
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 text-red-600 border-red-200 hover:bg-red-50"
                      disabled={qcDecisionMutation.isPending}
                      onClick={() => setQcAction({ kind: "rejected", check })}
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject QC
                    </Button>
                  </div>
                );
              })()}
            </div>
          </Card>
        )}

        {pendingQc.length > 0 && (
          <div className="mb-5">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground mb-2">
              QC Inspections Awaiting Manager Decision
            </h3>
            <div className="space-y-2">
              {pendingQc.map((row: any) => {
                const passed = (row.rejected_qty ?? 0) === 0;
                return (
                  <div
                    key={row.id}
                    className={`rounded-lg border p-3 ${
                      inspectionId === row.id
                        ? "border-primary/40 bg-primary/5 ring-1 ring-primary/20"
                        : "border-blue-500/20 bg-blue-500/5"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{row.productName}</span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                              passed
                                ? "bg-emerald-500/10 text-emerald-700"
                                : "bg-amber-500/10 text-amber-700"
                            }`}
                          >
                            {passed ? "Pass" : "Partial"}
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-blue-500/10 text-blue-600">
                            Awaiting decision
                          </span>
                          {!row.production_entry_id && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-amber-500/10 text-amber-700">
                              No linked entry
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">
                          {formatDate(row.checked_at)} · Passed {fmtNum(row.passed_qty ?? 0)} ·
                          Rejected {fmtNum(row.rejected_qty ?? 0)}
                          {row.productUnit ? ` ${row.productUnit}` : ""}
                          {row.notification
                            ? ` · Alert sent ${formatDateTime(row.notification.created_at)}`
                            : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() => {
                            setFocusedInspectionId(row.id);
                            requestAnimationFrame(() =>
                              document
                                .getElementById("qc-inspection-details")
                                ?.scrollIntoView({ behavior: "smooth", block: "start" }),
                            );
                          }}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" /> Details
                        </Button>
                        <Button
                          size="sm"
                          className="gap-1.5 bg-green-600 hover:bg-green-700"
                          disabled={qcDecisionMutation.isPending}
                          onClick={() => setQcAction({ kind: "approved", check: row })}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-red-600 border-red-200 hover:bg-red-50"
                          disabled={qcDecisionMutation.isPending}
                          onClick={() => setQcAction({ kind: "rejected", check: row })}
                        >
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="flex items-center justify-center py-10 text-muted-foreground">
            <Loader2 className="h-6 w-6 animate-spin mr-2" />
            Loading pending batches…
          </div>
        ) : isError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
            <p className="text-sm text-destructive">
              {batchesError instanceof Error
                ? batchesError.message
                : "Failed to load pending batches."}
            </p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </div>
        ) : batches.length === 0 ? (
          <div className="text-center py-8">
            <CheckCircle2 className="h-8 w-8 mx-auto text-emerald-500 mb-2" />
            <p className="text-sm font-medium">
              {pendingQc.length === 0
                ? "No QC inspections or finished-goods batches awaiting approval"
                : "No finished-goods batches awaiting approval"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              New finished-goods batches will appear here after production completes.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {batches.map((batch: any) => {
              const isReinspection = batch.qa_status === "pending_reinspection";
              const matchesInspection = !!inspection && inspection.product_id === batch.product_id;

              return (
                <div
                  key={batch.id}
                  className={`p-4 rounded-lg border transition-colors ${
                    matchesInspection
                      ? "bg-primary/5 border-primary/30"
                      : "bg-secondary/30 border-border/60"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm">
                          {batch.product?.name ?? "Unknown product"}
                        </span>
                        {batch.sub_product?.name && (
                          <span className="text-xs text-muted-foreground">
                            ({batch.sub_product.name})
                          </span>
                        )}
                        {matchesInspection && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-medium">
                            Same product as inspection
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                        <span className="font-mono">{batch.batch_number ?? "No batch number"}</span>
                        {batch.product?.product_code && (
                          <>
                            <span>·</span>
                            <span>Code: {batch.product.product_code}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <span
                      className={`text-xs px-2.5 py-1 rounded-full font-medium ${
                        isReinspection
                          ? "bg-blue-500/10 text-blue-600"
                          : "bg-orange-500/10 text-orange-600"
                      }`}
                    >
                      {statusLabel(batch.qa_status)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        {isReinspection ? "Rework qty" : "Produced qty"}
                      </p>
                      <p className="text-sm font-semibold tabular-nums">
                        {fmtNum(batch.quantity ?? 0)} {batch.product?.unit ?? ""}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        Produced at
                      </p>
                      <p className="text-sm">{formatDateTime(batch.produced_at)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        Order qty
                      </p>
                      <p className="text-sm tabular-nums">
                        {batch.production_order?.quantity != null
                          ? fmtNum(batch.production_order.quantity)
                          : "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        Branch
                      </p>
                      <p className="text-sm">{branchName || "—"}</p>
                    </div>
                  </div>

                  {batch.notes && (
                    <p className="text-xs text-muted-foreground mt-2 whitespace-pre-line">
                      <span className="font-medium">Batch notes:</span> {batch.notes}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2 mt-3">
                    <Button
                      size="sm"
                      className="gap-1.5 bg-green-600 hover:bg-green-700"
                      disabled={pendingBusy}
                      onClick={() => openAction("approve", batch)}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                    </Button>
                    {isReinspection ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5 text-amber-700 border-amber-300 hover:bg-amber-50"
                        disabled={pendingBusy}
                        onClick={() => openAction("rework", batch)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" /> Send for Rework
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5 text-red-600 border-red-200 hover:bg-red-50"
                        disabled={pendingBusy}
                        onClick={() => openAction("reject", batch)}
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Confirm manager decision for a QC inspection */}
      <Dialog open={!!qcAction} onOpenChange={(open) => !open && setQcAction(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {qcAction?.kind === "approved" ? "Approve this QC result?" : "Reject this QC result?"}
            </DialogTitle>
            <DialogDescription>
              {qcAction?.check?.productName ?? "Product"} ·{" "}
              {formatDate(qcAction?.check?.checked_at)}
            </DialogDescription>
          </DialogHeader>

          {qcAction?.kind === "approved" ? (
            <div className="space-y-2 text-sm">
              <p>
                Approve {fmtNum(qcAction.check.passed_qty ?? 0)} passed units for{" "}
                {qcAction.check.productName ?? "this product"}.
              </p>
              <p className="text-xs text-muted-foreground">
                The linked production entry is marked QC passed. QC quantities, stock, and
                finished-goods batches are not changed.
              </p>
              {!qcAction?.check?.production_entry_id && (
                <p className="text-xs text-amber-700">
                  No production entry is linked to this QC record, so only the manager decision will
                  be recorded.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <Label className="text-xs">Rejection reason</Label>
              <Textarea
                value={qcReason}
                onChange={(e) => setQcReason(e.target.value)}
                placeholder="Why is this QC result being rejected?"
                className="mt-1 text-sm"
                rows={3}
              />
              <p className="text-xs text-muted-foreground">
                The linked production entry is marked QC rejected. QC quantities and stock are not
                changed.
              </p>
              {!qcAction?.check?.production_entry_id && (
                <p className="text-xs text-amber-700">
                  No production entry is linked to this QC record, so only the manager decision will
                  be recorded.
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setQcAction(null)}
              disabled={qcDecisionMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={confirmQcDecision}
              disabled={qcDecisionMutation.isPending}
              className={
                qcAction?.kind === "approved"
                  ? "bg-green-600 hover:bg-green-700"
                  : "bg-red-600 hover:bg-red-700"
              }
            >
              {qcDecisionMutation.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              {qcAction?.kind === "approved" ? "Confirm Approval" : "Confirm Rejection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmation dialog for approve / reject / rework */}
      <Dialog open={!!action} onOpenChange={(open) => !open && setAction(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {action?.kind === "approve"
                ? "Approve this batch?"
                : action?.kind === "reject"
                  ? "Reject this batch?"
                  : "Send batch for rework?"}
            </DialogTitle>
            <DialogDescription>
              {action?.batch
                ? `${action.batch.product?.name ?? "Product"} — ${
                    action.batch.batch_number ?? "no batch number"
                  }`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {action?.kind === "approve" && (
            <div className="space-y-2 text-sm">
              <p>
                {fmtNum(action.batch.quantity ?? 0)} units will be approved and added to approved
                stock for billing.
              </p>
              <p className="text-xs text-muted-foreground">
                This uses the existing QA approval flow and does not modify recorded QC quantities.
              </p>
            </div>
          )}

          {action?.kind === "reject" && (
            <div className="space-y-3">
              <div>
                <Label className="text-xs">Rejection reason</Label>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Why is this batch being rejected?"
                  className="mt-1 text-sm"
                  rows={3}
                />
              </div>
              <div>
                <Label className="text-xs">Rework quantity (optional)</Label>
                <Input
                  type="number"
                  min={0}
                  max={action.batch.quantity ?? 0}
                  value={reworkQty}
                  onChange={(e) => setReworkQty(Number(e.target.value))}
                  className="mt-1"
                />
                <p className="text-[10px] text-muted-foreground mt-1">
                  0 means no rework order. Maximum {fmtNum(action.batch.quantity ?? 0)} units.
                </p>
              </div>
            </div>
          )}

          {action?.kind === "rework" && (
            <div className="space-y-3">
              <div>
                <Label className="text-xs">Rework reason</Label>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Why does this batch need rework?"
                  className="mt-1 text-sm"
                  rows={3}
                />
              </div>
              <div>
                <Label className="text-xs">Rework quantity</Label>
                <Input
                  type="number"
                  min={1}
                  max={action.batch.quantity ?? 0}
                  value={reworkQty}
                  onChange={(e) => setReworkQty(Number(e.target.value))}
                  className="mt-1"
                />
                <p className="text-[10px] text-muted-foreground mt-1">
                  Passed:{" "}
                  {fmtNum(Math.max(0, (action.batch.quantity ?? 0) - (Number(reworkQty) || 0)))} ·
                  Rework: {fmtNum(Math.max(0, Number(reworkQty) || 0))}
                </p>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setAction(null)} disabled={pendingBusy}>
              Cancel
            </Button>
            <Button
              onClick={confirmAction}
              disabled={pendingBusy}
              className={
                action?.kind === "approve"
                  ? "bg-green-600 hover:bg-green-700"
                  : action?.kind === "reject"
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-amber-600 hover:bg-amber-700"
              }
            >
              {pendingBusy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              {action?.kind === "approve"
                ? "Confirm Approval"
                : action?.kind === "reject"
                  ? "Confirm Rejection"
                  : "Confirm Rework"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* QC photo viewer */}
      <Dialog open={!!photoViewer} onOpenChange={() => setPhotoViewer(null)}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{photoViewer?.title ?? "QC Photos"}</DialogTitle>
            {photoViewer?.caption && <DialogDescription>{photoViewer.caption}</DialogDescription>}
          </DialogHeader>
          {photoViewer && (
            <div className="space-y-4">
              {photoViewer.before.length > 0 && (
                <div>
                  <h3 className="text-sm font-medium mb-2">
                    Before QC ({photoViewer.before.length})
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {photoViewer.before.map((url, i) => (
                      <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                        <img
                          src={url}
                          alt={`Before ${i + 1}`}
                          className="h-40 w-40 object-cover rounded-lg border cursor-pointer hover:opacity-80"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = "none";
                          }}
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}
              {photoViewer.after.length > 0 && (
                <div>
                  <h3 className="text-sm font-medium mb-2">
                    After QC ({photoViewer.after.length})
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {photoViewer.after.map((url, i) => (
                      <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                        <img
                          src={url}
                          alt={`After ${i + 1}`}
                          className="h-40 w-40 object-cover rounded-lg border cursor-pointer hover:opacity-80"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = "none";
                          }}
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}
              {photoViewer.rejection.length > 0 && (
                <div>
                  <h3 className="text-sm font-medium mb-2 text-destructive">
                    Rejection Photos ({photoViewer.rejection.length})
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {photoViewer.rejection.map((url, i) => (
                      <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                        <img
                          src={url}
                          alt={`Rejection ${i + 1}`}
                          className="h-40 w-40 object-cover rounded-lg border border-destructive/30 cursor-pointer hover:opacity-80"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = "none";
                          }}
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}
              {photoViewer.before.length === 0 &&
                photoViewer.after.length === 0 &&
                photoViewer.rejection.length === 0 && (
                  <p className="text-sm text-muted-foreground">No photos recorded.</p>
                )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
