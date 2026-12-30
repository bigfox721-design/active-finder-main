import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FileClock,
  LayoutDashboard,
  Package,
  PackageCheck,
  Receipt,
  RefreshCw,
  Search,
  Truck,
  TriangleAlert,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { KpiCard } from "@/components/KpiCard";
import { BranchBadge } from "@/components/BranchBadge";
import { NotificationBell } from "@/components/NotificationBell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useBranch } from "@/hooks/useBranch";
import { usePurchaseOrders, getOrderItems, allRows } from "@/hooks/usePurchaseOrders";
import {
  LOW_STOCK_THRESHOLD,
  availableToOrder,
  purchaseStage,
  stageLabels,
  quantitySummary,
  type Demand,
} from "@/lib/purchase-workflow";
import { localISO, todayISO } from "@/lib/format";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

const db = supabase as unknown as SupabaseClient;
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
type Request = Demand & {
  id: string;
  status: string;
  created_at: string;
  priority: string;
  unit: string;
  raw_material: { name: string } | null;
};
type StockRow = {
  raw_material_id: string;
  quantity: number;
  raw_material: { name: string; unit: string } | null;
};
const label = "text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground";
const filters = [
  ["all", "All orders"],
  ["bill", "Awaiting bill"],
  ["ready", "Ready for stock"],
  ["partial", "Partial"],
  ["legacy", "Legacy receipts"],
  ["posted", "Stock updated"],
  ["cancelled", "Cancelled"],
] as const;
type Filter = (typeof filters)[number][0];

export default function PurchaseDashboard() {
  const { branchId } = useBranch();
  return <AppShell>{branchId && <BranchPurchases key={branchId} branchId={branchId} />}</AppShell>;
}

function BranchPurchases({ branchId }: { branchId: string }) {
  const [day, setDay] = useState(todayISO);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(8);
  const { orders, ordersQuery, billsQuery, orderBillByPo } = usePurchaseOrders(branchId);
  const requests = useQuery({
    queryKey: ["purchase_requests", "dashboard", branchId],
    queryFn: () =>
      allRows((start, end) =>
        db
          .from("purchase_requests")
          .select(
            "*,raw_material:raw_materials(name),orders:purchase_orders(status,quantity,received_qty)",
          )
          .eq("branch_id", branchId)
          .order("created_at", { ascending: false })
          .order("id")
          .range(start, end),
      ) as unknown as Promise<Request[]>,
  });
  const lowStock = useQuery({
    queryKey: ["low_stock_materials", branchId, "dashboard"],
    queryFn: async () => {
      const stock = (await allRows((start, end) =>
        db
          .from("raw_material_stock")
          .select("raw_material_id,quantity,raw_material:raw_materials(name,unit)")
          .eq("branch_id", branchId)
          .lt("quantity", LOW_STOCK_THRESHOLD)
          .order("quantity")
          .order("raw_material_id")
          .range(start, end),
      )) as unknown as StockRow[];
      return stock.map((row) => ({
        id: row.raw_material_id,
        stock: row.quantity,
        name: row.raw_material?.name ?? "Material",
        unit: row.raw_material?.unit ?? "pcs",
      }));
    },
  });
  const queries = [ordersQuery, billsQuery, requests, lowStock];
  const orderDataReady = !!ordersQuery.data && !!billsQuery.data;
  const failed = queries.flatMap((q, i) =>
    q.isError ? [["Purchase orders", "Supplier bills", "Purchase requests", "Low stock"][i]] : [],
  );
  const busy = queries.some((q) => q.isFetching);
  const today = todayISO();
  const demand = (requests.data ?? []).filter(
    (r) => ["approved", "pending", "purchased"].includes(r.status) && availableToOrder(r) > 0,
  );
  const daily = (requests.data ?? []).filter((r) => localISO(new Date(r.created_at)) === day);
  const activeIds = new Set(orders.filter((o) => o.status !== "cancelled").map((o) => o.id));
  const bills = (billsQuery.data ?? []).filter(
    (b) => !b.voided_at && activeIds.has(b.purchase_order_id),
  );
  const total =
    bills.reduce(
      (n, b) => n + Math.round(Number(b.total_amount ?? b.invoice_amount ?? 0) * 100),
      0,
    ) / 100;
  const entries = orders.map((po) => {
    const bill = orderBillByPo.get(po.id);
    const stage = purchaseStage(po, !!bill);
    const lines = getOrderItems(po);
    const group = (
      {
        draft: "legacy",
        in_progress: "legacy",
        partial: "partial",
        awaiting_bill: "bill",
        ready_for_stock: "ready",
        stock_updated: "posted",
        cancelled: "cancelled",
      } as const
    )[stage];
    const overdue =
      !!po.expected_delivery_date &&
      po.expected_delivery_date < today &&
      group !== "posted" &&
      group !== "cancelled";
    return { po, bill, stage, group, lines, overdue };
  });
  const count = (group: Filter) => entries.filter((e) => e.group === group).length;
  const posted = count("posted");
  const percent = activeIds.size ? Math.round((posted * 100) / activeIds.size) : 0;
  const matches = entries.filter(
    (e) =>
      (filter === "all" || e.group === filter) &&
      [
        e.po.po_number,
        e.po.supplier?.name,
        e.bill?.supplier_invoice_number,
        ...e.lines.map((l) => l.raw_material?.name),
      ].some((t) => t?.toLowerCase().includes(search.trim().toLowerCase())),
  );
  const tasks = entries
    .filter((e) => e.group !== "posted" && e.group !== "cancelled")
    .sort(
      (a, b) =>
        Number(b.overdue) - Number(a.overdue) ||
        (a.po.expected_delivery_date ?? "9999").localeCompare(
          b.po.expected_delivery_date ?? "9999",
        ),
    );
  const metrics = [
    { key: "bill", title: "Awaiting bill", icon: FileClock, tone: "warning" },
    { key: "ready", title: "Ready for stock", icon: PackageCheck, tone: "accent" },
    { key: "partial", title: "Partial receipts", icon: Truck, tone: "warning" },
    { key: "posted", title: "Stock updated", icon: CheckCircle2, tone: "success" },
  ] as const;
  function choose(value: Filter) {
    setFilter(value);
    setLimit(8);
  }
  return (
    <>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
            <LayoutDashboard className="size-5" aria-hidden="true" />
          </div>
          <div>
            <p className={label}>Materials &amp; procurement</p>
            <h1 className="mt-1.5 font-display text-3xl font-bold tracking-tight text-gradient light:[--gradient-primary:linear-gradient(135deg,#08744d,#036481)] md:text-4xl">
              Purchase Dashboard
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {new Date().toLocaleDateString(undefined, { dateStyle: "full" })}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BranchBadge />
          <NotificationBell />
          <Button
            aria-label="Refresh purchases"
            variant="outline"
            size="icon"
            disabled={busy}
            onClick={() => queries.forEach((q) => void q.refetch())}
          >
            <RefreshCw className={cn("size-4", busy && "animate-spin")} />
          </Button>
        </div>
      </header>
      {failed.length > 0 && (
        <Card
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
        >
          <span>
            Could not refresh {failed.join(", ")}. Previously loaded records may be out of date.
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => queries.filter((q) => q.isError).forEach((q) => void q.refetch())}
          >
            Retry
          </Button>
        </Card>
      )}
      {queries.some((q) => q.isPending) && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          Loading branch purchases…
        </p>
      )}
      {orderDataReady && (
        <section className="mb-6 rounded-xl border border-border/60 bg-card/60 p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className={label}>Supplier bill value</h2>
              <p className="mt-2 break-all font-display text-3xl font-bold tabular-nums md:text-5xl">
                {money.format(total)}
              </p>
            </div>
            <div className="sm:text-right">
              <p className="font-display text-3xl font-bold text-primary md:text-4xl">
                {activeIds.size ? percent + "%" : "—"}
              </p>
              <p className={label}>Orders received</p>
            </div>
          </div>
          <Progress
            value={percent}
            aria-valuenow={percent}
            aria-label="Orders fully received"
            className="mt-4 h-2.5"
          />
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>
              {posted} of {activeIds.size} orders complete
            </span>
            <span>
              {bills.length} {bills.length === 1 ? "bill" : "bills"} · all dates
            </span>
            <span>Excludes cancelled orders and voided bills</span>
          </div>
        </section>
      )}
      <section
        aria-label="Purchase priorities"
        className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6"
      >
        <Link
          to="/purchase-requests"
          className="min-w-0 rounded-2xl hover:ring-1 hover:ring-primary [&>div]:h-full"
        >
          <KpiCard
            icon={ClipboardList}
            label="To order"
            value={requests.data ? demand.length : "—"}
            sub="Open requests"
          />
        </Link>
        {metrics.map((m) => (
          <button
            key={m.key}
            type="button"
            className="min-w-0 rounded-2xl hover:ring-1 hover:ring-primary aria-pressed:ring-2 aria-pressed:ring-primary [&>div]:h-full"
            disabled={!orderDataReady}
            aria-pressed={filter === m.key}
            onClick={() => {
              choose(filter === m.key ? "all" : m.key);
              setSearch("");
              document.getElementById("order-register")?.scrollIntoView({ block: "start" });
            }}
          >
            <KpiCard
              icon={m.icon}
              label={m.title}
              value={orderDataReady ? count(m.key) : "—"}
              tone={orderDataReady && count(m.key) ? m.tone : "default"}
            />
          </button>
        ))}
        <a
          href="#low-stock"
          className="min-w-0 rounded-2xl hover:ring-1 hover:ring-primary [&>div]:h-full"
        >
          <KpiCard
            icon={TriangleAlert}
            label="Low stock"
            value={lowStock.data?.length ?? "—"}
            tone={lowStock.data?.length ? "danger" : "default"}
          />
        </a>
      </section>
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <Card className="glass min-w-0 rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className={label}>Priority actions</h2>
            <Link to="/purchase-orders" className="text-xs text-primary">
              Purchase orders →
            </Link>
          </div>
          {demand.length > 0 && (
            <Link
              className="flex items-center justify-between gap-2 border-b py-3 text-sm"
              to="/purchase-requests"
            >
              {demand.length} {demand.length === 1 ? "request" : "requests"} with quantities to
              order
              <ArrowRight className="size-4" />
            </Link>
          )}
          {orderDataReady && requests.data && !tasks.length && !demand.length && (
            <p className="text-sm text-muted-foreground">No open purchasing tasks.</p>
          )}
          {orderDataReady &&
            tasks.slice(0, 5).map(({ po, overdue, group, stage }) => (
              <Link
                key={po.id}
                to="/purchase-orders"
                search={{ po: po.id }}
                className="flex items-center justify-between gap-3 border-b py-3 text-sm last:border-0 hover:text-primary"
              >
                <span className="min-w-0 break-words">
                  {po.po_number} · {po.supplier?.name}
                  <span
                    className={cn(
                      "block text-xs text-muted-foreground",
                      overdue && "text-rose-500",
                    )}
                  >
                    {overdue ? "Overdue · " : ""}
                    {po.expected_delivery_date ?? "No due date"}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs">
                  {group === "bill"
                    ? "Upload bill"
                    : stage === "draft"
                      ? "Review draft"
                      : group === "ready"
                        ? "Post receipt"
                        : "Review delivery"}
                  <ChevronRight className="size-4" />
                </span>
              </Link>
            ))}
        </Card>
        <Card id="low-stock" className="glass min-w-0 rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className={label}>Low stock materials</h2>
            <Link to="/suppliers" className="text-xs text-primary">
              Suppliers →
            </Link>
          </div>
          {!lowStock.data ? (
            <p className="text-sm text-muted-foreground">
              {lowStock.isPending ? "Loading stock…" : "Stock levels unavailable."}
            </p>
          ) : !lowStock.data.length ? (
            <p className="text-sm text-muted-foreground">
              No stocked materials below {LOW_STOCK_THRESHOLD} units.
            </p>
          ) : (
            <div className="max-h-80 overflow-auto divide-y">
              {lowStock.data.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <span className="break-words">{m.name}</span>
                  <span className="tabular-nums">
                    <span className="font-semibold text-rose-500">
                      {m.stock} {m.unit}
                    </span>{" "}
                    <span className="text-xs text-muted-foreground">
                      · below {LOW_STOCK_THRESHOLD}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
      {orderDataReady && (
        <Card id="order-register" className="glass mb-6 scroll-mt-4 rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className={cn(label, "flex items-center gap-2")}>
              <Receipt className="size-4" />
              Purchase history · {matches.length}
            </h2>
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
              <Input
                type="search"
                className="pl-9"
                aria-label="Search purchase history"
                placeholder="PO, supplier, bill or material"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setLimit(8);
                }}
              />
            </div>
          </div>
          <div className="my-4 flex flex-wrap gap-2">
            {filters.map(([value, title]) => (
              <button
                key={value}
                className="rounded-full border px-3 py-1.5 text-xs text-muted-foreground aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary"
                aria-pressed={value === filter}
                onClick={() => choose(value)}
              >
                {title}
              </button>
            ))}
          </div>
          <div className="divide-y">
            {matches.slice(0, limit).map(({ po, stage, lines, bill }) => (
              <Link
                key={po.id}
                to="/purchase-orders"
                search={{ po: po.id }}
                className="grid items-center gap-2 py-4 text-sm hover:text-primary md:grid-cols-[1.1fr_1.7fr_1fr_1fr]"
              >
                <div className="min-w-0 break-words font-semibold">
                  {po.po_number}
                  <div className="text-xs font-normal text-muted-foreground">
                    {po.supplier?.name} · {new Date(po.created_at).toLocaleDateString()}
                  </div>
                </div>
                <div className="min-w-0 break-words">
                  {lines.map((l) => l.raw_material?.name).join(", ")}
                  <div className="text-xs text-muted-foreground">
                    Ordered {quantitySummary(lines)} · Received{" "}
                    {quantitySummary(lines.map((l) => ({ ...l, quantity: l.received_qty ?? 0 })))}
                  </div>
                </div>
                <div>
                  {bill?.voided_at
                    ? "Voided"
                    : (bill?.supplier_invoice_number ??
                      (po.raw_material_id ? "Legacy order" : "No bill"))}
                  <div className="text-xs text-muted-foreground">
                    {bill && !bill.voided_at
                      ? money.format(Number(bill.total_amount ?? bill.invoice_amount))
                      : ""}
                  </div>
                </div>
                <span className="flex items-center justify-between gap-2 text-xs font-medium">
                  {stageLabels[stage]}
                  <ChevronRight className="size-4" />
                </span>
              </Link>
            ))}
            {!matches.length && (
              <p className="py-6 text-sm text-muted-foreground">No matching orders.</p>
            )}
          </div>
          {matches.length > limit && (
            <Button variant="outline" size="sm" onClick={() => setLimit(limit + 8)}>
              Show more
            </Button>
          )}
        </Card>
      )}
      {requests.data && (
        <Card className="glass rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className={cn(label, "flex items-center gap-2")}>
              <Package className="size-4" />
              Daily purchase requests
            </h2>
            <Input
              aria-label="Request date"
              type="date"
              className="w-auto"
              value={day}
              onChange={(e) => setDay(e.target.value || today)}
            />
          </div>
          {daily.length === 0 && (
            <p className="text-sm text-muted-foreground">No requests for this date.</p>
          )}
          {daily.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 border-t py-3 text-sm"
            >
              <span>
                {r.raw_material?.name} · {r.quantity} {r.unit}
              </span>
              <span className="text-xs capitalize text-muted-foreground">
                {r.priority} · {r.status}
              </span>
            </div>
          ))}
        </Card>
      )}
    </>
  );
}
