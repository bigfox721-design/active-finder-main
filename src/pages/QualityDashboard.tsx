import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { KpiCard } from "@/components/KpiCard";
import { BranchBadge } from "@/components/BranchBadge";
import { NotificationBell } from "@/components/NotificationBell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { useAuth } from "@/hooks/useAuth";
import { useProfile } from "@/hooks/useProfile";
import { useActivityLogs } from "@/hooks/useActivityLog";
import { useRole } from "@/hooks/useRole";
import { todayISO, fmtNum } from "@/lib/format";
import { Link, useNavigate } from "@/lib/router-shim";
import {
  ClipboardCheck,
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  RotateCcw,
  ShieldAlert,
  Download,
  Activity,
  TrendingUp,
  BarChart3,
  Search,
  Play,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { PieChart, Pie, Cell, Tooltip, Legend, ResponsiveContainer } from "recharts";

type QcStatus = "done" | "pending" | "partial" | "failed";

type ProductionQcRow = {
  id: string;
  productId: string;
  productName: string;
  date: string;
  produced: number;
  checked: number;
  rejected: number;
  awaiting: number;
  qcStatus: QcStatus;
};

type QualityActivityRow = {
  id: string;
  action: string;
  description: string;
  userName: string;
  createdAt: string;
  productId: string | null;
};

// Only quality-domain activity actions belong in the "Recent Quality Activity" feed.
// Production-domain entries (entry_created / entry_updated / production_update_added / PRODUCTION_*) are excluded.
const isQualityActivity = (action: string | null | undefined) => {
  const a = (action ?? "").trim().toUpperCase();
  if (!a) return false;
  return (
    a.startsWith("QA") ||
    a.startsWith("QC") ||
    a.startsWith("QUALITY") ||
    a.startsWith("REWORK") ||
    a.startsWith("REINSPECTION") ||
    a.startsWith("REJECTED_STOCK")
  );
};

// Semantic badge colour for quality activity actions.
const activityToneClass = (action: string) => {
  const a = (action ?? "").toUpperCase();
  if (a.includes("REJECT")) return "border-transparent bg-red-500/10 text-red-600";
  if (a.includes("REWORK") || a.includes("REINSPECTION"))
    return "border-transparent bg-amber-500/10 text-amber-600";
  if (a.includes("PASS") || a.includes("APPROVED") || a.includes("COMPLETED"))
    return "border-transparent bg-emerald-500/10 text-emerald-600";
  if (a.includes("QUALITY") || a.includes(" QA") || a.includes(" QC"))
    return "border-transparent bg-blue-500/10 text-blue-600";
  return "border-transparent bg-muted text-muted-foreground";
};

const chartTooltipStyle = {
  background: "hsl(var(--popover))",
  border: "1px solid hsl(var(--border))",
  borderRadius: 12,
  fontSize: 12,
  color: "hsl(var(--popover-foreground))",
  padding: "8px 12px",
};

const QualityPieTooltip = ({ active, payload }: any) => {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div style={chartTooltipStyle}>
      <div className="font-semibold">{p.name}</div>
      <div>
        {fmtNum(p.value)} ({p.percentage}%)
      </div>
    </div>
  );
};

export default function QualityDashboard() {
  const { branchId } = useBranch();
  const { user } = useAuth();
  const { data: profile } = useProfile();
  const { role } = useRole();
  const navigate = useNavigate();
  const [selectedDate, setSelectedDate] = useState(todayISO());

  const { data: checks = [], isLoading } = useQuery({
    queryKey: ["quality_checks", branchId, selectedDate],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("quality_checks")
        .select("*")
        .eq("branch_id", branchId!)
        .eq("checked_at", selectedDate)
        .order("created_at", { ascending: false });
      if (error) throw error;

      const rows: any[] = data ?? [];
      const productIds: string[] = [
        ...new Set((rows ?? []).map((r: any) => (r.product_id ?? "") as string)),
      ];
      const { data: prods } = await supabase
        .from("products")
        .select("id, name, code")
        .in("id", productIds);
      const { data: subs } = await supabase
        .from("sub_products")
        .select("id, name, product_id, code")
        .in("id", productIds);
      const prodMap = new Map<string, string>((prods ?? []).map((p: any) => [p.id, p.name]));
      const parentIds = [...new Set((subs ?? []).map((s: any) => s.product_id).filter(Boolean))];
      if (parentIds.length > 0) {
        const { data: parentProds } = await supabase
          .from("products")
          .select("id, name, code")
          .in("id", parentIds);
        (parentProds ?? []).forEach((p: any) => prodMap.set(p.id, p.name));
      }
      const subMap = new Map<string, { name: string; parentName: string }>(
        (subs ?? []).map((s: any) => [
          s.id,
          { name: s.name, parentName: prodMap.get(s.product_id) ?? "" },
        ]),
      );

      return rows.map((row: any) => {
        const sub = subMap.get(row.product_id);
        return {
          ...row,
          displayName: sub
            ? `${sub.name} (${sub.parentName})`
            : (prodMap.get(row.product_id) ?? row.product_id),
        };
      });
    },
  });

  const { data: pendingEntries = [] } = useQuery({
    queryKey: ["pending_qc", branchId, selectedDate],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("production_entries")
        .select("id, product_id, completed_qty, entry_date, product:products(name)")
        .eq("branch_id", branchId!)
        .eq("entry_date", selectedDate);
      if (error) throw error;
      return (data ?? []) as {
        id: string;
        product_id: string;
        completed_qty: number;
        entry_date: string;
        product: { name: string } | null;
      }[];
    },
  });

  const { data: todayChecks = [] } = useQuery({
    queryKey: ["quality_checks_today", branchId, selectedDate],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("quality_checks")
        .select("product_id, passed_qty, rejected_qty")
        .eq("branch_id", branchId!)
        .eq("checked_at", selectedDate);
      if (error) throw error;
      return (data ?? []) as { product_id: string; passed_qty: number; rejected_qty: number }[];
    },
  });

  const { data: pastEntries = [] } = useQuery({
    queryKey: ["past_production_no_qc", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const cutoff = yesterday.toISOString().slice(0, 10);

      const { data: entries, error: eErr } = await (supabase as any)
        .from("production_entries")
        .select("id, product_id, completed_qty, entry_date, product:products(name)")
        .eq("branch_id", branchId!)
        .lt("entry_date", cutoff)
        .gt("completed_qty", 0)
        .order("entry_date", { ascending: false });
      if (eErr) throw eErr;

      if (!entries?.length) return [];

      const allProductIds = [...new Set(entries.map((e: any) => e.product_id))];
      const { data: checks } = await (supabase as any)
        .from("quality_checks")
        .select("product_id, checked_at, passed_qty, rejected_qty, delivered_qty")
        .eq("branch_id", branchId!)
        .in("product_id", allProductIds);

      const checkMap = new Map<string, number>();
      for (const c of (checks ?? []) as any[]) {
        const total = (c.passed_qty ?? 0) + (c.rejected_qty ?? 0) + (c.delivered_qty ?? 0);
        const key = `${c.product_id}|${c.checked_at}`;
        checkMap.set(key, (checkMap.get(key) ?? 0) + total);
      }

      return entries
        .filter((e: any) => {
          const key = `${e.product_id}|${e.entry_date}`;
          const checked = checkMap.get(key) ?? 0;
          return checked < (e.completed_qty ?? 0);
        })
        .map((e: any) => {
          const key = `${e.product_id}|${e.entry_date}`;
          const checked = checkMap.get(key) ?? 0;
          return {
            id: e.id,
            productId: e.product_id,
            productName: (e.product as any)?.name ?? e.product_id,
            date: e.entry_date,
            produced: e.completed_qty ?? 0,
            checked,
            remaining: (e.completed_qty ?? 0) - checked,
          };
        });
    },
  });

  const { data: reworkPending = [] } = useQuery({
    queryKey: ["rework_pending", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("rework_orders")
        .select("*, products!inner(name), sub_products(name)")
        .eq("branch_id", branchId!)
        .in("status", ["pending", "in_progress"]);
      if (error) throw error;
      return (data ?? []).map((r: any) => ({
        ...r,
        product_name: r.products?.name ?? "Unknown",
        sub_product_name: r.sub_products?.name,
      }));
    },
  });

  const { data: pendingReinspection = [] } = useQuery({
    queryKey: ["pending_reinspection", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("finished_goods")
        .select("*, products!inner(name), sub_products(name)")
        .eq("branch_id", branchId!)
        .eq("qa_status", "pending_reinspection");
      if (error) throw error;
      return (data ?? []).map((fg: any) => ({
        ...fg,
        product_name: fg.products?.name ?? "Unknown",
        sub_product_name: fg.sub_products?.name,
      }));
    },
  });

  const { data: prods = [] } = useQuery({
    queryKey: ["products", "qc-dashboard", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("products")
        .select("id, name, code")
        .order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string; code: string | null }[];
    },
  });

  const { data: managerReviews = [] } = useQuery({
    queryKey: ["manager_exceptions", branchId, "quality_pending"],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("manager_exceptions")
        .select("id, exception_type, module, product_id, quantity, reason, status")
        .eq("branch_id", branchId!)
        .eq("status", "pending");
      if (error) throw error;
      return (data ?? []).filter((e: any) => e?.module === "quality");
    },
  });

  const { data: finishedGoods = [] } = useQuery({
    queryKey: ["finished_goods", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("finished_goods")
        .select(
          "id, product_id, sub_product_id, quantity, qa_status, batch_number, produced_at, production_order_id",
        )
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
  });

  const { data: activityLogs = [] } = useActivityLogs(50);

  const checkedQtyMap = new Map<string, number>();
  const rejectedQtyMap = new Map<string, number>();
  for (const c of todayChecks) {
    const total = (c.passed_qty ?? 0) + (c.rejected_qty ?? 0);
    checkedQtyMap.set(c.product_id, (checkedQtyMap.get(c.product_id) ?? 0) + total);
    rejectedQtyMap.set(
      c.product_id,
      (rejectedQtyMap.get(c.product_id) ?? 0) + (c.rejected_qty ?? 0),
    );
  }

  const productionStatus: ProductionQcRow[] = pendingEntries.map((entry: any) => {
    const produced = entry.completed_qty ?? 0;
    const checked = checkedQtyMap.get(entry.product_id) ?? 0;
    const rejected = rejectedQtyMap.get(entry.product_id) ?? 0;
    const qcStatus: QcStatus =
      produced <= 0
        ? "pending"
        : checked <= 0
          ? "pending"
          : checked < produced
            ? "partial"
            : rejected > 0
              ? "failed"
              : "done";
    return {
      id: entry.id,
      productId: entry.product_id,
      productName: (entry.product as any)?.name ?? entry.product_id,
      date: entry.entry_date,
      produced,
      checked,
      rejected,
      awaiting: Math.max(produced - checked, 0),
      qcStatus,
    };
  });

  const stats = {
    totalChecks: checks.length,
    passed: checks.filter((c: any) => (c.rejected_qty ?? 0) === 0).length,
    failed: checks.filter((c: any) => (c.rejected_qty ?? 0) > 0).length,
    pending: productionStatus.filter((p) => p.qcStatus === "pending").length,
    withoutQC: productionStatus.filter((p) => p.qcStatus === "pending" || p.qcStatus === "partial")
      .length,
    overdueQC: pastEntries.length,
  };

  const qualityPerformance = useMemo(() => {
    const sorted = [...checks].sort(
      (a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    const sawRejection = new Set<string>();
    let inspected = 0;
    let accepted = 0;
    let rejected = 0;
    for (const c of sorted) {
      const pid = (c.product_id ?? "") as string;
      const isReinspection = sawRejection.has(pid);
      const passedQty = c.passed_qty ?? 0;
      const rejectedQty = c.rejected_qty ?? 0;
      if (c.rejected_qty > 0) sawRejection.add(pid);
      if (isReinspection) continue;
      inspected += passedQty + rejectedQty;
      accepted += passedQty;
      rejected += rejectedQty;
    }
    const fpy = inspected > 0 ? (accepted / inspected) * 100 : 0;
    const rejectionRate = inspected > 0 ? (rejected / inspected) * 100 : 0;
    return {
      inspected,
      accepted,
      rejected,
      fpy: Math.round(fpy * 10) / 10,
      rejectionRate: Math.round(rejectionRate * 10) / 10,
    };
  }, [checks]);

  const qualityIssues = useMemo(() => {
    const map = new Map<string, { reason: string; rejectedQty: number; checks: number }>();
    for (const c of checks) {
      const reason = c?.rejection_reason;
      if (!reason) continue;
      const cur = map.get(reason) ?? { reason, rejectedQty: 0, checks: 0 };
      cur.rejectedQty += c.rejected_qty ?? 0;
      cur.checks += 1;
      map.set(reason, cur);
    }
    const rows = Array.from(map.values()).sort((a, b) => b.rejectedQty - a.rejectedQty);
    const totalRejected = rows.reduce((s: number, r) => s + r.rejectedQty, 0);
    const repeated = rows.filter((r) => r.checks > 1);
    const rejectedChecks = checks.filter((c: any) => (c.rejected_qty ?? 0) > 0).length;
    return { rows, totalRejected, repeated, rejectedChecks };
  }, [checks]);

  const productInfoMap = useMemo(() => {
    const m = new Map<string, { name: string; code: string | null }>();
    for (const p of prods ?? []) m.set(p.id, { name: p.name, code: p.code ?? null });
    return m;
  }, [prods]);

  const qualityPieData = useMemo(() => {
    if (!checks || checks.length === 0) return [];
    let totalPassed = 0;
    let totalRejected = 0;
    for (const c of checks) {
      totalPassed += c.passed_qty ?? 0;
      totalRejected += c.rejected_qty ?? 0;
    }
    const total = totalPassed + totalRejected;
    const pctOf = (v: number, t: number) => (t > 0 ? Math.round((v / t) * 1000) / 10 : 0);
    return [
      { name: "Passed", value: totalPassed, percentage: pctOf(totalPassed, total) },
      { name: "Rejected", value: totalRejected, percentage: pctOf(totalRejected, total) },
    ];
  }, [checks]);

  const stockStatus = useMemo(() => {
    const sums = { pending: 0, passed: 0, rejected: 0 };
    for (const fg of finishedGoods) {
      const q = fg?.qa_status;
      const qty = fg?.quantity ?? 0;
      if (q === "pending") sums.pending += qty;
      else if (q === "passed") sums.passed += qty;
      else if (q === "rejected") sums.rejected += qty;
    }
    return sums;
  }, [finishedGoods]);

  const activityRows = useMemo<QualityActivityRow[]>(
    () =>
      (activityLogs ?? [])
        .filter((a: any) => isQualityActivity(a?.action))
        .filter((a: any) => String(a?.created_at ?? "").slice(0, 10) === selectedDate)
        .map((a: any) => ({
          id: a.id,
          action: a.action,
          description: a.description,
          userName: a.user_name ?? "Unknown",
          createdAt: a.created_at,
          productId: a.product_id,
        }))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [activityLogs, selectedDate],
  );

  const reworkQty = reworkPending.reduce((s: number, r: any) => s + (r?.rework_qty ?? 0), 0);
  const managerReviewRequired = managerReviews.length;

  const displayName = profile?.display_name || user?.email?.split("@")[0] || "User";
  const initials = displayName.slice(0, 2).toUpperCase();
  const isToday = selectedDate === todayISO();

  const exportDashboard = () => {
    const rows: any[] = [];
    for (const c of checks) {
      rows.push({
        Date: c.checked_at,
        Product: (c as any).products?.name ?? c.displayName ?? "",
        Total: (c.passed_qty ?? 0) + (c.rejected_qty ?? 0) + (c.delivered_qty ?? 0),
        Passed: c.passed_qty,
        Rejected: c.rejected_qty,
        Status: c.rejected_qty === 0 ? "Pass" : "Fail",
        Notes: c.quality_notes ?? "",
      });
    }
    if (rows.length === 0) return toast.error("No data to export");
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Quality Dashboard");
    XLSX.writeFile(wb, `quality-dashboard-${selectedDate}.xlsx`);
    toast.success("Dashboard exported to Excel");
  };

  const [qcStatusFilter, setQcStatusFilter] = useState<string>("all");
  const [qcSearch, setQcSearch] = useState("");
  const [showAllActivity, setShowAllActivity] = useState(false);

  const qcRows = useMemo(() => {
    const text = qcSearch.trim().toLowerCase();
    return productionStatus.filter((p) => {
      if (qcStatusFilter !== "all" && p.qcStatus !== qcStatusFilter) return false;
      if (!text) return true;
      const code = productInfoMap.get(p.productId)?.code ?? "";
      return (
        String(p.productName ?? "")
          .toLowerCase()
          .includes(text) || code.toLowerCase().includes(text)
      );
    });
  }, [productionStatus, qcStatusFilter, qcSearch, productInfoMap]);

  if (isLoading) {
    return (
      <AppShell>
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  const kpiCards: Array<{
    label: string;
    value: string | number;
    sub?: string;
    icon: any;
    tone: "default" | "success" | "danger" | "accent" | "warning";
  }> = [
    {
      label: isToday ? "Total Checks Today" : "Total Checks",
      value: stats.totalChecks,
      icon: ClipboardCheck,
      tone: "default",
      sub: isToday ? "Inspections logged today" : "Inspections logged",
    },
    {
      label: "Pending QC",
      value: stats.pending,
      icon: Clock,
      tone: stats.pending > 0 ? "warning" : "default",
      sub: "Awaiting inspection",
    },
    {
      label: "Without QC",
      value: stats.withoutQC,
      icon: AlertTriangle,
      tone: stats.withoutQC > 0 ? "danger" : "default",
      sub: "Production without QC",
    },
    {
      label: "Overdue (No QC)",
      value: stats.overdueQC,
      icon: Clock,
      tone: stats.overdueQC > 0 ? "danger" : "default",
      sub: "Past due inspections",
    },
    {
      label: "Passed",
      value: qualityPerformance.accepted,
      icon: CheckCircle2,
      tone: "success",
      sub: "Inspected & accepted",
    },
    {
      label: "Failed",
      value: qualityPerformance.rejected,
      icon: XCircle,
      tone: qualityPerformance.rejected > 0 ? "danger" : "default",
      sub: "Inspected & rejected",
    },
  ];

  const workflowCards: Array<{
    label: string;
    value: number;
    sub: string;
    icon: any;
    tone: "default" | "warning";
  }> = [
    {
      label: "Rework Pending",
      value: reworkPending.length,
      sub: `${fmtNum(reworkQty)} units in rework`,
      icon: RotateCcw,
      tone: reworkPending.length > 0 ? "warning" : "default",
    },
    {
      label: "Pending Reinspection",
      value: pendingReinspection.length,
      sub: "Awaiting reinspection",
      icon: ClipboardCheck,
      tone: pendingReinspection.length > 0 ? "warning" : "default",
    },
    {
      label: "Manager Review Required",
      value: managerReviewRequired,
      sub: "Quality approvals pending",
      icon: ShieldAlert,
      tone: managerReviewRequired > 0 ? "warning" : "default",
    },
  ];

  const performanceCards: Array<{
    label: string;
    value: string | number;
    sub: string;
    icon: any;
    tone: "default" | "success" | "danger";
  }> = [
    {
      label: "First-Pass Yield",
      value: `${qualityPerformance.fpy}%`,
      sub: `${fmtNum(qualityPerformance.accepted)} accepted · ${fmtNum(qualityPerformance.inspected)} inspected`,
      icon: TrendingUp,
      tone: "success",
    },
    {
      label: "Total Inspected",
      value: fmtNum(qualityPerformance.inspected),
      sub: "Units inspected",
      icon: ClipboardCheck,
      tone: "default",
    },
    {
      label: "Accepted",
      value: fmtNum(qualityPerformance.accepted),
      sub: "Inspected & accepted",
      icon: CheckCircle2,
      tone: "success",
    },
    {
      label: "Rejected",
      value: fmtNum(qualityPerformance.rejected),
      sub: "Inspected & rejected",
      icon: XCircle,
      tone: qualityPerformance.rejected > 0 ? "danger" : "default",
    },
    {
      label: "Rejection Rate",
      value: `${qualityPerformance.rejectionRate}%`,
      sub: "Rejected / inspected",
      icon: AlertTriangle,
      tone: qualityPerformance.rejectionRate > 0 ? "danger" : "default",
    },
  ];

  return (
    <AppShell>
      {/* ============ HEADER ============ */}
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Quality Control
            </p>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
              Live
            </span>
          </div>
          <h1 className="font-display text-3xl md:text-4xl font-bold tracking-tight mt-1.5 text-gradient">
            Quality <span className="text-gradient">Dashboard</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {new Date(`${selectedDate}T00:00:00`).toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <BranchBadge />
          <NotificationBell />
          <Button variant="outline" size="sm" onClick={exportDashboard} className="gap-1">
            <Download className="h-3.5 w-3.5" /> Export
          </Button>
          <Link
            to="/profile"
            className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs font-medium hover:bg-secondary/50 transition-colors"
            title={displayName}
          >
            {profile?.avatar_url ? (
              <img
                src={profile.avatar_url}
                alt={displayName}
                className="h-5 w-5 rounded-full object-cover ring-1 ring-primary/40"
              />
            ) : (
              <span className="h-5 w-5 rounded-full bg-primary/15 grid place-items-center text-[10px] font-semibold text-primary">
                {initials}
              </span>
            )}
            <span className="hidden sm:inline">{displayName}</span>
            <span className="sm:hidden uppercase text-[10px] tracking-wider text-muted-foreground">
              {role?.name || "Quality"}
            </span>
          </Link>
        </div>
      </header>

      {/* ============ PRIMARY QUALITY KPI CARDS ============ */}
      <div className="mb-6 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        {kpiCards.map((k) => (
          <KpiCard
            key={k.label}
            label={k.label}
            value={k.value}
            icon={k.icon}
            tone={k.tone}
            sub={k.sub}
          />
        ))}
      </div>

      {/* ============ QUALITY OUTCOME CHART ============ */}
      <section className="mb-6">
        <div className="flex items-center gap-2 mb-4">
          <BarChart3 className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Quality Outcome
          </h2>
        </div>
        <Card className="glass rounded-2xl p-5">
          <div className="h-72 w-full">
            {qualityPieData.length === 0 ? (
              <div className="h-full w-full flex items-center justify-center text-sm text-muted-foreground">
                No quality checks recorded for {selectedDate}.
              </div>
            ) : (
              <ResponsiveContainer>
                <PieChart>
                  <Pie
                    data={qualityPieData}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={60}
                    outerRadius={100}
                    paddingAngle={qualityPieData.length > 1 ? 3 : 0}
                    isAnimationActive={false}
                  >
                    {qualityPieData.map((_, i) => (
                      <Cell key={i} fill={i === 0 ? "hsl(142 71% 45%)" : "hsl(0 84% 60%)"} />
                    ))}
                  </Pie>
                  <Tooltip content={<QualityPieTooltip />} />
                  <Legend
                    wrapperStyle={{ fontSize: 12 }}
                    formatter={(value: string, _e: any, i: number) => {
                      const d = qualityPieData[i];
                      return d ? `${value}: ${fmtNum(d.value)} (${d.percentage}%)` : value;
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>
      </section>

      {/* ============ PRODUCTION QC STATUS ============ */}
      <section className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Production QC Status
            </h2>
            <Badge variant="outline" className="text-[10px] text-muted-foreground">
              {qcRows.length}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={qcSearch}
                onChange={(e) => setQcSearch(e.target.value)}
                placeholder="Search product name or code..."
                className="pl-8 h-8 w-56 text-xs"
              />
            </div>
            <Select value={qcStatusFilter} onValueChange={setQcStatusFilter}>
              <SelectTrigger className="h-8 w-36 text-xs">
                <SelectValue placeholder="QC status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="partial">On Process</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="done">Done</SelectItem>
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const pendingRow = [...qcRows].reverse().find((r) => r.qcStatus !== "done");
                if (!pendingRow) return;
                const params = new URLSearchParams();
                params.set("product_name", pendingRow.productName);
                params.set("entry_date", pendingRow.date);
                params.set("completed_qty", String(pendingRow.produced));
                navigate(`/quality-checks?${params.toString()}`);
              }}
            >
              <Play className="h-3 w-3" /> Record QC
            </Button>
          </div>
        </div>
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5">
          {qcRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border/60 p-8 text-center text-sm text-muted-foreground">
              No production QC records found for the selected filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/60 text-xs font-medium text-muted-foreground">
                    <th className="text-left py-2.5 px-3">Product</th>
                    <th className="text-left py-2.5 px-3">Production Date</th>
                    <th className="text-right py-2.5 px-3">Produced Qty</th>
                    <th className="text-right py-2.5 px-3">QC Checked</th>
                    <th className="text-right py-2.5 px-3">Rejected Qty</th>
                    <th className="text-right py-2.5 px-3">Pending Qty</th>
                    <th className="text-center py-2.5 px-3">QC Status</th>
                    <th className="text-right py-2.5 px-3">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {qcRows.map((row) => {
                    return (
                      <tr
                        key={row.id}
                        className="border-b border-border/50 last:border-0 hover:bg-secondary/40"
                      >
                        <td className="py-2.5 px-3 font-medium">{row.productName}</td>
                        <td className="py-2.5 px-3 text-muted-foreground">{row.date}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {fmtNum(row.produced)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {fmtNum(row.checked)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {fmtNum(row.rejected)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {fmtNum(row.awaiting)}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <Badge
                            variant="outline"
                            className={`text-[10px] font-medium ${
                              row.qcStatus === "done"
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600"
                                : row.qcStatus === "partial"
                                  ? "border-warning/40 bg-warning/10 text-warning"
                                  : "border-destructive/40 bg-destructive/10 text-destructive"
                            }`}
                          >
                            {row.qcStatus === "done"
                              ? "Done"
                              : row.qcStatus === "partial"
                                ? "On Process"
                                : row.qcStatus === "failed"
                                  ? "Failed"
                                  : "Pending"}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              const params = new URLSearchParams();
                              params.set("product_name", row.productName);
                              params.set("entry_date", row.date);
                              params.set("completed_qty", String(row.produced));
                              navigate(`/quality-checks?${params.toString()}`);
                            }}
                          >
                            <Play className="h-3 w-3" /> Record QC
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </section>

      {/* ============ QUALITY ISSUES ANALYSIS ============ */}
      <section className="mb-6">
        <div className="flex items-center gap-2 mb-4">
          <BarChart3 className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Quality Issues Analysis
          </h2>
        </div>
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5">
          {qualityIssues.rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border/60 p-8 text-center text-sm text-muted-foreground">
              No quality issues recorded for {selectedDate}.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
                <span>
                  Rejected checks:{" "}
                  <span className="font-semibold text-foreground tabular-nums">
                    {fmtNum(qualityIssues.rejectedChecks)}
                  </span>
                </span>
                <span>
                  Rejected quantity:{" "}
                  <span className="font-semibold text-foreground tabular-nums">
                    {fmtNum(qualityIssues.totalRejected)}
                  </span>
                </span>
                <span>
                  Repeated defects:{" "}
                  <span className="font-semibold text-foreground tabular-nums">
                    {qualityIssues.repeated.length}
                  </span>
                </span>
              </div>
              <div className="space-y-2">
                {qualityIssues.rows.slice(0, 8).map((r) => {
                  const max = qualityIssues.rows[0]?.rejectedQty || 1;
                  const widthPct = Math.max(4, Math.round((r.rejectedQty / max) * 100));
                  return (
                    <div key={r.reason} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">{r.reason}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {fmtNum(r.rejectedQty)} unit{r.rejectedQty > 1 ? "s" : ""} · {r.checks}{" "}
                          check{r.checks > 1 ? "s" : ""}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-secondary overflow-hidden">
                        <div
                          className="h-full rounded-full bg-destructive/70"
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
      </section>

      {/* ============ RECENT QUALITY ACTIVITY ============ */}
      <section className="mb-6">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Recent Quality Activity
            </h2>
          </div>
          {activityRows.length > 10 && (
            <Button variant="ghost" size="sm" onClick={() => setShowAllActivity((v) => !v)}>
              {showAllActivity ? "Show Less" : "View All"}
            </Button>
          )}
        </div>
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5">
          {activityRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border/60 p-8 text-center text-sm text-muted-foreground">
              No quality activity recorded yet.
            </div>
          ) : (
            <div className="space-y-2">
              {(showAllActivity ? activityRows : activityRows.slice(0, 10)).map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-background/40 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm">{a.description}</p>
                    <p className="text-xs text-muted-foreground">
                      {a.userName} · {new Date(a.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <Badge
                    variant="outline"
                    className={`text-[10px] font-medium uppercase ${activityToneClass(a.action)}`}
                  >
                    {a.action}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      </section>
    </AppShell>
  );
}
