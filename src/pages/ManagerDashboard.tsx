import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { ExportButtons } from "@/components/ExportButtons";
import { BranchSelector } from "@/components/BranchSelector";
import { NotificationBell } from "@/components/NotificationBell";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { useProducts, useEntries } from "@/hooks/useProduction";
import { useProductionUpdates } from "@/hooks/useProductionUpdates";
import { useBranch } from "@/hooks/useBranch";
import { useAuth } from "@/hooks/useAuth";
import { useProfile } from "@/hooks/useProfile";
import { supabase } from "@/integrations/supabase/client";
import { todayISO, localISO, fmtNum, fmtTime12, pct } from "@/lib/format";
import type { Product, ProductionEntry } from "@/lib/types";
import { Link } from "@/lib/router-shim";
import { cn } from "@/lib/utils";
import { ChartSwitcher } from "@/components/ChartSwitcher";
import { ProductCard } from "@/components/ProductCard";
import { StatusBadge } from "@/components/StatusBadge";
import {
  Target,
  CheckCircle2,
  Loader2,
  Users,
  Search,
  Factory,
  ShoppingCart,
  Receipt,
  Truck,
  ClipboardCheck,
  RotateCcw,
  Ban,
  Plug,
  Zap,
  Warehouse,
  FileText,
} from "lucide-react";

type SubProductRow = {
  id: string;
  product_id: string;
  name: string;
  code: string | null;
  created_at: string;
};

const QUICK_ACTIONS: Array<{ to: string; label: string; icon: LucideIcon }> = [
  { to: "/monthly-target", label: "Set Production Target", icon: Target },
  { to: "/production-order", label: "Production Orders", icon: Factory },
  { to: "/purchase-requests", label: "Review Purchase Requests", icon: ShoppingCart },
  { to: "/quality-status", label: "Review Quality", icon: ClipboardCheck },
  { to: "/inventory", label: "View Inventory", icon: Warehouse },
];

export default function ManagerDashboard() {
  const { branchId } = useBranch();
  const { user } = useAuth();
  const { data: profile } = useProfile();
  const { data: products = [], isLoading: pl } = useProducts();
  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sub_products")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as SubProductRow[];
    },
  });
  const from = new Date();
  from.setDate(from.getDate() - 30);
  const entriesQuery = useEntries({
    from: localISO(from),
    to: todayISO(),
  });
  const entries = useMemo(() => entriesQuery.data ?? [], [entriesQuery.data]);
  const el = entriesQuery.isLoading;
  const today = todayISO();
  const todayEntries = useMemo(
    () => entries.filter((e) => e.entry_date === today),
    [entries, today],
  );

  // Real "last updated" from the entries query + a light ticker for the LIVE chip.
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setTick(Date.now()), 10_000);
    return () => clearInterval(i);
  }, []);
  const updatedLabel = useMemo(() => {
    const at = entriesQuery.dataUpdatedAt;
    if (!at) return "—";
    const s = Math.max(0, Math.round((tick - at) / 1000));
    return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
  }, [entriesQuery.dataUpdatedAt, tick]);

  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<{ product: Product; entry?: ProductionEntry } | null>(null);

  // Today's timestamped production timeline (real production_updates rows)
  const updatesQuery = useProductionUpdates(today);
  const todayUpdates = useMemo(() => updatesQuery.data ?? [], [updatesQuery.data]);
  // production_updates.product_id points at a product OR a sub-product id;
  // resolve both so each timeline row can show which product it belongs to.
  const timelineProductName = useMemo(() => {
    const parentName = new Map<string, string>(
      products.map((p: { id: string; name: string }) => [p.id, p.name]),
    );
    const subById = new Map(subProducts.map((s: SubProductRow) => [s.id, s]));
    return (id: string | null): string => {
      if (!id) return "Unknown product";
      const sub = subById.get(id);
      if (sub) {
        const parent = parentName.get(sub.product_id);
        return parent ? `${parent} — ${sub.name}` : sub.name;
      }
      return parentName.get(id) ?? "Unknown product";
    };
  }, [products, subProducts]);
  const timelineNodes = useMemo(() => {
    const totalsByProduct = new Map<string, number>();
    return todayUpdates.map((u) => {
      const prev = totalsByProduct.get(u.product_id) ?? 0;
      const total = prev + (u.quantity ?? 0);
      totalsByProduct.set(u.product_id, total);
      return {
        id: u.id,
        time: u.update_time,
        delta: u.quantity,
        total,
        productName: timelineProductName(u.product_id),
        productId: u.product_id,
      };
    });
  }, [todayUpdates, timelineProductName]);

  // Today's QA performance (branch-scoped; quality_checks.checked_at = today).
  // Also returns checked quantity per product so "QA Pending" can subtract
  // units that already have a QC check recorded today.
  const { data: qcToday } = useQuery({
    queryKey: ["manager_quality_today", branchId, today],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("quality_checks")
        .select("product_id, passed_qty, rejected_qty, delivered_qty")
        .eq("branch_id", branchId!)
        .eq("checked_at", today);
      const checkedByProduct: Record<string, number> = {};
      if (error) return { passed: 0, rejected: 0, delivered: 0, checkedByProduct };
      const passed = (data ?? []).reduce((s: number, r: any) => s + (r.passed_qty ?? 0), 0);
      const rejected = (data ?? []).reduce((s: number, r: any) => s + (r.rejected_qty ?? 0), 0);
      const delivered = (data ?? []).reduce((s: number, r: any) => s + (r.delivered_qty ?? 0), 0);
      for (const r of data ?? []) {
        const pid = r.product_id;
        if (!pid) continue;
        checkedByProduct[pid] =
          (checkedByProduct[pid] ?? 0) + (r.passed_qty ?? 0) + (r.rejected_qty ?? 0);
      }
      return { passed, rejected, delivered, checkedByProduct };
    },
  });

  // Workflow stats from view
  const { data: ws, isLoading: wsLoading } = useQuery({
    queryKey: ["workflow_stats", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("workflow_stats_view")
        .select("*")
        .eq("branch_id", branchId!)
        .single();
      if (error) throw error;
      return data;
    },
  });

  // Zoho sync failures
  const { data: zohoFailed = [] } = useQuery({
    queryKey: ["zoho_failed", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("zoho_sync_queue")
        .select("*, sales_entries(invoice_number, customer_name)")
        .eq("branch_id", branchId!)
        .eq("status", "failed");
      if (error) return [];
      return data ?? [];
    },
  });

  // Only show products/sub-products that have a target set today
  const productIdsWithTarget = useMemo(
    () => new Set(todayEntries.filter((e) => e.target_qty > 0).map((e) => e.product_id)),
    [todayEntries],
  );

  const renderItems = useMemo(() => {
    const items: Array<{ kind: "header" | "product"; product: Product; isSub?: boolean }> = [];
    const text = search.trim().toLowerCase();
    let filtered = products;
    if (text) {
      filtered = filtered.filter((p) => {
        const pm =
          p.name.toLowerCase().includes(text) || (p.code ?? "").toLowerCase().includes(text);
        const subs = subProducts.filter((s: SubProductRow) => s.product_id === p.id);
        return (
          pm ||
          subs.some(
            (s) =>
              s.name.toLowerCase().includes(text) || (s.code ?? "").toLowerCase().includes(text),
          )
        );
      });
    }
    filtered.forEach((p) => {
      const subs = subProducts.filter((s: SubProductRow) => s.product_id === p.id);
      if (subs.length > 0) {
        const filteredSubs = subs.filter((s) => productIdsWithTarget.has(s.id));
        if (filteredSubs.length === 0) return;
        items.push({ kind: "header", product: p });
        filteredSubs.forEach((s: SubProductRow) =>
          items.push({
            kind: "product",
            product: {
              id: s.id,
              name: s.name,
              unit: p.unit,
              active: true,
              created_at: s.created_at,
              code: s.code,
              parent_id: p.id,
              is_sub: true,
            },
            isSub: true,
          }),
        );
      } else if (productIdsWithTarget.has(p.id)) {
        items.push({ kind: "header", product: p });
        items.push({ kind: "product", product: p, isSub: false });
      }
    });
    return items;
  }, [products, subProducts, search, productIdsWithTarget]);

  // Live production totals for today — actual completed production comes
  // ONLY from the authoritative production_entries.completed_qty (formal
  // completion). Intraday production_updates are progress history for the
  // timeline and must never override or be counted as actual completed output.
  const todayLiveCompletedByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of todayEntries) {
      const completed = e.completed_qty ?? 0;
      if (completed > 0) m.set(e.product_id, completed);
    }
    return m;
  }, [todayEntries]);

  const todayCompletedTotal = useMemo(
    () => Array.from(todayLiveCompletedByProduct.values()).reduce((s, v) => s + v, 0),
    [todayLiveCompletedByProduct],
  );

  const stats = useMemo(() => {
    const t = todayEntries.reduce((s, e) => s + (e.target_qty ?? 0), 0);
    const c = todayCompletedTotal;
    const mp = todayEntries.reduce((s, e) => s + (e.manpower ?? 0), 0);
    const missed = todayEntries.filter((e) => {
      const completed = todayLiveCompletedByProduct.get(e.product_id) ?? e.completed_qty ?? 0;
      return (e.target_qty ?? 0) > 0 && completed < (e.target_qty ?? 0);
    }).length;
    const targeted = todayEntries.filter((e) => (e.target_qty ?? 0) > 0).length;
    return {
      t,
      c,
      mp,
      missed,
      targeted,
      pct: t ? Math.round((c / t) * 100) : 0,
      remaining: Math.max(t - c, 0),
      perWorker: mp > 0 ? Math.round((c / mp) * 10) / 10 : 0,
    };
  }, [todayEntries, todayCompletedTotal, todayLiveCompletedByProduct]);

  // QA pending — genuine completed units awaiting inspection. Only entries
  // with an actual completed_qty (> 0) that are still awaiting quality
  // inspection (status "completed" awaiting QC / "qc_pending") are counted.
  // Planned targets with zero completed are never treated as QA pending.
  //
  // Recorded QC checks are subtracted per product so this number agrees with
  // the Production QC Status table ("Done"). Relying on the production entry
  // status alone left fully inspected units counted as "QA Pending" whenever
  // the QC row did not advance the entry (e.g. legacy/unlinked quality_checks).
  const qaPendingQty = useMemo(() => {
    const checkedByProduct: Record<string, number> = (qcToday as any)?.checkedByProduct ?? {};
    const completedByProduct = new Map<string, number>();
    for (const e of todayEntries) {
      const completed = Number(e.completed_qty) || 0;
      if (completed <= 0) continue;
      if ((e as any).status !== "completed" && (e as any).status !== "qc_pending") continue;
      completedByProduct.set(e.product_id, (completedByProduct.get(e.product_id) ?? 0) + completed);
    }
    let pending = 0;
    completedByProduct.forEach((completed, productId) => {
      const checked = Number(checkedByProduct[productId]) || 0;
      pending += Math.max(0, completed - checked);
    });
    return pending;
  }, [todayEntries, qcToday]);

  // Entries used for charts/exports: today's completed quantity is resolved
  // from the authoritative completed_qty (formal completion) via the live map.
  const chartEntries = useMemo(
    () =>
      entries.map((e) =>
        e.entry_date === today
          ? {
              ...e,
              completed_qty: todayLiveCompletedByProduct.get(e.product_id) ?? e.completed_qty ?? 0,
            }
          : e,
      ),
    [entries, today, todayLiveCompletedByProduct],
  );

  // Production health — only metrics that can be derived from real data.
  const health = useMemo(() => {
    const qcChecked = (qcToday?.passed ?? 0) + (qcToday?.rejected ?? 0);
    const rows: Array<{ label: string; value: number | null; sub?: string }> = [
      {
        label: "Production",
        value: stats.t > 0 ? Math.min(100, stats.pct) : null,
        sub: stats.t > 0 ? `${fmtNum(stats.c)} of ${fmtNum(stats.t)} units` : "No target set today",
      },
      {
        label: "Products on track",
        value:
          stats.targeted > 0
            ? Math.round(((stats.targeted - stats.missed) / stats.targeted) * 100)
            : null,
        sub:
          stats.targeted > 0
            ? `${stats.targeted - stats.missed} of ${stats.targeted} products meeting target`
            : undefined,
      },
      {
        label: "Quality",
        value: qcChecked > 0 ? Math.round(((qcToday?.passed ?? 0) / qcChecked) * 100) : 0,
        sub:
          qcChecked > 0
            ? `${fmtNum(qcToday?.passed ?? 0)} passed · ${fmtNum(qcToday?.rejected ?? 0)} rejected`
            : "No QA activity today",
      },
    ];
    return rows;
  }, [stats, qcToday]);

  const displayName = profile?.display_name || user?.email?.split("@")[0] || "User";
  const initials = displayName.slice(0, 2).toUpperCase();

  if (pl || el)
    return (
      <AppShell>
        <div className="flex justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );

  const productCount = renderItems.filter((i) => i.kind === "product").length;

  return (
    <AppShell>
      {/* ============ HEADER ============ */}
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Production Control
            </p>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
              Live
            </span>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              Updated {updatedLabel}
            </span>
          </div>
          <h1 className="font-display text-3xl md:text-4xl font-bold tracking-tight mt-1.5 text-gradient">
            Manager Dashboard
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <BranchSelector />
          <NotificationBell />
          <ExportButtons
            entries={chartEntries}
            subProducts={subProducts}
            productsById={Object.fromEntries(
              products.map((p) => [p.id, { name: p.name, code: p.code }]),
            )}
          />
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
          </Link>
        </div>
      </header>

      {/* ============ HERO: TODAY'S PRODUCTION ============ */}
      <Panel className="mb-6 p-5 md:p-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Today's Production
            </p>
            <p className="mt-2 font-display text-4xl md:text-5xl font-bold tabular-nums leading-none">
              {fmtNum(stats.c)}
              <span className="text-2xl md:text-3xl font-medium text-muted-foreground">
                {" "}
                / {fmtNum(stats.t)}
              </span>
              <span className="ml-2 text-base font-normal text-muted-foreground">units</span>
            </p>
          </div>
          <div className="text-right">
            <p
              className={cn(
                "font-display text-3xl md:text-4xl font-bold tabular-nums leading-none",
                stats.t > 0 &&
                  (stats.pct >= 100
                    ? "text-success"
                    : stats.pct >= 85
                      ? "text-warning"
                      : "text-destructive"),
              )}
            >
              {stats.t > 0 ? `${stats.pct}%` : "—"}
            </p>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground mt-1">
              Achievement
            </p>
          </div>
        </div>

        <Progress value={Math.min(100, stats.t > 0 ? stats.pct : 0)} className="h-2.5 mt-4" />

        <div className="mt-3 flex items-center gap-x-5 gap-y-1 flex-wrap text-xs text-muted-foreground">
          <span className="tabular-nums">{fmtNum(stats.remaining)} units remaining</span>
          <span className="tabular-nums">
            {stats.missed} of {stats.targeted} products below target
          </span>
          {stats.mp > 0 && (
            <span className="tabular-nums">
              {fmtNum(stats.mp)} workers · {fmtNum(stats.perWorker)} units/worker
            </span>
          )}
        </div>
      </Panel>

      {/* ============ KPI ROW ============ */}
      <div className="mb-6 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <KpiTile label="Target" value={stats.t} sub="Today's plan" icon={Target} />
        <KpiTile
          label="Output"
          value={stats.c}
          sub={stats.t > 0 ? `${stats.pct}% of target` : "No target set"}
          icon={CheckCircle2}
          tone={stats.t > 0 && stats.c >= stats.t ? "success" : "default"}
          priority
        />
        <KpiTile
          label="Manpower"
          value={stats.mp}
          sub={stats.mp > 0 ? `${fmtNum(stats.perWorker)} units/worker` : "Not set"}
          icon={Users}
        />
        <KpiTile
          label="QA Pending"
          value={qaPendingQty}
          sub="Units awaiting inspection"
          icon={ClipboardCheck}
          tone={qaPendingQty > 0 ? "warning" : "default"}
          to="/quality-status"
        />
      </div>

      {/* ============ OPS STATUS CHIPS (workflow status counters) ============ */}
      <div className="mb-6 flex flex-wrap gap-2">
        {(ws?.pending_requirements ?? 0) > 0 && (
          <MiniStat
            label="Customer Requirements"
            value={ws!.pending_requirements}
            icon={ShoppingCart}
            tone="warning"
            to="/customer-requirements"
          />
        )}
        {(ws?.production_required ?? 0) > 0 && (
          <MiniStat
            label="Production Required"
            value={ws!.production_required}
            icon={Factory}
            tone="warning"
            to="/production-order"
          />
        )}
        {(ws?.production_in_progress ?? 0) > 0 && (
          <MiniStat
            label="In Progress"
            value={ws!.production_in_progress}
            icon={Zap}
            tone="warning"
            to="/production-order"
          />
        )}
        {qaPendingQty > 0 && (
          <MiniStat
            label="QA Pending"
            value={qaPendingQty}
            icon={ClipboardCheck}
            tone="warning"
            to="/quality-status"
          />
        )}
        {(ws?.rework_pending_qty ?? 0) > 0 && (
          <MiniStat
            label="Rework"
            value={ws!.rework_pending_qty}
            icon={RotateCcw}
            tone="danger"
            to="/quality-checks"
          />
        )}
        {(ws?.qa_rejected_qty ?? 0) > 0 && (
          <MiniStat
            label="Rejected"
            value={ws!.qa_rejected_qty}
            icon={Ban}
            tone="danger"
            to="/quality-checks"
          />
        )}
        {(ws?.billing_ready_qty ?? 0) > 0 && (
          <MiniStat
            label="Billing Ready"
            value={ws!.billing_ready_qty}
            icon={Receipt}
            tone="success"
            to="/sales"
          />
        )}
        {(ws?.draft_invoices ?? 0) > 0 && (
          <MiniStat
            label="Draft Invoices"
            value={ws!.draft_invoices}
            icon={FileText}
            tone="warning"
            to="/sales"
          />
        )}
        {(ws?.active_pos ?? 0) > 0 && (
          <MiniStat
            label="Pending POs"
            value={ws!.active_pos}
            icon={Truck}
            tone="warning"
            to="/purchase-orders"
          />
        )}
        {(ws?.billing_blocked_count ?? 0) > 0 && (
          <MiniStat
            label="Billing Blocked"
            value={ws!.billing_blocked_count}
            icon={Ban}
            tone="danger"
            to="/sales"
          />
        )}
        {(ws?.zoho_failed ?? 0) > 0 && (
          <MiniStat
            label="Zoho Sync Failed"
            value={ws!.zoho_failed}
            icon={Plug}
            tone="danger"
            to="/zoho-integration"
          />
        )}
        {!wsLoading && ws && Object.keys(ws).length === 0 && (
          <span className="text-xs text-muted-foreground py-1">No active workflow items.</span>
        )}
      </div>

      {/* ============ PRODUCTION TODAY ============ */}
      <section className="mb-6">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <div className="flex items-center gap-2">
            <Factory className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Production Today
            </h2>
            {productCount > 0 && (
              <Badge variant="outline" className="text-[10px] text-muted-foreground">
                {productCount}
              </Badge>
            )}
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products by name or code..."
              className="pl-9 h-9"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {renderItems.map((item) => {
            if (item.kind === "header") {
              return (
                <div
                  key={`h-${item.product.id}`}
                  className="col-span-full mt-3 first:mt-0 flex items-center gap-3"
                >
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
                    {item.product.name}
                  </h3>
                  <span className="h-px flex-1 bg-border/60" />
                  {item.product.code && (
                    <span className="text-[10px] font-mono text-muted-foreground">
                      {item.product.code}
                    </span>
                  )}
                </div>
              );
            }
            const e = todayEntries.find((x) => x.product_id === item.product.id);
            const liveEntry = e
              ? ({
                  ...e,
                  completed_qty:
                    todayLiveCompletedByProduct.get(e.product_id) ?? e.completed_qty ?? 0,
                } as ProductionEntry)
              : undefined;
            return (
              <div key={item.product.id}>
                <ProductCard
                  product={item.product}
                  entry={liveEntry}
                  standalone={!item.isSub}
                  onClick={() => setDetail({ product: item.product, entry: liveEntry })}
                />
              </div>
            );
          })}
          {productCount === 0 && (
            <div className="col-span-full rounded-xl border border-dashed border-border/60 p-10 text-center text-sm text-muted-foreground">
              {products.length === 0
                ? "No products yet."
                : search.trim()
                  ? "No products match your search."
                  : "No production targets set for today."}
            </div>
          )}
        </div>
      </section>

      {/* ============ PLAN VS ACTUAL + TIMELINE ============ */}
      <div className="mb-6 grid xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2">
          <ChartSwitcher
            entries={chartEntries}
            defaultKind="bar"
            title="Plan vs Actual — last 30 days"
          />
        </div>
        <Panel className="p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground mb-4">
            Today's Production Timeline
          </p>
          {timelineNodes.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No timestamped production updates recorded yet today.
            </p>
          ) : (
            <ol className="space-y-0">
              {timelineNodes.map((n, i) => {
                const isLast = i === timelineNodes.length - 1;
                const finalActual = n.productId
                  ? (todayLiveCompletedByProduct.get(n.productId) ?? 0)
                  : 0;
                const isCompletion = finalActual > 0 && n.total > 0 && n.total === finalActual;
                return (
                  <li key={n.id} className="relative flex gap-3 pb-4 last:pb-0">
                    {!isLast && (
                      <span
                        className="absolute left-[4px] top-3.5 bottom-0 w-px bg-border"
                        aria-hidden
                      />
                    )}
                    <span className="relative mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-primary ring-4 ring-primary/15" />
                    <div className="min-w-0 flex-1 -mt-0.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-xs font-semibold tabular-nums">{fmtTime12(n.time)}</p>
                        <p
                          className="text-xs font-medium text-foreground/80 truncate"
                          title={n.productName}
                        >
                          {n.productName}
                        </p>
                      </div>
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        +{fmtNum(n.delta)} · Total {fmtNum(n.total)}
                        {isCompletion ? " · Completed" : " · Production Progress Update"}
                      </p>
                    </div>
                  </li>
                );
              })}
              {stats.c > 0 && (
                <li className="relative flex gap-3">
                  <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full border border-muted-foreground" />
                  <div className="-mt-0.5">
                    <p className="text-xs font-semibold tabular-nums text-muted-foreground">
                      {stats.targeted > 0
                        ? `Target (${stats.targeted} product${stats.targeted > 1 ? "s" : ""})`
                        : "Target"}
                    </p>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      {fmtNum(stats.t)} units
                    </p>
                  </div>
                </li>
              )}
            </ol>
          )}
        </Panel>
      </div>

      {/* ============ PRODUCTION HEALTH + QUICK ACTIONS ============ */}
      <div className="mb-6 grid lg:grid-cols-2 gap-4">
        <Panel className="p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground mb-1">
            Production Health
          </p>
          <p className="text-[11px] text-muted-foreground mb-3">
            Derived from today's production and quality data.
          </p>
          <div>
            {health.map((h) => (
              <div key={h.label} className="py-3 border-b border-border/50 last:border-0">
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="uppercase tracking-wider text-muted-foreground">{h.label}</span>
                  <span className="font-semibold tabular-nums">
                    {h.value == null ? "—" : `${h.value}%`}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-secondary overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${h.value ?? 0}%`,
                      background:
                        h.value == null
                          ? "transparent"
                          : h.value >= 85
                            ? "hsl(var(--success))"
                            : h.value >= 60
                              ? "hsl(var(--warning))"
                              : "hsl(var(--destructive))",
                    }}
                  />
                </div>
                {h.sub && <p className="text-[10px] text-muted-foreground mt-1.5">{h.sub}</p>}
              </div>
            ))}
          </div>
        </Panel>

        <Panel className="p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground mb-1">
            Quick Actions
          </p>
          <p className="text-[11px] text-muted-foreground mb-3">Jump to core workflows.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {QUICK_ACTIONS.map((a) => (
              <Link
                key={a.to}
                to={a.to}
                className="flex items-center gap-2.5 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-xs font-medium hover:border-primary/40 hover:bg-secondary/40 transition-colors"
              >
                <a.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="leading-tight">{a.label}</span>
              </Link>
            ))}
          </div>
        </Panel>
      </div>

      {/* ============ PRODUCT DETAIL DRAWER ============ */}
      <Sheet open={detail !== null} onOpenChange={(o) => !o && setDetail(null)}>
        <SheetContent className="w-full sm:max-w-md overflow-y-auto">
          {detail && (
            <>
              <SheetHeader>
                <SheetTitle className="font-display text-xl tracking-tight flex items-center gap-2 flex-wrap">
                  {detail.product.name}
                  {detail.product.code && (
                    <span className="text-xs px-1.5 py-0.5 rounded bg-primary/10 text-primary font-mono font-normal">
                      {detail.product.code}
                    </span>
                  )}
                </SheetTitle>
                <SheetDescription className="text-xs text-muted-foreground">
                  Production details for{" "}
                  {new Date().toLocaleDateString(undefined, {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  })}
                </SheetDescription>
              </SheetHeader>
              <ProductDetail entry={detail.entry} unit={detail.product.unit} />
              <Button variant="outline" className="w-full mt-4" asChild>
                <Link to="/production-order">View Production Order</Link>
              </Button>
            </>
          )}
        </SheetContent>
      </Sheet>
    </AppShell>
  );
}

/* ------------------------------------------------------------------ */
/* Local presentation helpers                                          */
/* ------------------------------------------------------------------ */

const Panel = ({ className, children }: { className?: string; children: ReactNode }) => (
  <section className={cn("rounded-xl border border-border/60 bg-card/60", className)}>
    {children}
  </section>
);

const KpiTile = ({
  label,
  value,
  sub,
  icon: Icon,
  tone = "default",
  priority = false,
  to,
}: {
  label: string;
  value: string | number;
  sub?: string;
  icon: LucideIcon;
  tone?: "default" | "success" | "danger" | "warning";
  priority?: boolean;
  to?: string;
}) => {
  const display = typeof value === "number" ? fmtNum(value) : String(value);
  const body = (
    <div
      className={cn(
        "h-full rounded-xl border p-4 transition-colors",
        priority ? "border-primary/40 bg-primary/5" : "border-border/60 bg-card/60",
        to && "hover:border-primary/40 hover:bg-secondary/40 cursor-pointer",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
          {label}
        </p>
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            tone === "success"
              ? "text-success"
              : tone === "danger"
                ? "text-destructive"
                : tone === "warning"
                  ? "text-warning"
                  : "text-muted-foreground",
          )}
        />
      </div>
      <p
        className={cn(
          "mt-2 text-2xl font-semibold tabular-nums leading-none",
          tone === "success" && "text-success",
          tone === "danger" && "text-destructive",
          tone === "warning" && "text-warning",
        )}
      >
        {display}
      </p>
      {sub && <p className="mt-1.5 text-[11px] text-muted-foreground truncate">{sub}</p>}
    </div>
  );
  return to ? (
    <Link to={to} className="block h-full">
      {body}
    </Link>
  ) : (
    body
  );
};

const MiniStat = ({
  label,
  value,
  icon: Icon,
  tone = "default",
  to,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  tone?: "default" | "success" | "danger" | "warning";
  to?: string;
}) => {
  const body = (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
        tone === "success"
          ? "border-success/30 bg-success/5"
          : tone === "danger"
            ? "border-destructive/30 bg-destructive/5"
            : tone === "warning"
              ? "border-warning/30 bg-warning/5"
              : "border-border/60 bg-card/60",
        to && "hover:border-primary/40 transition-colors cursor-pointer",
      )}
    >
      <Icon
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          tone === "success"
            ? "text-success"
            : tone === "danger"
              ? "text-destructive"
              : tone === "warning"
                ? "text-warning"
                : "text-muted-foreground",
        )}
      />
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      <span className="font-semibold tabular-nums text-sm">{fmtNum(value)}</span>
    </span>
  );
  return to ? <Link to={to}>{body}</Link> : body;
};

const DetailRow = ({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) => (
  <div className="flex items-center justify-between gap-3 py-2.5 border-b border-border/50 last:border-0 text-sm">
    <span className="text-muted-foreground">{label}</span>
    <span className={cn("font-medium tabular-nums text-right", tone)}>{value}</span>
  </div>
);

const ProductDetail = ({ entry, unit }: { entry?: ProductionEntry; unit?: string }) => {
  const t = entry?.target_qty ?? 0;
  const c = entry?.completed_qty ?? 0;
  const mp = entry?.manpower ?? 0;
  const remaining = Math.max(t - c, 0);
  const achievement = pct(c, t);
  const perWorker = mp > 0 ? Math.round((c / mp) * 10) / 10 : 0;
  const u = unit || "units";

  if (!entry) {
    return (
      <div className="rounded-lg border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground mt-4">
        No production entry recorded for today. Set a target from Monthly Target or Daily Overview.
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div className="mb-4">
        <StatusBadge completed={c} target={t} />
      </div>
      <DetailRow
        label="Target"
        value={
          <>
            {fmtNum(t)} <span className="text-xs text-muted-foreground font-normal">{u}</span>
          </>
        }
      />
      <DetailRow
        label="Completed"
        value={
          <span className="text-success">
            {fmtNum(c)} <span className="text-xs text-muted-foreground font-normal">{u}</span>
          </span>
        }
      />
      <DetailRow label="Remaining" value={`${fmtNum(remaining)} ${u}`} />
      <DetailRow label="Achievement" value={`${achievement}%`} />
      <DetailRow label="Manpower" value={mp > 0 ? fmtNum(mp) : "—"} />
      <DetailRow label="Productivity" value={mp > 0 ? `${fmtNum(perWorker)} ${u}/worker` : "—"} />
      <DetailRow label="Notes" value={entry.notes || "—"} />
      <DetailRow
        label="Delay reason"
        value={entry.delay_reason || "—"}
        tone="text-muted-foreground font-normal"
      />
      <DetailRow
        label="Last updated"
        value={
          entry.updated_at
            ? new Date(entry.updated_at).toLocaleString("en-IN", {
                day: "2-digit",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })
            : "—"
        }
        tone="text-muted-foreground font-normal"
      />
      <DetailRow
        label="Created"
        value={
          entry.created_at
            ? new Date(entry.created_at).toLocaleDateString("en-IN", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              })
            : "—"
        }
        tone="text-muted-foreground font-normal"
      />
    </div>
  );
};
