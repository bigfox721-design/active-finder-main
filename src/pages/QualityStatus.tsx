import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useQualityChecks, useQualityDashboard } from "@/hooks/useQualityChecks";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useNavigate } from "@/lib/router-shim";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Truck,
  BarChart3,
  ShieldCheck,
  RefreshCw,
  Factory,
  Clock,
  ClipboardCheck,
} from "lucide-react";
import { fmtNum, todayISO } from "@/lib/format";
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  Tooltip,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const COLORS = {
  passed: "#10b981",
  rejected: "#ef4444",
  pending: "#e5e7eb",
};

function ReworkOrdersSection({ branchId }: { branchId: string | null }) {
  const { data: reworkOrders = [], isLoading } = useQuery({
    queryKey: ["rework_orders_status", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("rework_orders")
        .select("*, product:products(name, unit), sub_product:sub_products(name)")
        .in("status", ["pending", "in_progress"])
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

  if (isLoading || reworkOrders.length === 0) return null;

  return (
    <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <RefreshCw className="h-4.5 w-4.5 text-amber-500" />
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          Rework Orders — In Production
        </h2>
        <span className="text-xs bg-amber-500/10 text-amber-600 px-2 py-0.5 rounded-full font-medium">
          {reworkOrders.length}
        </span>
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        Batches rejected with rework instructions. Production will complete rework and send back to
        QA.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="text-left py-2 px-3">Product</th>
              <th className="text-center py-2 px-3">Cycle</th>
              <th className="text-right py-2 px-3">Rework Qty</th>
              <th className="text-left py-2 px-3">Reason</th>
              <th className="text-center py-2 px-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {reworkOrders.map((ro: any) => (
              <tr key={ro.id} className="border-b last:border-0 hover:bg-amber-500/5">
                <td className="py-2.5 px-3">
                  <span className="font-medium">{ro.product?.name ?? "Unknown"}</span>
                  {ro.sub_product && (
                    <span className="text-xs text-muted-foreground ml-1">
                      ({ro.sub_product.name})
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-center">
                  <span className="text-xs px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 font-medium">
                    C{ro.rework_cycle ?? 1}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-amber-600">
                  {ro.rework_qty}
                </td>
                <td className="py-2.5 px-3 text-xs text-muted-foreground max-w-[200px] truncate">
                  {ro.rework_reason ?? "—"}
                </td>
                <td className="py-2.5 px-3 text-center">
                  {ro.status === "pending" ? (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">
                      Awaiting Production
                    </span>
                  ) : (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600">
                      In Progress
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function QAPendingBatchesSection({ branchId }: { branchId: string | null }) {
  const { data: batches = [], isLoading } = useQuery({
    queryKey: ["finished_goods_pending_status", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("finished_goods")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .eq("qa_status", "pending")
        .order("produced_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

  if (isLoading) return null;
  if (batches.length === 0) return null;

  return (
    <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <Factory className="h-4.5 w-4.5 text-orange-500" />
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          QA Pending — Production Batches
        </h2>
        <span className="text-xs bg-orange-500/10 text-orange-600 px-2 py-0.5 rounded-full font-medium">
          {batches.length}
        </span>
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        Batches produced and awaiting quality inspection.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="text-left py-2 px-3">Batch</th>
              <th className="text-left py-2 px-3">Product</th>
              <th className="text-right py-2 px-3">Produced</th>
              <th className="text-right py-2 px-3">Order Qty</th>
              <th className="text-left py-2 px-3">Produced At</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b: any) => (
              <tr key={b.id} className="border-b last:border-0 hover:bg-orange-500/5">
                <td className="py-2.5 px-3 text-xs font-mono text-muted-foreground">
                  {b.batch_number ?? "—"}
                </td>
                <td className="py-2.5 px-3">
                  <span className="font-medium">{b.product?.name ?? "Unknown"}</span>
                  {b.sub_product && (
                    <span className="text-xs text-muted-foreground ml-1">
                      ({b.sub_product.name})
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{b.quantity}</td>
                <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">
                  {b.production_order?.quantity ?? "—"}
                </td>
                <td className="py-2.5 px-3 text-xs text-muted-foreground">
                  {new Date(b.produced_at).toLocaleDateString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function QAReinspectionSection({ branchId }: { branchId: string | null }) {
  const { data: batches = [], isLoading } = useQuery({
    queryKey: ["finished_goods_reinspection_status", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("finished_goods")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .eq("qa_status", "pending_reinspection")
        .order("produced_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  });

  if (isLoading) return null;
  if (batches.length === 0) return null;

  return (
    <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <RefreshCw className="h-4.5 w-4.5 text-blue-500" />
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          QA Reinspection — Reworked Batches
        </h2>
        <span className="text-xs bg-blue-500/10 text-blue-600 px-2 py-0.5 rounded-full font-medium">
          {batches.length}
        </span>
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        Reworked batches awaiting re-inspection. QA inspects ONLY the reworked quantity.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="text-left py-2 px-3">Batch</th>
              <th className="text-left py-2 px-3">Product</th>
              <th className="text-right py-2 px-3">Rework Qty</th>
              <th className="text-left py-2 px-3">Original Reason</th>
              <th className="text-left py-2 px-3">Produced At</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b: any) => (
              <tr key={b.id} className="border-b last:border-0 hover:bg-blue-500/5">
                <td className="py-2.5 px-3 text-xs font-mono text-muted-foreground">
                  {b.batch_number ?? "—"}
                </td>
                <td className="py-2.5 px-3">
                  <span className="font-medium">{b.product?.name ?? "Unknown"}</span>
                  {b.sub_product && (
                    <span className="text-xs text-muted-foreground ml-1">
                      ({b.sub_product.name})
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-blue-600">
                  {b.quantity}
                </td>
                <td className="py-2.5 px-3 text-xs max-w-[200px] truncate text-muted-foreground">
                  {b.notes?.match(/Reason: (.+)/)?.[1] ?? "—"}
                </td>
                <td className="py-2.5 px-3 text-xs text-muted-foreground">
                  {new Date(b.produced_at).toLocaleDateString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function QualityStatusPage() {
  const { branches, branchId } = useBranch();
  const { role } = useRole();
  const userRole = role?.role;
  const navigate = useNavigate();
  const { data: checks = [] } = useQualityChecks();
  const { data: dashboard, isLoading: dashLoading } = useQualityDashboard(todayISO());
  const [listDate, setListDate] = useState(todayISO());
  const [photoViewer, setPhotoViewer] = useState<{
    before: string[];
    after: string[];
    rejection: string[];
    title: string;
  } | null>(null);

  const { data: resubmittedProductIds = [] } = useQuery({
    queryKey: ["resubmitted_products_status", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("notifications")
        .select("reference_id")
        .eq("branch_id", branchId!)
        .eq("type", "quality_resubmission");
      if (error) return [];
      const checkIds = (data ?? []).map((n) => n.reference_id).filter(Boolean);
      if (checkIds.length === 0) return [];
      const { data: checks } = await supabase
        .from("quality_checks")
        .select("product_id")
        .in("id", checkIds);
      return (checks ?? []).map((c) => c.product_id);
    },
  });

  const branchName = branches.find((b) => b.id === branchId)?.name ?? "";

  // Rejected stock from batch-based QA system
  const { data: rejectedStock = [] } = useQuery({
    queryKey: ["rejected_stock_status", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("rejected_stock_view")
        .select("*")
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // Quality Trend (Last 30 Days)
  const { data: trendData = [] } = useQuery({
    queryKey: ["quality_trend", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data } = await supabase
        .from("quality_checks")
        .select("checked_at, passed_qty, rejected_qty")
        .eq("branch_id", branchId!)
        .order("checked_at", { ascending: true });
      const dayMap: Record<string, { passed: number; rejected: number }> = {};
      for (const c of data ?? []) {
        const d = (c.checked_at ?? "").slice(0, 10);
        if (!dayMap[d]) dayMap[d] = { passed: 0, rejected: 0 };
        dayMap[d].passed += c.passed_qty ?? 0;
        dayMap[d].rejected += c.rejected_qty ?? 0;
      }
      return Object.entries(dayMap)
        .slice(-30)
        .map(([date, v]) => ({
          date,
          passRate:
            v.passed + v.rejected > 0 ? Math.round((v.passed / (v.passed + v.rejected)) * 100) : 0,
          passed: v.passed,
          rejected: v.rejected,
        }));
    },
  });

  const totalProduced = dashboard?.totalProduced ?? 0;
  const totalPassed = dashboard?.passed ?? 0;
  const totalRejected = dashboard?.rejected ?? 0;
  const totalQC = totalPassed + totalRejected;
  const passRate = totalQC > 0 ? Math.round((totalPassed / totalQC) * 100) : 0;
  const pendingQC = Math.max(0, totalProduced - totalQC);

  const donutData = useMemo(
    () =>
      [
        { name: "Passed", value: totalPassed },
        { name: "Rejected", value: totalRejected },
        { name: "Pending QC", value: pendingQC },
      ].filter((d) => d.value > 0),
    [totalPassed, totalRejected, pendingQC],
  );

  const filteredChecks = useMemo(() => {
    if (!listDate) return checks;
    return checks.filter((c) => {
      const d = (c.checked_at ?? c.created_at ?? "").slice(0, 10);
      return d === listDate;
    });
  }, [checks, listDate]);

  // Per-product summary from checks (today-only via filteredChecks)
  const productStats = useMemo(() => {
    const map = new Map<
      string,
      { name: string; passed: number; rejected: number; total: number }
    >();
    filteredChecks.forEach((c) => {
      const name = (c as any).displayName ?? "Unknown";
      const existing = map.get(name) ?? { name, passed: 0, rejected: 0, total: 0 };
      existing.passed += c.passed_qty ?? 0;
      existing.rejected += c.rejected_qty ?? 0;
      existing.total += (c.passed_qty ?? 0) + (c.rejected_qty ?? 0);
      map.set(name, existing);
    });
    return Array.from(map.values()).filter((p) => p.total > 0);
  }, [filteredChecks]);

  const rejectedProducts = useMemo(() => {
    const sorted = [...filteredChecks].sort(
      (a, b) =>
        new Date(a.checked_at ?? a.created_at).getTime() -
        new Date(b.checked_at ?? b.created_at).getTime(),
    );
    const latestByProduct = new Map<string, any>();
    for (const c of sorted) {
      latestByProduct.set(c.product_id, c);
    }
    return sorted
      .filter((c) => {
        if ((c.rejected_qty ?? 0) === 0) return false;
        const latest = latestByProduct.get(c.product_id);
        if (latest?.id !== c.id) return false;
        if (resubmittedProductIds.includes(c.product_id)) return false;
        return true;
      })
      .reverse();
  }, [filteredChecks, resubmittedProductIds]);

  const handleResubmit = async (check: any) => {
    const productName = (check as any).displayName ?? "Product";

    const resubmitMsg = `Product has been resubmitted for quality checking:\n\nProduct: ${productName}\nResubmitted by: Manager\nPrevious Rejection Reason: ${check.rejection_reason || "Not specified"}\n\nPlease perform quality check.`;

    const { error } = await supabase.from("notifications").insert({
      branch_id: branchId,
      type: "quality_resubmission",
      title: `Resubmitted: ${productName}`,
      message: resubmitMsg,
      reference_id: check.id,
      is_read: false,
      target_role: "quality",
    });

    if (error) {
      toast.error("Failed to send resubmission notification");
    } else {
      toast.success(`Resubmission notification sent to Quality team for ${productName}`);
    }
  };

  return (
    <AppShell>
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
            Quality <span className="text-gradient">Status</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Read-only view of quality checks{branchName ? ` for ${branchName}` : ""}
          </p>
        </div>
      </header>

      {/* Dashboard Cards */}
      <div className="mb-6 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Total Produced
            </p>
            <BarChart3 className="h-4 w-4 text-muted-foreground" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none">
            {dashLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : fmtNum(totalProduced)}
          </p>
        </Card>
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Passed
            </p>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none text-emerald-600">
            {dashLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : fmtNum(totalPassed)}
          </p>
        </Card>
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Rejected
            </p>
            <XCircle className="h-4 w-4 text-red-500" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none text-red-500">
            {dashLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : fmtNum(totalRejected)}
          </p>
        </Card>
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Delivered
            </p>
            <Truck className="h-4 w-4 text-blue-500" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none text-blue-500">
            {dashLoading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              fmtNum(dashboard?.delivered ?? 0)
            )}
          </p>
        </Card>
      </div>

      {/* Donut + Product Progress */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
        {/* Pass Rate Donut */}
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/5 via-transparent to-primary/5 pointer-events-none" />
          <div className="relative">
            <div className="flex items-center gap-2 mb-4">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-semibold">Overall Pass Rate</h3>
            </div>
            <div className="flex items-center justify-center gap-6">
              <div className="relative w-44 h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={donutData}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={72}
                      paddingAngle={3}
                      dataKey="value"
                      startAngle={90}
                      endAngle={-270}
                      stroke="none"
                    >
                      {donutData.map((entry) => (
                        <Cell
                          key={entry.name}
                          fill={
                            entry.name === "Passed"
                              ? COLORS.passed
                              : entry.name === "Rejected"
                                ? COLORS.rejected
                                : COLORS.pending
                          }
                        />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-3xl font-bold tabular-nums">{passRate}%</span>
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                    Pass Rate
                  </span>
                </div>
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-emerald-500" />
                  <span className="text-muted-foreground">Passed</span>
                  <span className="font-semibold ml-auto">{fmtNum(totalPassed)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-red-500" />
                  <span className="text-muted-foreground">Rejected</span>
                  <span className="font-semibold ml-auto">{fmtNum(totalRejected)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-gray-300" />
                  <span className="text-muted-foreground">Pending</span>
                  <span className="font-semibold ml-auto">{fmtNum(pendingQC)}</span>
                </div>
              </div>
            </div>
          </div>
        </Card>

        {/* Per-Product Progress */}
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-blue-500/5 pointer-events-none" />
          <div className="relative">
            <h3 className="text-sm font-semibold mb-4">Quality by Product</h3>
            {productStats.length === 0 ? (
              <p className="text-center text-muted-foreground py-8 text-sm">No QC data yet</p>
            ) : (
              <div className="space-y-4">
                {productStats.map((p) => {
                  const passPct = p.total > 0 ? Math.round((p.passed / p.total) * 100) : 0;
                  return (
                    <div key={p.name}>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-sm font-medium truncate mr-2">{p.name}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {passPct}%
                        </span>
                      </div>
                      <div className="h-2.5 bg-muted rounded-full overflow-hidden">
                        <div className="h-full flex gap-px">
                          <div
                            className="bg-emerald-500 rounded-l-full transition-all duration-500"
                            style={{ width: `${p.total > 0 ? (p.passed / p.total) * 100 : 0}%` }}
                          />
                          <div
                            className="bg-red-400 rounded-r-full transition-all duration-500"
                            style={{ width: `${p.total > 0 ? (p.rejected / p.total) * 100 : 0}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex gap-3 mt-1 text-[10px] text-muted-foreground">
                        <span>P: {p.passed}</span>
                        <span>R: {p.rejected}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* QA Pending Batches from Production Orders */}
      <QAPendingBatchesSection branchId={branchId} />
      <QAReinspectionSection branchId={branchId} />

      {/* Rework Orders Status */}
      <ReworkOrdersSection branchId={branchId} />

      {/* Rejected Products — Resubmit for QC */}
      {rejectedProducts.length > 0 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <XCircle className="h-4.5 w-4.5 text-red-500" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Rejected Products — Needs Rectification
            </h2>
            <span className="text-xs bg-red-500/10 text-red-600 px-2 py-0.5 rounded-full font-medium">
              {rejectedProducts.length}
            </span>
          </div>
          <div className="space-y-3">
            {rejectedProducts.map((c) => (
              <div key={c.id} className="p-4 rounded-lg bg-red-500/5 border border-red-500/10">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="font-semibold text-sm">
                      {(c as any).displayName ?? "Product"}
                    </span>
                    <span className="text-xs text-muted-foreground ml-2">
                      {new Date(c.checked_at ?? c.created_at).toLocaleDateString()}{" "}
                      {new Date(c.created_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-red-500/10 text-red-700">
                    Rejected: {c.rejected_qty}
                  </span>
                </div>
                {c.rejection_reason && (
                  <p className="text-xs text-red-600 mb-2">
                    <span className="font-medium">Reason:</span> {c.rejection_reason}
                  </p>
                )}
                <div className="flex items-center gap-3">
                  {((c.photo_rejection?.length ?? 0) > 0 ||
                    (c.photo_before?.length ?? 0) > 0 ||
                    (c.photo_after?.length ?? 0) > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        setPhotoViewer({
                          before: c.photo_before ?? [],
                          after: c.photo_after ?? [],
                          rejection: c.photo_rejection ?? [],
                          title: `Rejection: ${(c as any).displayName ?? "Product"} — ${new Date(c.checked_at ?? c.created_at).toLocaleDateString()}`,
                        })
                      }
                      className="text-xs text-primary underline hover:no-underline"
                    >
                      View Photos (
                      {(c.photo_before?.length ?? 0) +
                        (c.photo_after?.length ?? 0) +
                        (c.photo_rejection?.length ?? 0)}
                      )
                    </button>
                  )}
                  {(userRole === "manager" || userRole === "user") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-1 ml-auto"
                      onClick={() => handleResubmit(c)}
                    >
                      <RefreshCw className="h-3 w-3" /> Resubmit for QC
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Rejected Stock — Batch-Based QA (Read-Only) */}
      {rejectedStock.length > 0 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <XCircle className="h-4.5 w-4.5 text-red-500" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Rejected Stock — Batch QA
            </h2>
            <span className="text-xs bg-red-500/10 text-red-600 px-2 py-0.5 rounded-full font-medium">
              {rejectedStock.filter((r: any) => r.status === "pending").length} pending
            </span>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            Batches rejected during production QA inspection.
          </p>
          <div className="space-y-3">
            {rejectedStock.map((rs: any) => (
              <div
                key={rs.id}
                className={`p-4 rounded-lg border ${
                  rs.status === "pending"
                    ? "bg-red-500/5 border-red-500/10"
                    : "bg-green-500/5 border-green-500/10"
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="font-semibold text-sm">{rs.product_name}</span>
                    {rs.sub_product_name && (
                      <span className="text-xs text-muted-foreground ml-1">
                        ({rs.sub_product_name})
                      </span>
                    )}
                    {rs.batch_number && (
                      <span className="text-xs font-mono text-muted-foreground ml-2">
                        {rs.batch_number}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-red-500/10 text-red-700">
                      Rejected: {rs.quantity}
                    </span>
                    {rs.rework_qty > 0 && (
                      <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-amber-500/10 text-amber-700">
                        Rework: {rs.rework_qty}
                      </span>
                    )}
                    {rs.status === "reviewed" && (
                      <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-green-500/10 text-green-700">
                        {rs.manager_decision === "approved_for_rework"
                          ? "Approved for Rework"
                          : rs.manager_decision === "disposed"
                            ? "Disposed"
                            : "Returned to Stock"}
                      </span>
                    )}
                  </div>
                </div>
                {rs.rejection_reason && (
                  <p className="text-xs text-red-600 mb-1">
                    <span className="font-medium">Reason:</span> {rs.rejection_reason}
                  </p>
                )}
                {rs.manager_notes && (
                  <p className="text-xs text-green-600 mb-1">
                    <span className="font-medium">Manager Notes:</span> {rs.manager_notes}
                  </p>
                )}
                <div className="text-xs text-muted-foreground mt-1">
                  Rejected: {new Date(rs.created_at).toLocaleString("en-IN")}
                  {rs.reviewed_at && (
                    <> | Reviewed: {new Date(rs.reviewed_at).toLocaleString("en-IN")}</>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Quality Checked List */}
      <Card className="rounded-xl border border-border/60 bg-card/60 p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Quality Checked List
          </h2>
          <Input
            type="date"
            value={listDate}
            onChange={(e) => setListDate(e.target.value)}
            className="w-40 text-xs h-8"
          />
        </div>
        {filteredChecks.length === 0 ? (
          <p className="text-center text-muted-foreground py-8 text-sm">
            No quality checks recorded
          </p>
        ) : (
          <div className="space-y-3">
            {filteredChecks.map((c) => (
              <div key={c.id} className="p-3 rounded-lg bg-secondary/30">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-medium">{(c as any).displayName ?? "—"}</span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs px-2 py-1 rounded-full font-medium ${
                        c.rejected_qty === 0
                          ? "bg-emerald-500/10 text-emerald-700"
                          : "bg-red-500/10 text-red-700"
                      }`}
                    >
                      {c.rejected_qty === 0 ? "Pass" : "Fail"}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(c.checked_at ?? c.created_at).toLocaleDateString()}{" "}
                      {new Date(c.created_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                </div>
                <div className="flex gap-4 text-sm">
                  <span>Total: {c.total_produced}</span>
                  <span className="text-emerald-600">Passed: {c.passed_qty}</span>
                  <span className="text-red-500">Rejected: {c.rejected_qty}</span>
                  <span className="text-blue-500">Delivered: {c.delivered_qty}</span>
                </div>
                {c.quality_notes && (
                  <p className="text-xs text-muted-foreground mt-1">{c.quality_notes}</p>
                )}
                {((c.photo_before && c.photo_before.length > 0) ||
                  (c.photo_after && c.photo_after.length > 0)) && (
                  <button
                    type="button"
                    onClick={() =>
                      setPhotoViewer({
                        before: c.photo_before ?? [],
                        after: c.photo_after ?? [],
                        rejection: c.photo_rejection ?? [],
                        title: `${(c as any).displayName ?? "Product"} — ${new Date(c.checked_at ?? c.created_at).toLocaleDateString()}`,
                      })
                    }
                    className="text-xs text-primary underline hover:no-underline mt-2"
                  >
                    View Photos (
                    {(c.photo_before?.length ?? 0) +
                      (c.photo_after?.length ?? 0) +
                      (c.photo_rejection?.length ?? 0)}
                    )
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Quality Trend Chart */}
      {trendData.length > 1 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <BarChart3 className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Quality Trend (Last 30 Days)
            </h2>
          </div>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={trendData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e0e0e0" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v) => v.slice(5)} />
              <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} />
              <Tooltip formatter={(v: number) => `${v}%`} labelFormatter={(l) => `Date: ${l}`} />
              <Line
                type="monotone"
                dataKey="passRate"
                stroke="#10b981"
                strokeWidth={2}
                dot={{ r: 2 }}
                name="Pass Rate %"
              />
            </LineChart>
          </ResponsiveContainer>
        </Card>
      )}

      {/* Manager entry point to the QC Approvals queue */}
      {userRole === "manager" && (
        <Card className="rounded-xl border border-primary/20 bg-primary/5 p-5 mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-primary" />
                QC Approvals
              </h2>
              <p className="text-xs text-muted-foreground mt-1">
                Review pending finished-goods approvals and the QC inspection history, with
                quantities and QC photos.
              </p>
            </div>
            <Button type="button" className="gap-1.5" onClick={() => navigate("/qc-approvals")}>
              <ClipboardCheck className="h-4 w-4" /> Open QC Approvals
            </Button>
          </div>
        </Card>
      )}

      {/* Photo Viewer Dialog */}
      <Dialog open={!!photoViewer} onOpenChange={() => setPhotoViewer(null)}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{photoViewer?.title ?? "Photos"}</DialogTitle>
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
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
