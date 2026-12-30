import { useMemo, useState } from "react";
import { BarChart3, LineChart, PieChart, Users } from "lucide-react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { EntryWithProduct } from "@/lib/types";
import { fmtNum, localISO } from "@/lib/format";
import { cn } from "@/lib/utils";

import styles from "./ManagerProductionChart.module.css";

const modes = [
  ["Pie", PieChart],
  ["Bar", BarChart3],
  ["Line", LineChart],
  ["Manpower", Users],
] as const;
const palette = ["#7955ed", "#00bfa5", "#ffac32", "#ec4899", "#2d9cff", "#fc655d", "#8fc83e"];
const fallbackColor = "#7955ed";
/** Always returns a valid hex colour for a slice/legend row (never undefined → black). */
const colorAt = (index: number) => {
  const color = palette[((index % palette.length) + palette.length) % palette.length];
  return color && /^#[0-9a-f]{6}$/i.test(color) ? color : fallbackColor;
};
/** Stable, document-unique ids so the pie gradient can never fail to resolve (→ black). */
const gradientId = "manager-production-actual";
const pieGradientId = "manager-production-pie";
const colors = { Pie: palette[0], Bar: "#00bd91", Line: "#ef489c", Manpower: "#ff902d" };
const people = colors.Manpower;
const axis = {
  axisLine: false,
  tickLine: false,
  tick: { fill: "hsl(var(--muted-foreground))", fontSize: 11 },
};
type Row = { label: string; target: number; completed: number; manpower: number };

function aggregate(entries: EntryWithProduct[], daily: boolean) {
  const rows = new Map<string, Row>();
  for (const entry of entries) {
    const key = daily ? entry.entry_date : entry.product_id;
    const label = daily
      ? new Date(entry.entry_date + "T00:00:00").toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
        })
      : entry.product?.name || "Unnamed product";
    const row = rows.get(key) ?? { label, target: 0, completed: 0, manpower: 0 };
    row.target += Number(entry.target_qty) || 0;
    row.completed += Number(entry.completed_qty) || 0;
    row.manpower += Number(entry.manpower) || 0;
    rows.set(key, row);
  }
  return daily
    ? [...rows.keys()].sort().map((key) => rows.get(key)!)
    : [...rows.values()].sort((a, b) => b.completed - a.completed);
}

export function ManagerProductionChart({ entries }: { entries: EntryWithProduct[] }) {
  const [mode, setMode] = useState<(typeof modes)[number][0]>("Pie");
  const start = new Date();
  start.setDate(start.getDate() - 29);
  const since = localISO(start);
  const { days, products } = useMemo(() => {
    const recent = entries.filter((e) => e.entry_date >= since);
    return { days: aggregate(recent, true), products: aggregate(recent, false) };
  }, [entries, since]);
  const completed = days.reduce((s, r) => s + r.completed, 0);
  const target = days.reduce((s, r) => s + r.target, 0);
  const rate = target ? Math.round((completed / target) * 1000) / 10 : null;
  const staff = mode === "Manpower";
  const pie = mode === "Pie";
  const single = mode === "Bar" && days.length === 1;
  const slices = products.filter((p) => p.completed > 0);
  const actual = staff ? "#9366f5" : colors[mode];
  const plan = mode === "Line" ? "#0abbd7" : "#4188ff";
  const oneDayLine = mode === "Line" && days.length === 1;
  const plot = single
    ? products
    : oneDayLine
      ? [{ label: "Start (0)", target: 0, completed: 0, manpower: 0 }, ...days]
      : days;
  const noData =
    !days.length ||
    (pie
      ? !completed
      : staff
        ? !completed && !days.some((d) => d.manpower)
        : !completed && !target);
  return (
    <section
      className={cn(styles.card, "rounded-2xl border border-border/60 bg-card text-foreground")}
      aria-label="Production performance"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-semibold tracking-tight">Plan vs Actual</h3>
          <p className="mt-1 text-xs text-muted-foreground/80">Last 30 days</p>
        </div>
        <div role="group" aria-label="Chart type" className="flex max-w-full flex-wrap gap-1">
          {modes.map(([name, Icon]) => (
            <button
              key={name}
              type="button"
              aria-pressed={mode === name}
              onClick={() => setMode(name)}
              className={cn(
                "flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition-colors focus-visible:outline-foreground sm:px-3",
                mode === name
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground/75 hover:text-foreground hover:bg-secondary/50",
              )}
            >
              <Icon size={15} color={colors[name]} className={styles.icon} />
              {name}
            </button>
          ))}
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">
          <strong className="text-foreground">{fmtNum(completed)}</strong>{" "}
          {target ? (
            <>
              of {fmtNum(target)} completed ({rate}%)
            </>
          ) : (
            "completed without a target"
          )}
        </span>
        {!pie && (
          <div className="flex flex-wrap gap-4">
            {(staff
              ? [
                  [actual, "Completed · left"],
                  [
                    people,
                    days.length === 1
                      ? "Manpower · " + fmtNum(days[0].manpower)
                      : "Manpower · right",
                  ],
                ]
              : [
                  [actual, "Completed"],
                  [plan, "Target"],
                ]
            ).map(([color, name]) => (
              <span key={name} className="flex items-center gap-1.5">
                <span className={styles.swatch} style={{ background: color }} />
                {name}
              </span>
            ))}
          </div>
        )}
      </div>
      {noData ? (
        <div className="grid h-52 place-items-center rounded-xl border border-dashed text-sm text-muted-foreground">
          {pie ? "No completed production yet." : "No production data for this period."}
        </div>
      ) : pie ? (
        <div className={styles.pieLayout}>
          <svg
            width="216"
            height="216"
            viewBox="0 0 216 216"
            className={styles.pie}
            role="img"
            aria-label={"Completed by product, " + fmtNum(completed) + " total"}
          >
            {slices.length === 1 ? (
              <>
                <defs>
                  <linearGradient id={pieGradientId} x1="0" y1="0" x2="1" y2="1">
                    <stop stopColor="#2388fc" />
                    <stop offset="55%" stopColor="#7046ea" />
                    <stop offset="100%" stopColor="#c135bd" />
                  </linearGradient>
                </defs>
                <circle cx="108" cy="108" r="106" fill={"url(#" + pieGradientId + ")"} />
                <text
                  x="108"
                  y="106"
                  textAnchor="middle"
                  fontSize="32"
                  fontWeight="600"
                  fill="white"
                >
                  100%
                </text>
                <text x="108" y="132" textAnchor="middle" fontSize="17" fill="white">
                  of output
                </text>
              </>
            ) : (
              <ProductSlices rows={slices} total={completed} />
            )}
          </svg>
          <div className={cn(styles.legend, "divide-y divide-border/60")}>
            {slices.map((r, i) => (
              <div className={cn(styles.row, "text-xs tabular-nums")} key={i}>
                <span className={styles.swatch} style={{ background: colorAt(i) }} />
                <span className="mr-auto min-w-0 break-words">{r.label}</span>
                {slices.length > 1 && (
                  <>
                    <strong>{fmtNum(r.completed)}</strong>
                    <span className="text-right text-muted-foreground">
                      {((100 * r.completed) / completed).toFixed(1)}%
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="min-w-0">
          <ResponsiveContainer width="100%" height={200}>
            <ComposedChart
              data={plot}
              key={mode}
              barGap={8}
              margin={{ top: 22, right: 12, bottom: 0, left: 0 }}
              accessibilityLayer
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop stopColor={actual} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={actual} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="hsl(var(--muted-foreground) / 0.14)" />
              <XAxis
                {...axis}
                dataKey="label"
                tickMargin={10}
                minTickGap={18}
                tickFormatter={(label: string) =>
                  single && label.length > 26 ? label.slice(0, 24) + "…" : label
                }
                interval={single ? "preserveStart" : "preserveStartEnd"}
                padding={mode === "Line" ? { left: 18, right: 18 } : undefined}
              />
              <YAxis
                {...axis}
                width={40}
                allowDecimals={false}
                tickFormatter={(v) => Intl.NumberFormat("en", { notation: "compact" }).format(v)}
              />
              {staff && (
                <YAxis
                  {...axis}
                  width={32}
                  orientation="right"
                  yAxisId="staff"
                  domain={[0, "auto"]}
                  allowDecimals={false}
                />
              )}
              <Tooltip
                cursor={{ fill: "hsl(var(--muted-foreground) / 0.07)" }}
                content={({ active, payload }) => {
                  const r: Row | undefined = payload?.[0]?.payload;
                  return active && r ? (
                    <div className="space-y-1 rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-lg">
                      <strong>{r.label}</strong>
                      <p>Completed · {fmtNum(r.completed)}</p>
                      {staff ? (
                        <p>Manpower · {fmtNum(r.manpower)}</p>
                      ) : (
                        <>
                          <p>Target · {fmtNum(r.target)}</p>
                          <p className="border-t pt-1">
                            {r.target
                              ? r.completed === r.target
                                ? "Target met"
                                : fmtNum(Math.abs(r.completed - r.target)) +
                                  " " +
                                  (r.completed >= r.target ? "above" : "below") +
                                  " target"
                              : "No target set"}
                          </p>
                        </>
                      )}
                    </div>
                  ) : null;
                }}
              />
              {mode === "Bar" && (
                <Bar
                  dataKey="target"
                  fill={plan}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={days.length === 1 ? 68 : 26}
                  label={
                    plot.length <= 4
                      ? { position: "top", fill: "hsl(var(--foreground))", fontSize: 12 }
                      : false
                  }
                  isAnimationActive={false}
                />
              )}
              {mode === "Line" ? (
                <Area
                  type="monotone"
                  dataKey="completed"
                  stroke={actual}
                  strokeWidth={4}
                  fill={"url(#" + gradientId + ")"}
                  dot={
                    plot.length <= 12 ? { r: 5, fill: actual, stroke: "hsl(var(--card))" } : false
                  }
                  isAnimationActive={false}
                />
              ) : (
                <Bar
                  dataKey="completed"
                  fill={actual}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={days.length === 1 ? 68 : 26}
                  label={
                    plot.length <= 4
                      ? { position: "top", fill: "hsl(var(--foreground))", fontSize: 12 }
                      : false
                  }
                  isAnimationActive={false}
                />
              )}
              {mode === "Line" && (
                <Line
                  dataKey="target"
                  stroke={plan}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={plot.length <= 12 ? { r: 7, fill: "transparent", strokeWidth: 2 } : false}
                  isAnimationActive={false}
                />
              )}
              {staff && (
                <Line
                  type="monotone"
                  yAxisId="staff"
                  dataKey="manpower"
                  stroke={people}
                  strokeWidth={2.5}
                  dot={{ r: 5, fill: people, stroke: "hsl(var(--card))", strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

function ProductSlices({ rows, total }: { rows: Row[]; total: number }) {
  let offset = 0;
  return rows.map((row, index) => {
    const start = offset;
    offset += row.completed;
    const angle = (value: number) => (value / total) * 2 * Math.PI;
    const point = (value: number) =>
      [108 + 106 * Math.sin(angle(value)), 108 - 106 * Math.cos(angle(value))].join(" ");
    const sector = [
      "M108 108 L",
      point(start),
      "A106 106 0",
      row.completed > total / 2 ? 1 : 0,
      1,
      point(offset),
      "Z",
    ].join(" ");
    return (
      <path key={index} d={sector} fill={colorAt(index)} stroke="hsl(var(--card))" strokeWidth={2}>
        <title>{row.label + " " + fmtNum(row.completed)}</title>
      </path>
    );
  });
}
