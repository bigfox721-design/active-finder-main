import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PageHeading } from "@/components/PageHeading";
import { AppShell } from "@/components/AppShell";
import { ExportButtons } from "@/components/ExportButtons";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEntries, useProducts } from "@/hooks/useProduction";
import { supabase } from "@/integrations/supabase/client";
import { fmtNum, pct, statusOf } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  ComposedChart,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import {
  History as HistoryIcon,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  LineChart as LineIcon,
  Loader2,
  PieChart as PieIcon,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

type Range = "daily" | "weekly" | "monthly";
type ChartKind = "bar" | "line" | "pie" | "manpower";
type ChartPoint = { label: string; target: number; completed: number; manpower: number };

const PAGE_SIZE = 14;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const COLORS = [
  "hsl(48 96% 53%)",
  "hsl(25 95% 53%)",
  "hsl(217 91% 60%)",
  "hsl(142 71% 45%)",
  "hsl(280 90% 65%)",
  "hsl(0 84% 60%)",
  "hsl(190 90% 50%)",
  "hsl(330 81% 60%)",
];

const CHART_KINDS: { key: ChartKind; label: string; Icon: LucideIcon }[] = [
  { key: "bar", label: "Bar", Icon: BarChart3 },
  { key: "line", label: "Line", Icon: LineIcon },
  { key: "pie", label: "Pie", Icon: PieIcon },
  { key: "manpower", label: "Manpower", Icon: Users },
];

const STATUS_CFG = {
  reached: { label: "Completed", cls: "border-success/30 bg-success/10 text-success" },
  warning: { label: "Partially Completed", cls: "border-warning/30 bg-warning/10 text-warning" },
  missed: {
    label: "Not Achieved",
    cls: "border-destructive/30 bg-destructive/10 text-destructive",
  },
  pending: { label: "In Progress", cls: "border-accent/30 bg-accent/10 text-accent" },
} as const;

const tooltipStyle: React.CSSProperties = {
  background: "hsl(var(--popover))",
  border: "1px solid hsl(var(--border))",
  borderRadius: 10,
  fontSize: 12,
  color: "hsl(var(--popover-foreground))",
  padding: "8px 12px",
};

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const daysInMonth = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

const numVal = (v: number | string | null | undefined) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Returns weeks of a month, each week is array of {day, date} for Mon..Sun.
// Week 1 starts on the 1st, days before Monday in that ISO-style week are still part of week 1's row but only show in-month dates.
function weeksOfMonth(y: number, m: number) {
  const total = daysInMonth(y, m);
  const weeks: { label: string; days: { day: number; date: string; weekday: string }[] }[] = [];
  const wdNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  let current: { day: number; date: string; weekday: string }[] = [];
  let weekIdx = 1;

  for (let d = 1; d <= total; d++) {
    const dt = new Date(y, m, d);
    // JS: 0=Sun..6=Sat. Convert to Mon=0..Sun=6
    const idx = (dt.getDay() + 6) % 7;
    if (d === 1 && idx !== 0) {
      // pad start with placeholders so Monday aligns
      for (let i = 0; i < idx; i++) current.push({ day: 0, date: "", weekday: wdNames[i] });
    }
    current.push({ day: d, date: iso(y, m, d), weekday: wdNames[idx] });
    if (idx === 6 || d === total) {
      // pad end if last week
      while (current.length < 7) {
        current.push({ day: 0, date: "", weekday: wdNames[current.length] });
      }
      weeks.push({ label: `Week ${weekIdx}`, days: current });
      weekIdx++;
      current = [];
    }
  }
  return weeks;
}

type TipRow = {
  dataKey?: string | number;
  name?: string | number;
  color?: string;
  value?: number | string;
  payload?: { name?: string; value?: number; percentage?: number };
};

const AnalyticsTip = ({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: TipRow[];
  label?: string | number;
}) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={tooltipStyle}>
      <div className="mb-1 font-semibold">{label}</div>
      {payload.map((row) => (
        <div key={String(row.dataKey ?? row.name)} className="flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: row.color }} />
          <span>
            {row.name}: <strong>{fmtNum(numVal(row.value))}</strong>
          </span>
        </div>
      ))}
    </div>
  );
};

const PieTip = ({ active, payload }: { active?: boolean; payload?: TipRow[] }) => {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  if (!p) return null;
  return (
    <div style={tooltipStyle}>
      <div className="font-semibold">{p.name}</div>
      <div>
        {fmtNum(numVal(p.value))} ({numVal(p.percentage)}%)
      </div>
    </div>
  );
};

const StatusPill = ({ completed, target }: { completed: number; target: number }) => {
  const cfg = STATUS_CFG[statusOf(completed, target)];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium",
        cfg.cls,
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {cfg.label}
    </span>
  );
};

const InsightStrip = ({ totals }: { totals: { target: number; completed: number } }) => {
  const achievement = totals.target > 0 ? pct(totals.completed, totals.target) : 0;
  const shortfall = Math.max(totals.target - totals.completed, 0);
  const items = [
    { label: "Target", value: fmtNum(totals.target), cls: "text-foreground" },
    { label: "Completed", value: fmtNum(totals.completed), cls: "text-primary" },
    {
      label: "Achievement",
      value: `${achievement}%`,
      cls: achievement >= 85 ? "text-primary" : "text-accent",
    },
    {
      label: "Shortfall",
      value: fmtNum(shortfall),
      cls: shortfall > 0 ? "text-warning" : "text-muted-foreground",
    },
  ];
  return (
    <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border/60 pt-3 sm:grid-cols-4">
      {items.map((it) => (
        <div key={it.label} className="rounded-md border border-border/50 bg-muted/30 px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {it.label}
          </div>
          <div className={cn("mt-0.5 text-sm font-semibold tabular-nums", it.cls)}>{it.value}</div>
        </div>
      ))}
    </div>
  );
};

const AnalyticsPanel = ({
  title,
  data,
  pie,
  hasData,
  totals,
}: {
  title: string;
  data: ChartPoint[];
  pie: { name: string; value: number; percentage: number }[];
  hasData: boolean;
  totals: { target: number; completed: number };
}) => {
  const [kind, setKind] = useState<ChartKind>("bar");
  const chartData = useMemo(
    () => data.map((d) => ({ ...d, remaining: Math.max(d.target - d.completed, 0) })),
    [data],
  );
  const xInterval = data.length > 16 ? Math.max(1, Math.ceil(data.length / 10) - 1) : 0;

  const axisTick = { fontSize: 10, fill: "hsl(var(--muted-foreground))" };

  return (
    <Card className="rounded-lg p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold">{title}</h3>
          <p className="text-xs text-muted-foreground">Production output vs target</p>
        </div>
        <div className="flex gap-1 rounded-lg border border-border/60 bg-secondary/60 p-1">
          {CHART_KINDS.map(({ key, label, Icon }) => (
            <button
              key={key}
              onClick={() => setKind(key)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-smooth",
                kind === key
                  ? "bg-accent/15 text-accent shadow-[0_0_10px_-6px_hsl(190_100%_60%_/_0.7)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="h-[288px] w-full">
        {!hasData ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-border/60 bg-secondary/50">
              <BarChart3 className="h-5 w-5 text-muted-foreground" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">No production data</p>
              <p className="mt-1 text-xs text-muted-foreground">
                There is no production data for the selected filters.
              </p>
            </div>
          </div>
        ) : (
          <ResponsiveContainer>
            {kind === "pie" ? (
              pie.length === 0 ? (
                <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">
                  No completed production yet.
                </div>
              ) : (
                <PieChart>
                  <Pie
                    data={pie}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={55}
                    outerRadius={95}
                    paddingAngle={pie.length > 1 ? 3 : 0}
                    isAnimationActive={false}
                  >
                    {pie.map((_, i) => (
                      <Cell key={i} fill={COLORS[i % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip content={<PieTip />} />
                  <Legend
                    wrapperStyle={{ fontSize: 11 }}
                    formatter={(value, _e, i) => {
                      const d = pie[i];
                      return d ? `${value}: ${fmtNum(d.value)} (${d.percentage}%)` : value;
                    }}
                  />
                </PieChart>
              )
            ) : kind === "bar" ? (
              <BarChart data={chartData} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  tickLine={false}
                  axisLine={{ stroke: "hsl(var(--border))" }}
                  interval={xInterval}
                />
                <YAxis
                  tick={axisTick}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                  width={32}
                />
                <Tooltip
                  content={<AnalyticsTip />}
                  cursor={{ fill: "hsl(var(--muted-foreground) / 0.06)" }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar
                  dataKey="target"
                  name="Target"
                  fill="hsl(var(--muted-foreground))"
                  fillOpacity={0.55}
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="completed"
                  name="Completed"
                  fill="hsl(var(--primary))"
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="remaining"
                  name="Remaining"
                  fill="hsl(38 92% 55%)"
                  fillOpacity={0.8}
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
              </BarChart>
            ) : kind === "line" ? (
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  tickLine={false}
                  axisLine={{ stroke: "hsl(var(--border))" }}
                  interval={xInterval}
                />
                <YAxis
                  tick={axisTick}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                  width={32}
                />
                <Tooltip content={<AnalyticsTip />} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line
                  type="monotone"
                  dataKey="target"
                  name="Target"
                  stroke="hsl(var(--muted-foreground))"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="completed"
                  name="Completed"
                  stroke="hsl(var(--primary))"
                  strokeWidth={2.5}
                  dot={{ r: 2.5 }}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="remaining"
                  name="Remaining"
                  stroke="hsl(38 92% 55%)"
                  strokeWidth={1.5}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            ) : (
              <ComposedChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  tickLine={false}
                  axisLine={{ stroke: "hsl(var(--border))" }}
                  interval={xInterval}
                />
                <YAxis
                  yAxisId="left"
                  tick={axisTick}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                  width={32}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  tick={axisTick}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                  width={32}
                />
                <Tooltip
                  content={<AnalyticsTip />}
                  cursor={{ fill: "hsl(var(--muted-foreground) / 0.06)" }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar
                  yAxisId="left"
                  dataKey="completed"
                  name="Completed"
                  fill="hsl(var(--primary))"
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="manpower"
                  name="Manpower"
                  stroke="hsl(25 95% 53%)"
                  strokeWidth={2.5}
                  dot={{ r: 2.5 }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            )}
          </ResponsiveContainer>
        )}
      </div>

      {hasData && <InsightStrip totals={totals} />}
    </Card>
  );
};

export default function History() {
  const [range, setRange] = useState<Range>("daily");
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [filterProductId, setFilterProductId] = useState("");
  const [filterSubProductId, setFilterSubProductId] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [range, year, month, filterProductId, filterSubProductId]);

  const { data: products = [] } = useProducts();
  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as { id: string; product_id: string; name: string }[];
    },
  });

  const filteredSubProducts = useMemo(
    () =>
      filterProductId ? subProducts.filter((s) => s.product_id === filterProductId) : subProducts,
    [subProducts, filterProductId],
  );

  // Fetch range based on selection
  const { from, to } = useMemo(() => {
    if (range === "monthly") {
      return { from: iso(year, 0, 1), to: iso(year, 11, 31) };
    }
    const last = daysInMonth(year, month);
    return { from: iso(year, month, 1), to: iso(year, month, last) };
  }, [range, year, month]);

  const { data: rawEntries = [], isLoading } = useEntries({ from, to });

  // Filter entries by product / sub-product
  const entries = useMemo(() => {
    let filtered = rawEntries;
    if (filterSubProductId) {
      filtered = filtered.filter((e) => e.product_id === filterSubProductId);
    } else if (filterProductId) {
      const subIds = new Set(
        subProducts.filter((s) => s.product_id === filterProductId).map((s) => s.id),
      );
      filtered = filtered.filter(
        (e) => e.product_id === filterProductId || subIds.has(e.product_id),
      );
    }
    return filtered;
  }, [rawEntries, filterProductId, filterSubProductId, subProducts]);

  const byDate = useMemo(() => {
    const map = new Map<string, { target: number; completed: number }>();
    for (const e of entries) {
      const cur = map.get(e.entry_date) ?? { target: 0, completed: 0 };
      cur.target += e.target_qty;
      cur.completed += e.completed_qty;
      map.set(e.entry_date, cur);
    }
    return map;
  }, [entries]);

  // Aggregate by month index for monthly view
  const byMonth = useMemo(() => {
    const arr = Array.from({ length: 12 }, () => ({ target: 0, completed: 0 }));
    for (const e of entries) {
      const dt = new Date(e.entry_date);
      if (dt.getFullYear() === year) {
        arr[dt.getMonth()].target += e.target_qty;
        arr[dt.getMonth()].completed += e.completed_qty;
      }
    }
    return arr;
  }, [entries, year]);

  const manpowerByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) {
      map.set(e.entry_date, (map.get(e.entry_date) ?? 0) + (e.manpower ?? 0));
    }
    return map;
  }, [entries]);

  const manpowerByMonth = useMemo(() => {
    const arr = Array.from({ length: 12 }, () => 0);
    for (const e of entries) {
      const dt = new Date(e.entry_date);
      if (dt.getFullYear() === year) {
        arr[dt.getMonth()] += e.manpower ?? 0;
      }
    }
    return arr;
  }, [entries, year]);

  const totals = useMemo(() => {
    let target = 0;
    let completed = 0;
    for (const e of entries) {
      target += e.target_qty;
      completed += e.completed_qty;
    }
    return { target, completed };
  }, [entries]);

  const pieData = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) {
      const name = e.product?.name ?? "—";
      map.set(name, (map.get(name) ?? 0) + e.completed_qty);
    }
    const total = [...map.values()].reduce((s, v) => s + v, 0);
    return [...map.entries()]
      .map(([name, value]) => ({ name, value, percentage: pct(value, total) }))
      .filter((p) => p.value > 0);
  }, [entries]);

  const totalDays = daysInMonth(year, month);
  const weeks = useMemo(() => weeksOfMonth(year, month), [year, month]);

  const chartData = useMemo<ChartPoint[]>(() => {
    if (range === "daily") {
      return Array.from({ length: totalDays }, (_, i) => {
        const d = i + 1;
        const date = iso(year, month, d);
        const v = byDate.get(date);
        return {
          label: `${MONTHS[month].slice(0, 3)} ${d}`,
          target: v?.target ?? 0,
          completed: v?.completed ?? 0,
          manpower: manpowerByDate.get(date) ?? 0,
        };
      });
    }
    if (range === "weekly") {
      return weeks.map((w) => {
        const t = w.days.reduce(
          (acc, d) => {
            if (!d.date) return acc;
            const v = byDate.get(d.date);
            if (v) {
              acc.target += v.target;
              acc.completed += v.completed;
            }
            acc.manpower += manpowerByDate.get(d.date) ?? 0;
            return acc;
          },
          { target: 0, completed: 0, manpower: 0 },
        );
        return { label: w.label, ...t };
      });
    }
    return MONTHS.map((m, i) => ({
      label: m.slice(0, 3),
      target: byMonth[i].target,
      completed: byMonth[i].completed,
      manpower: manpowerByMonth[i],
    }));
  }, [range, totalDays, year, month, byDate, weeks, byMonth, manpowerByDate, manpowerByMonth]);

  const hasData =
    entries.length > 0 &&
    (totals.completed > 0 || chartData.some((d) => d.target > 0 || d.completed > 0));

  const yearOptions = useMemo(() => {
    const y = now.getFullYear();
    return [y - 2, y - 1, y, y + 1];
  }, [now]);

  const rowCount = range === "daily" ? totalDays : range === "weekly" ? weeks.length : 12;
  const pageCount = range === "daily" ? Math.ceil(totalDays / PAGE_SIZE) : 1;
  const dayRows = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    const n = Math.min(PAGE_SIZE, Math.max(totalDays - start, 0));
    return Array.from({ length: n }, (_, i) => start + i + 1);
  }, [page, totalDays]);

  const tableHeadCls =
    "px-4 py-2.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground";
  const tableHeadRightCls =
    "px-4 py-2.5 text-right text-[11px] font-medium uppercase tracking-wider text-muted-foreground";
  const rowCls =
    "border-t border-border/60 transition-smooth hover:bg-secondary/40 hover:ring-1 hover:ring-inset hover:ring-accent/30";

  return (
    <AppShell>
      <div className="mb-4">
        <div>
          <PageHeading icon={<HistoryIcon />}>
            <h1 className="font-display text-3xl font-bold tracking-tight">
              Production <span className="text-gradient">History</span>
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Filter, analyze, and export past performance.
            </p>
          </PageHeading>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-lg border border-border/60 bg-secondary/60 p-1">
            {(["daily", "weekly", "monthly"] as Range[]).map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={cn(
                  "rounded-md border px-3 py-1.5 text-xs font-medium capitalize transition-smooth",
                  range === r
                    ? "border-primary/40 bg-gradient-to-r from-accent/25 to-primary/25 text-foreground shadow-[0_0_14px_-7px_hsl(190_100%_60%_/_0.7)]"
                    : "border-transparent text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                {r}
              </button>
            ))}
          </div>
          {range !== "monthly" && (
            <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
              <SelectTrigger className="h-9 w-28 border-border/60 bg-secondary/60 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MONTHS.map((m, i) => (
                  <SelectItem key={m} value={String(i)} className="text-xs">
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
            <SelectTrigger className="h-9 w-28 border-border/60 bg-secondary/60 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {yearOptions.map((y) => (
                <SelectItem key={y} value={String(y)} className="text-xs">
                  {y}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={filterProductId || "__all"}
            onValueChange={(v) => {
              setFilterProductId(v === "__all" ? "" : v);
              setFilterSubProductId("");
            }}
          >
            <SelectTrigger className="h-9 w-44 border-border/60 bg-secondary/60 text-xs">
              <SelectValue placeholder="All products" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all" className="text-xs">
                All products
              </SelectItem>
              {products.map((p) => (
                <SelectItem key={p.id} value={p.id} className="text-xs">
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {filteredSubProducts.length > 0 && (
            <Select
              value={filterSubProductId || "__all"}
              onValueChange={(v) => setFilterSubProductId(v === "__all" ? "" : v)}
            >
              <SelectTrigger className="h-9 w-36 border-border/60 bg-secondary/60 text-xs">
                <SelectValue placeholder="All sub" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all" className="text-xs">
                  All sub
                </SelectItem>
                {filteredSubProducts.map((sp) => (
                  <SelectItem key={sp.id} value={sp.id} className="text-xs">
                    {sp.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <div className="ml-auto">
            <ExportButtons entries={entries} />
          </div>
        </div>
      </div>

      <div className="mb-4">
        <AnalyticsPanel
          title={
            range === "daily"
              ? "Daily Performance"
              : range === "weekly"
                ? "Weekly Performance"
                : "Monthly Performance"
          }
          data={chartData}
          pie={pieData}
          hasData={hasData}
          totals={totals}
        />
      </div>

      <Card className="overflow-hidden rounded-lg">
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="font-display text-sm font-semibold">
            {range === "daily" && `Daily · ${MONTHS[month]} ${year}`}
            {range === "weekly" && `Weekly · ${MONTHS[month]} ${year}`}
            {range === "monthly" && `Monthly · ${year}`}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{rowCount} entries</p>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            {/* DAILY: Days 1..N of selected month */}
            {range === "daily" && (
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-secondary/40">
                  <tr>
                    <th className={tableHeadCls}>Day</th>
                    <th className={tableHeadCls}>Date</th>
                    <th className={tableHeadRightCls}>Target</th>
                    <th className={tableHeadRightCls}>Completed</th>
                    <th className={tableHeadRightCls}>Achievement</th>
                    <th className={tableHeadCls}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {dayRows.map((d) => {
                    const date = iso(year, month, d);
                    const v = byDate.get(date) ?? { target: 0, completed: 0 };
                    const dt = new Date(year, month, d);
                    return (
                      <tr key={d} className={rowCls}>
                        <td className="px-4 py-2.5">
                          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-border/60 bg-secondary/60 px-1.5 text-[11px] font-semibold tabular-nums">
                            {d}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="font-medium text-foreground">
                            {MONTHS[month].slice(0, 3)} {d}
                          </span>
                          <span className="ml-1.5 text-xs text-muted-foreground">
                            {dt.toLocaleDateString(undefined, { weekday: "short" })}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtNum(v.target)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                          {fmtNum(v.completed)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                          {v.target > 0 ? `${pct(v.completed, v.target)}%` : "—"}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusPill completed={v.completed} target={v.target} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* WEEKLY: Week 1..N of month, each week Mon..Sun */}
            {range === "weekly" && (
              <div className="divide-y divide-border">
                {weeks.map((w) => {
                  const weekTotals = w.days.reduce(
                    (acc, d) => {
                      if (!d.date) return acc;
                      const v = byDate.get(d.date);
                      if (v) {
                        acc.target += v.target;
                        acc.completed += v.completed;
                      }
                      return acc;
                    },
                    { target: 0, completed: 0 },
                  );
                  return (
                    <div key={w.label} className="p-4">
                      <div className="mb-2 flex items-center justify-between">
                        <h4 className="font-display text-sm font-semibold">{w.label}</h4>
                        <div className="text-xs text-muted-foreground">
                          Target:{" "}
                          <span className="font-semibold tabular-nums text-foreground">
                            {fmtNum(weekTotals.target)}
                          </span>
                          <span className="mx-2">·</span>
                          Completed:{" "}
                          <span className="font-semibold tabular-nums text-foreground">
                            {fmtNum(weekTotals.completed)}
                          </span>
                        </div>
                      </div>
                      <table className="w-full min-w-[560px] text-sm">
                        <thead className="bg-secondary/40">
                          <tr>
                            <th className={tableHeadCls}>Day</th>
                            <th className={tableHeadCls}>Date</th>
                            <th className={tableHeadRightCls}>Target</th>
                            <th className={tableHeadRightCls}>Completed</th>
                            <th className={tableHeadCls}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {w.days.map((d, i) => {
                            if (!d.date) {
                              return (
                                <tr key={i} className="border-t border-border/60 opacity-40">
                                  <td className="px-4 py-2.5">{d.weekday}</td>
                                  <td className="px-4 py-2.5 text-muted-foreground">—</td>
                                  <td className="px-4 py-2.5 text-right">—</td>
                                  <td className="px-4 py-2.5 text-right">—</td>
                                  <td className="px-4 py-2.5 text-muted-foreground">—</td>
                                </tr>
                              );
                            }
                            const v = byDate.get(d.date) ?? {
                              target: 0,
                              completed: 0,
                            };
                            return (
                              <tr key={i} className={rowCls}>
                                <td className="px-4 py-2.5 font-medium">{d.weekday}</td>
                                <td className="px-4 py-2.5 tabular-nums text-muted-foreground">
                                  {MONTHS[month].slice(0, 3)} {d.day}
                                </td>
                                <td className="px-4 py-2.5 text-right tabular-nums">
                                  {fmtNum(v.target)}
                                </td>
                                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                                  {fmtNum(v.completed)}
                                </td>
                                <td className="px-4 py-2.5">
                                  <StatusPill completed={v.completed} target={v.target} />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </div>
            )}

            {/* MONTHLY: Jan..Dec for selected year */}
            {range === "monthly" && (
              <table className="w-full min-w-[480px] text-sm">
                <thead className="bg-secondary/40">
                  <tr>
                    <th className={tableHeadCls}>Month</th>
                    <th className={tableHeadRightCls}>Target</th>
                    <th className={tableHeadRightCls}>Completed</th>
                    <th className={tableHeadCls}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {MONTHS.map((m, i) => {
                    const v = byMonth[i];
                    return (
                      <tr key={m} className={rowCls}>
                        <td className="px-4 py-2.5 font-medium">{m}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtNum(v.target)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                          {fmtNum(v.completed)}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusPill completed={v.completed} target={v.target} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {range === "daily" && pageCount > 1 && (
          <div className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-3">
            <span className="text-xs text-muted-foreground">
              Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, totalDays)} of{" "}
              {totalDays} entries
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                aria-label="Previous page"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-smooth hover:bg-secondary/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              {Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  onClick={() => setPage(n)}
                  className={cn(
                    "h-7 min-w-7 rounded-md border px-2 text-xs font-medium transition-smooth",
                    page === n
                      ? "border-accent/60 bg-accent/10 text-accent"
                      : "border-border/60 text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                  )}
                >
                  {n}
                </button>
              ))}
              <button
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                disabled={page === pageCount}
                aria-label="Next page"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-smooth hover:bg-secondary/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </Card>
    </AppShell>
  );
}
