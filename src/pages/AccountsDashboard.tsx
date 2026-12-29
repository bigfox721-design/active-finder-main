import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileClock,
  Files,
  ReceiptText,
  PackageOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  TriangleAlert,
  Truck,
} from "lucide-react";
import { KpiCard } from "@/components/KpiCard";
import { Progress } from "@/components/ui/progress";
import { AppShell } from "@/components/AppShell";
import { BranchBadge } from "@/components/BranchBadge";
import { NotificationBell } from "@/components/NotificationBell";
import { AccountsOperations } from "@/components/AccountsOperations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useBranch } from "@/hooks/useBranch";
import { supabase } from "@/integrations/supabase/client";
import { Link } from "@/lib/router-shim";
import { cn } from "@/lib/utils";
import {
  filterInvoices,
  confirmedQuantity,
  receiptStatus,
  type AccountInvoice,
  type InvoiceFilter,
} from "@/lib/accounts-invoices";

const stages = {
  waiting: {
    label: "Awaiting copy",
    icon: FileClock,
    color: "text-amber-400 light:text-amber-800",
    bg: "bg-amber-500/10",
  },
  ready: {
    label: "Ready to verify",
    icon: ShieldCheck,
    color: "text-sky-400 light:text-sky-800",
    bg: "bg-sky-500/10",
  },
  short: {
    label: "Short receipt",
    icon: TriangleAlert,
    color: "text-rose-400 light:text-rose-800",
    bg: "bg-rose-500/10",
  },
  verified: { label: "Verified", icon: CheckCircle2, color: "text-primary", bg: "bg-primary/10" },
};
const keys = Object.keys(stages) as (keyof typeof stages)[];
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const date = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const pageSize = 8;

async function loadInvoices(branchId: string) {
  const rows: AccountInvoice[] = [];
  // Fetch the whole branch in stable batches so the summary includes older invoices.
  for (;;) {
    const { data, error, count } = await supabase
      .from("bigfox_sales_order_invoices" as never)
      .select(
        `id,sales_order_id,invoice_number,invoice_date,invoiced_qty,total_amount,
        order:bigfox_sales_orders(so_number,customer_name),
        receipt:bigfox_sales_order_invoice_receipts(confirmed_qty),
        documents:bigfox_sales_order_invoice_documents(document_type,is_current)`,
        { count: "exact" },
      )
      .eq("branch_id", branchId)
      .eq("status", "active")
      .order("invoice_date", { ascending: false })
      .order("id")
      .range(rows.length, rows.length + 499);
    if (error) throw error;
    if (!data?.length) break;
    rows.push(...(data as unknown as AccountInvoice[]));
    if (count !== null && rows.length >= count) break;
  }
  return rows;
}

function InvoiceDesk({ branchId }: { branchId: string }) {
  const query = useQuery({
    queryKey: ["bfso-invoices", "accounts", branchId],
    queryFn: () => loadInvoices(branchId),
    staleTime: 0,
  });
  const [filter, setFilter] = useState<InvoiceFilter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const rows = query.data ?? [];
  const counts = { waiting: 0, ready: 0, short: 0, verified: 0 };
  for (const row of rows) counts[receiptStatus(row)]++;
  const results = filterInvoices(rows, filter, search);
  const lastPage = Math.max(0, Math.ceil(results.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  const total = rows.reduce((sum, row) => sum + Math.round(row.total_amount * 100), 0) / 100;
  const progress = rows.length ? Math.round((counts.verified * 100) / rows.length) : 0;
  function select(value: InvoiceFilter) {
    setFilter(value);
    setPage(0);
  }
  if (query.isPending)
    return (
      <div
        role="status"
        className="rounded-2xl border bg-card p-12 text-center text-sm text-muted-foreground"
      >
        Loading branch invoices…
      </div>
    );
  return (
    <div className="space-y-6">
      {query.isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 p-4 text-sm"
        >
          {query.data
            ? "Refresh failed. Showing the last available invoices."
            : "Could not load invoices for this branch."}
          <Button onClick={() => query.refetch()} variant="outline" size="sm">
            Retry
          </Button>
        </div>
      )}
      {query.data && (
        <>
          <section
            aria-label="Invoice overview"
            className="rounded-xl border border-border/60 bg-card/60 p-5 md:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  Active invoice value
                </h2>
                <p className="mt-2 break-all font-display text-3xl font-bold leading-none tabular-nums sm:text-4xl md:text-5xl">
                  {money.format(total)}
                </p>
              </div>
              <div className="flex items-baseline gap-2 sm:block sm:text-right">
                <p className="font-display text-3xl font-bold leading-none tabular-nums text-primary md:text-4xl">
                  {rows.length ? progress + "%" : "—"}
                </p>
                <p className="mt-1 text-[11px] uppercase tracking-wider text-muted-foreground">
                  Verified
                </p>
              </div>
            </div>
            <Progress
              aria-label="Share of active invoices verified"
              aria-valuenow={progress}
              value={progress}
              className="mt-4 h-2.5"
            />
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span>
                {counts.verified} of {rows.length} verified
              </span>
              <span>{rows.length - counts.verified} remaining</span>
              <span>All dates</span>
              <span className="sm:ml-auto">
                Updated{" "}
                {new Date(query.dataUpdatedAt).toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </div>
          </section>
          <section
            aria-label="Triplicate status filters"
            className="grid grid-cols-2 gap-4 min-[1100px]:grid-cols-4"
          >
            {keys.map((key) => {
              const { label, icon } = stages[key];
              const tone = {
                waiting: "warning",
                ready: "accent",
                short: "danger",
                verified: "success",
              } as const;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => select(filter === key ? "all" : key)}
                  className="min-w-0 rounded-2xl transition-shadow hover:ring-1 hover:ring-primary/60 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-primary [&>div]:h-full"
                >
                  <KpiCard
                    label={label}
                    icon={icon}
                    value={counts[key]}
                    tone={counts[key] ? tone[key] : "default"}
                  />
                </button>
              );
            })}
          </section>
          <section className="glass rounded-2xl overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
              <div>
                <h2 className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  Triplicate verification{" "}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                    {results.length}
                  </span>
                  {filter !== "all" && (
                    <button
                      type="button"
                      onClick={() => select("all")}
                      className="rounded-full border border-primary/30 bg-primary/10 px-2 py-1 text-xs font-medium normal-case tracking-normal text-primary"
                      aria-label="Clear invoice status filter"
                    >
                      {stages[filter].label} ×
                    </button>
                  )}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {filter === "short"
                    ? "Review the quantity difference before closing the order."
                    : "Review sealed copies and confirm received quantities."}
                </p>
              </div>
              <div className="flex w-full gap-2 sm:w-auto">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
                  <Input
                    type="search"
                    aria-label="Search invoices, orders or customers"
                    placeholder="Invoice, order or customer"
                    className="h-10 rounded-xl bg-muted/40 pl-9 text-sm shadow-none sm:w-64"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(0);
                    }}
                  />
                </div>
                <Button
                  variant="outline"
                  size="icon"
                  className="size-10 rounded-xl bg-muted/40 shadow-none"
                  aria-label="Refresh invoices"
                  disabled={query.isFetching}
                  onClick={() => query.refetch()}
                >
                  <RefreshCw className={cn("size-4", query.isFetching && "animate-spin")} />
                </Button>
              </div>
            </div>
            <div className="hidden md:grid grid-cols-[1.35fr_1.45fr_1fr_1.1fr_1.25fr_16px] items-center gap-3 border-y bg-muted/50 px-6 py-3.5 text-xs font-medium text-muted-foreground">
              <span>Invoice</span>
              <span>Customer / order</span>
              <span className="text-right">Received / billed</span>
              <span className="text-right">Invoice total</span>
              <span className="pl-2">Triplicate</span>
            </div>
            <div className="divide-y">
              {results.slice(current * pageSize, (current + 1) * pageSize).map((row) => {
                const status = receiptStatus(row);
                const { label, color, bg, icon: Icon } = stages[status];
                return (
                  <Link
                    key={row.id}
                    to={`/bigfox-sales-orders/${row.sales_order_id}/invoices/${row.id}`}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-5 text-[13px] transition-colors hover:bg-primary/5 focus-visible:outline-offset-[-3px] md:grid-cols-[1.35fr_1.45fr_1fr_1.1fr_1.25fr_16px] md:px-6"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="hidden size-9 shrink-0 place-items-center rounded-xl border bg-muted/50 text-muted-foreground xl:grid">
                        <ReceiptText className="size-[17px]" />
                      </span>
                      <div className="min-w-0 break-words font-semibold">
                        {row.invoice_number}
                        <div className="mt-1 text-xs font-normal text-muted-foreground">
                          {date.format(new Date(row.invoice_date + "T00:00:00"))}
                        </div>
                      </div>
                    </div>
                    <div className="min-w-0 break-words font-medium max-md:col-span-2">
                      {row.order?.customer_name || "Customer unavailable"}
                      <div className="mt-1 text-xs font-normal text-muted-foreground">
                        {row.order?.so_number}
                      </div>
                    </div>
                    <span className="tabular-nums md:text-right">
                      <span className="md:hidden text-muted-foreground">Received </span>
                      {confirmedQuantity(row)} / {row.invoiced_qty}
                    </span>
                    <span className="break-all text-right font-semibold tabular-nums">
                      {money.format(row.total_amount)}
                    </span>
                    <span
                      className={cn(
                        "inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium max-md:col-start-2 max-md:row-start-1 md:ml-2",
                        color,
                        bg,
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      {label}
                    </span>
                    <ChevronRight className="hidden size-4 text-muted-foreground md:block" />
                  </Link>
                );
              })}
            </div>
            {!results.length && (
              <div className="grid justify-items-center gap-3 border-t px-4 py-12 text-center">
                <PackageOpen className="size-9 text-muted-foreground" />
                <h3 className="font-semibold">
                  {rows.length ? "No matching invoices" : "No active invoices in this branch"}
                </h3>
                {rows.length ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      select("all");
                      setSearch("");
                    }}
                  >
                    Clear filters
                  </Button>
                ) : (
                  <Link className="text-primary text-sm" to="/bigfox-sales-orders">
                    Open sales orders →
                  </Link>
                )}
              </div>
            )}
            {!!results.length && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
                <span aria-live="polite">
                  {current * pageSize + 1}–{Math.min((current + 1) * pageSize, results.length)} of{" "}
                  {results.length} ·{" "}
                  {filter === "all" ? "All active invoices" : stages[filter].label}
                </span>
                {lastPage > 0 && (
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label="Previous invoices"
                      disabled={!current}
                      onClick={() => setPage(current - 1)}
                    >
                      <ChevronLeft />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label="Next invoices"
                      disabled={current >= lastPage}
                      onClick={() => setPage(current + 1)}
                    >
                      <ChevronRight />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default function AccountsDashboard() {
  const { branchId } = useBranch();
  return (
    <AppShell>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Sales &amp; billing
          </p>
          <h1 className="mt-1.5 font-display text-3xl font-bold tracking-tight text-gradient light:[--gradient-primary:linear-gradient(135deg,#08744d,#036481)] md:text-4xl">
            Accounts Dashboard
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BranchBadge />
          <NotificationBell />
        </div>
      </header>
      {branchId && (
        <Tabs defaultValue="bigfox" key={branchId}>
          <TabsList
            aria-label="Accounts workflows"
            className="mb-6 flex h-auto w-full justify-start gap-5 rounded-none border-b bg-transparent p-0 sm:gap-8"
          >
            <TabsTrigger
              value="bigfox"
              className="-mb-px gap-2 rounded-none border-b-2 border-transparent px-0 py-3.5 text-xs font-semibold data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none sm:text-sm"
            >
              <Files className="size-4" />
              BigFox invoices
            </TabsTrigger>
            <TabsTrigger
              value="billing"
              className="-mb-px gap-2 rounded-none border-b-2 border-transparent px-0 py-3.5 text-xs font-semibold data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none sm:text-sm"
            >
              <Truck className="size-4" />
              Billing &amp; dispatch
            </TabsTrigger>
          </TabsList>
          <TabsContent value="bigfox">
            <InvoiceDesk branchId={branchId} />
          </TabsContent>
          <TabsContent value="billing">
            <AccountsOperations />
          </TabsContent>
        </Tabs>
      )}
    </AppShell>
  );
}
