import { useState, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useProducts } from "@/hooks/useProduction";
import { useBranch } from "@/hooks/useBranch";
import {
  Warehouse,
  Loader2,
  Calendar,
  Filter,
  Download,
  Printer,
  BarChart3,
  PieChart as PieChartIcon,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import * as XLSX from "xlsx";
import { toast } from "sonner";

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type SubProduct = { id: string; product_id: string; name: string };
type RawMaterial = { id: string; name: string; unit: string | null };
type ProductMaterial = {
  product_id: string;
  raw_material_id: string;
  quantity: number;
  raw_material?: RawMaterial | null;
};
type SubProductMaterial = {
  sub_product_id: string;
  raw_material_id: string;
  quantity: number;
  raw_material?: RawMaterial | null;
};
type ProductionEntry = {
  id: string;
  product_id: string;
  entry_date: string;
  target_qty: number;
  completed_qty: number;
  branch_id: string;
  products?: { name: string } | null;
};

export default function InventoryPage() {
  const { branchId, branches } = useBranch();
  const { data: products = [] } = useProducts();
  const printRef = useRef<HTMLDivElement>(null);

  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("id, product_id, name");
      if (error) throw error;
      return data as SubProduct[];
    },
  });
  const { data: productMaterials = [] } = useQuery({
    queryKey: ["product_materials", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("product_materials")
        .select("*, raw_material:raw_materials(id, name, unit)");
      if (error) throw error;
      return data as ProductMaterial[];
    },
  });
  const { data: subProductMaterials = [] } = useQuery({
    queryKey: ["sub_product_materials", branchId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_product_materials")
        .select("*, raw_material:raw_materials(id, name, unit)");
      if (error) throw error;
      return data as SubProductMaterial[];
    },
  });

  const [filterDate, setFilterDate] = useState(todayISO());
  const [filterProduct, setFilterProduct] = useState("all");
  const [filterSubProduct, setFilterSubProduct] = useState("all");

  const filteredSubProducts = useMemo(() => {
    if (filterProduct === "all") return [];
    return subProducts.filter((s) => s.product_id === filterProduct);
  }, [filterProduct, subProducts]);

  const { data: productionEntries = [], isLoading } = useQuery({
    queryKey: ["production_entries_inventory", branchId, filterDate, filterProduct, subProducts.map(s => s.id)],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("production_entries")
        .select("id, product_id, entry_date, target_qty, completed_qty, branch_id, products(name)")
        .eq("branch_id", branchId)
        .eq("entry_date", filterDate)
        .gt("completed_qty", 0)
        .order("entry_date", { ascending: false });

      if (filterProduct !== "all") {
        const ids = [filterProduct, ...subProducts.filter(sub => sub.product_id === filterProduct).map(sub => sub.id)];
        q = q.in("product_id", ids);
      }

      const { data, error } = await q;
      if (error) throw error;
      return data as ProductionEntry[];
    },
  });

  const { data: issues = [] } = useQuery({
    queryKey: ["material_consumption", "inventory", branchId, filterDate],
    enabled: !!branchId && !!filterDate,
    queryFn: async () => {
      const start = new Date(filterDate + "T00:00:00");
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      const { data, error } = await (supabase as any).from("material_consumption")
        .select("production_order_id,product_id,sub_product_id,quantity,unit,raw_material:raw_materials(name),production_order:production_orders(quantity,actual_qty)")
        .eq("branch_id", branchId).is("cancelled_at", null)
        .gte("consumed_at", start.toISOString()).lt("consumed_at", end.toISOString());
      if (error) throw error;
      return data as {
        production_order_id: string;
        product_id: string;
        sub_product_id: string | null;
        quantity: number;
        unit: string;
        raw_material: { name: string } | null;
        production_order: { quantity: number; actual_qty: number | null } | null;
      }[];
    },
  });

  const inventoryData = useMemo(() => {
    let entries = productionEntries;
    if (filterSubProduct !== "all") {
      entries = entries.filter((e) => e.product_id === filterSubProduct);
    }

    const rows = entries.map((entry) => {
      const product = products.find((p) => p.id === entry.product_id);
      const sub = subProducts.find((s) => s.id === entry.product_id);
      const productName = sub
        ? `${product?.name ?? ""} — ${sub.name}`
        : (product?.name ?? entry.product_id);

      const materials: { name: string; unit: string; qtyPerUnit: number; totalConsumed: number }[] =
        [];

      const prodMats = productMaterials.filter((pm) => pm.product_id === entry.product_id);
      const subMats = subProductMaterials.filter((spm) => spm.sub_product_id === entry.product_id);
      const mats = [...prodMats, ...subMats];

      for (const m of mats) {
        const rm = m.raw_material;
        materials.push({
          name: rm?.name ?? "Unknown",
          unit: rm?.unit ?? "pcs",
          qtyPerUnit: m.quantity,
          totalConsumed: m.quantity * entry.completed_qty,
        });
      }

      return {
        id: entry.id,
        date: entry.entry_date,
        productName,
        target: entry.target_qty,
        completed: entry.completed_qty,
        materials,
      };
    });
    const byOrder = new Map<string, (typeof rows)[number]>();
    for (const issue of issues) {
      if (!issue.production_order || (filterProduct !== "all" && issue.product_id !== filterProduct) ||
        (filterSubProduct !== "all" && issue.sub_product_id !== filterSubProduct)) continue;
      const id = issue.production_order_id;
      if (!byOrder.has(id)) {
        const name = products.find(p => p.id === issue.product_id)?.name ?? issue.product_id;
        const variant = subProducts.find(s => s.id === issue.sub_product_id);
        byOrder.set(id, { id, date: filterDate, productName: variant ? name + " — " + variant.name : name,
          target: issue.production_order.quantity, completed: issue.production_order.actual_qty ?? 0, materials: [] });
      }
      byOrder.get(id)!.materials.push({
        name: issue.raw_material?.name ?? "Unknown", unit: issue.unit, qtyPerUnit: Number(issue.quantity) / issue.production_order.quantity,
        totalConsumed: Number(issue.quantity),
      });
    }
    return [...rows, ...byOrder.values()];
  }, [
    issues, filterDate, filterProduct,
    productionEntries,
    products,
    subProducts,
    productMaterials,
    subProductMaterials,
    filterSubProduct,
  ]);

  const summary = useMemo(() => {
    const materialTotals: Record<string, { name: string; unit: string; total: number }> = {};
    for (const entry of inventoryData) {
      for (const m of entry.materials) {
        if (!materialTotals[m.name]) {
          materialTotals[m.name] = { name: m.name, unit: m.unit, total: 0 };
        }
        materialTotals[m.name].total += m.totalConsumed;
      }
    }
    return {
      totalProduced: inventoryData.reduce((s, e) => s + e.completed, 0),
      materialTotals: Object.values(materialTotals),
    };
  }, [inventoryData]);

  const branchName = branches.find((b) => b.id === branchId)?.name ?? "Current Branch";

  // Export to CSV/Excel
  const exportToExcel = () => {
    const rows: any[] = [];
    for (const entry of inventoryData) {
      if (entry.materials.length === 0) {
        rows.push({
          Date: entry.date,
          Product: entry.productName,
          Target: entry.target,
          Produced: entry.completed,
          Material: "—",
          "Per Unit": "—",
          "Total Consumed": "—",
          Unit: "—",
        });
      } else {
        entry.materials.forEach((m, i) => {
          rows.push({
            Date: entry.date,
            Product: i === 0 ? entry.productName : "",
            Target: i === 0 ? entry.target : "",
            Produced: i === 0 ? entry.completed : "",
            Material: m.name,
            "Per Unit": m.qtyPerUnit,
            "Total Consumed": m.totalConsumed,
            Unit: m.unit,
          });
        });
      }
    }

    // Add summary
    rows.push({});
    rows.push({
      Date: "SUMMARY",
      Product: "",
      Target: "",
      Produced: summary.totalProduced,
      Material: "",
      "Per Unit": "",
      "Total Consumed": "",
      Unit: "",
    });
    for (const m of summary.materialTotals) {
      rows.push({
        Date: "",
        Product: "",
        Target: "",
        Produced: "",
        Material: m.name,
        "Per Unit": "",
        "Total Consumed": m.total,
        Unit: m.unit,
      });
    }

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Inventory");
    XLSX.writeFile(wb, `inventory-${filterDate}.xlsx`);
    toast.success("Exported to Excel");
  };

  // Print
  const handlePrint = () => {
    const content = printRef.current;
    if (!content) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    printWindow.document.write(`
      <html>
        <head>
          <title>Inventory Report - ${filterDate}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 20px; }
            h1 { font-size: 20px; margin-bottom: 5px; }
            h2 { font-size: 14px; color: #666; margin-bottom: 20px; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
            th, td { border: 1px solid #ddd; padding: 8px; text-align: left; font-size: 12px; }
            th { background: #f5f5f5; font-weight: bold; }
            .summary { margin-top: 20px; }
            .summary h3 { font-size: 14px; margin-bottom: 10px; }
            @media print { body { padding: 0; } }
          </style>
        </head>
        <body>
          <h1>Inventory Report</h1>
          <h2>Date: ${filterDate} | Branch: ${branchName} | Total Produced: ${summary.totalProduced}</h2>
          <table>
            <thead>
              <tr><th>Product</th><th>Target</th><th>Produced</th><th>Material</th><th>Per Unit</th><th>Total Consumed</th><th>Unit</th></tr>
            </thead>
            <tbody>
              ${inventoryData
                .map((e) =>
                  e.materials.length > 0
                    ? e.materials
                        .map(
                          (m, i) => `<tr>
                      ${i === 0 ? `<td rowspan="${e.materials.length}">${e.productName}</td><td rowspan="${e.materials.length}">${e.target}</td><td rowspan="${e.materials.length}">${e.completed}</td>` : ""}
                      <td>${m.name}</td><td>${m.qtyPerUnit}</td><td>${m.totalConsumed}</td><td>${m.unit}</td>
                    </tr>`,
                        )
                        .join("")
                    : `<tr><td>${e.productName}</td><td>${e.target}</td><td>${e.completed}</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`,
                )
                .join("")}
            </tbody>
          </table>
          <div class="summary">
            <h3>Materials Summary</h3>
            <table>
              <thead><tr><th>Material</th><th>Total Consumed</th><th>Unit</th></tr></thead>
              <tbody>
                ${summary.materialTotals.map((m) => `<tr><td>${m.name}</td><td>${m.total}</td><td>${m.unit}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </body>
      </html>
    `);
    printWindow.document.close();
    printWindow.print();
  };

  return (
    <AppShell>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
            <Warehouse className="h-5 w-5" />
          </div>
          <div>
            <PageTitle>
              Inventory <span className="text-gradient">Records</span>
            </PageTitle>
            <p className="text-sm text-muted-foreground">
              Production records with raw material consumption — {branchName}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={exportToExcel} className="gap-1">
            <Download className="h-4 w-4" /> Export
          </Button>
          <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1">
            <Printer className="h-4 w-4" /> Print
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card className="p-4 mb-6">
        <div className="flex items-center gap-2 mb-3">
          <Filter className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-medium">Filters</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <Label className="text-xs">Date</Label>
            <Input type="date" value={filterDate} onChange={(e) => setFilterDate(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">Product</Label>
            <Select
              value={filterProduct}
              onValueChange={(v) => {
                setFilterProduct(v);
                setFilterSubProduct("all");
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="All products" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All products</SelectItem>
                {products.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Sub Product</Label>
            <Select
              value={filterSubProduct}
              onValueChange={setFilterSubProduct}
              disabled={filterProduct === "all" || filteredSubProducts.length === 0}
            >
              <SelectTrigger>
                <SelectValue
                  placeholder={
                    filterProduct === "all" ? "Select product first" : "All sub products"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sub products</SelectItem>
                {filteredSubProducts.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </Card>

      <div ref={printRef}>
        {/* Summary Card */}
        {summary.materialTotals.length > 0 && (
          <Card className="p-4 mb-6">
            <h3 className="text-sm font-semibold mb-3">Total Materials Consumed</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {summary.materialTotals.map((m, i) => (
                <div key={i} className="p-2 rounded-lg bg-secondary/30">
                  <p className="text-xs text-muted-foreground">{m.name}</p>
                  <p className="text-lg font-bold tabular-nums">{m.total}</p>
                  <p className="text-[10px] text-muted-foreground">{m.unit}</p>
                </div>
              ))}
            </div>
          </Card>
        )}

        {/* Daily Consumption Chart */}
        {summary.materialTotals.length > 0 &&
          (() => {
            const COLORS = [
              "#10b981",
              "#3b82f6",
              "#8b5cf6",
              "#f59e0b",
              "#ef4444",
              "#06b6d4",
              "#f97316",
              "#84cc16",
              "#ec4899",
              "#6366f1",
            ];
            const sorted = [...summary.materialTotals].sort((a, b) => b.total - a.total);
            const totalAll = sorted.reduce((s, m) => s + m.total, 0);
            const MAX_BARS = 12;
            const barItems = sorted.slice(0, MAX_BARS);
            const othersTotal = sorted.slice(MAX_BARS).reduce((s, m) => s + m.total, 0);
            const barData =
              othersTotal > 0
                ? [...barItems, { name: "Others", unit: "", total: othersTotal }]
                : barItems;

            const MAX_PIE = 8;
            const pieItems = sorted.slice(0, MAX_PIE);
            const pieOthersTotal = sorted.slice(MAX_PIE).reduce((s, m) => s + m.total, 0);
            const pieData =
              pieOthersTotal > 0
                ? [
                    ...pieItems.map((m) => ({ name: m.name, value: m.total, unit: m.unit })),
                    { name: "Others", value: pieOthersTotal, unit: "" },
                  ]
                : pieItems.map((m) => ({ name: m.name, value: m.total, unit: m.unit }));

            return (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
                {/* Horizontal Bar Chart */}
                <Card className="p-4 lg:col-span-2">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <BarChart3 className="h-4 w-4 text-muted-foreground" />
                      <h3 className="text-sm font-semibold">Material Consumption</h3>
                    </div>
                    {sorted.length > MAX_BARS && (
                      <span className="text-[10px] text-muted-foreground bg-muted/50 px-2 py-0.5 rounded-full">
                        Top {MAX_BARS} + {sorted.length - MAX_BARS} more
                      </span>
                    )}
                  </div>
                  <ResponsiveContainer
                    width="100%"
                    height={Math.min(380, Math.max(180, barData.length * 36))}
                  >
                    <BarChart
                      data={barData}
                      layout="vertical"
                      margin={{ left: 10, right: 20, top: 0, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="hsl(var(--border))"
                        horizontal={false}
                      />
                      <XAxis
                        type="number"
                        tick={{ fontSize: 11 }}
                        stroke="hsl(var(--muted-foreground))"
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        tick={{ fontSize: 11 }}
                        stroke="hsl(var(--muted-foreground))"
                        width={100}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null;
                          const d = payload[0].payload;
                          return (
                            <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-lg text-xs max-w-[220px]">
                              <p className="font-semibold mb-1">{d.name}</p>
                              <p className="tabular-nums">
                                Consumed:{" "}
                                <span className="font-bold">{d.total.toLocaleString()}</span>{" "}
                                {d.unit}
                              </p>
                              <p className="text-muted-foreground">
                                {totalAll > 0 ? ((d.total / totalAll) * 100).toFixed(1) : 0}% of
                                total
                              </p>
                            </div>
                          );
                        }}
                      />
                      <Bar dataKey="total" name="Consumed" radius={[0, 6, 6, 0]} barSize={20}>
                        {barData.map((_, i) => (
                          <Cell
                            key={i}
                            fill={i < barItems.length ? COLORS[i % COLORS.length] : "#94a3b8"}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </Card>

                {/* Donut Chart + Legend */}
                <Card className="p-4 flex flex-col">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <PieChartIcon className="h-4 w-4 text-muted-foreground" />
                      <h3 className="text-sm font-semibold">Proportion</h3>
                    </div>
                    {sorted.length > MAX_PIE && (
                      <span className="text-[10px] text-muted-foreground bg-muted/50 px-2 py-0.5 rounded-full">
                        Top {MAX_PIE}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-center">
                    <ResponsiveContainer width="100%" height={200}>
                      <PieChart>
                        <Pie
                          data={pieData}
                          cx="50%"
                          cy="50%"
                          innerRadius={50}
                          outerRadius={80}
                          paddingAngle={3}
                          dataKey="value"
                          stroke="hsl(var(--background))"
                          strokeWidth={2}
                        >
                          {pieData.map((_, i) => (
                            <Cell
                              key={i}
                              fill={i < pieItems.length ? COLORS[i % COLORS.length] : "#94a3b8"}
                            />
                          ))}
                        </Pie>
                        <Tooltip
                          content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload;
                            return (
                              <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-lg text-xs">
                                <p className="font-semibold mb-1">{d.name}</p>
                                <p className="tabular-nums">
                                  {d.value.toLocaleString()} {d.unit}
                                </p>
                                <p className="text-muted-foreground">
                                  {totalAll > 0 ? ((d.value / totalAll) * 100).toFixed(1) : 0}%
                                </p>
                              </div>
                            );
                          }}
                        />
                        <text
                          x="50%"
                          y="47%"
                          textAnchor="middle"
                          dominantBaseline="middle"
                          className="fill-muted-foreground text-[10px]"
                        >
                          Total
                        </text>
                        <text
                          x="50%"
                          y="58%"
                          textAnchor="middle"
                          dominantBaseline="middle"
                          className="fill-foreground text-[14px] font-bold tabular-nums"
                        >
                          {totalAll.toLocaleString()}
                        </text>
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  {/* Scrollable Legend */}
                  <div className="mt-2 max-h-[180px] overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                    {sorted.map((m, i) => (
                      <div key={m.name} className="flex items-center gap-2 text-xs">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{
                            backgroundColor: i < MAX_PIE ? COLORS[i % COLORS.length] : "#94a3b8",
                          }}
                        />
                        <span className="truncate flex-1 text-muted-foreground" title={m.name}>
                          {m.name}
                        </span>
                        <span className="tabular-nums font-medium">{m.total.toLocaleString()}</span>
                        <span className="text-muted-foreground text-[10px]">{m.unit}</span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            );
          })()}

        {/* Production Records */}
        <Card className="p-5">
          <h3 className="text-sm font-semibold mb-3">
            Production Records — {filterDate} ({inventoryData.length})
          </h3>
          {isLoading ? (
            <div className="text-center py-8 flex items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" /> Loading...
            </div>
          ) : inventoryData.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              No production records for this date.
            </div>
          ) : (
            <div className="space-y-4">
              {inventoryData.map((entry) => (
                <div key={entry.id} className="border rounded-lg p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <span className="font-medium">{entry.productName}</span>
                      <span className="text-xs text-muted-foreground ml-2">
                        <Calendar className="h-3 w-3 inline mr-1" />
                        {entry.date}
                      </span>
                    </div>
                    <div className="flex gap-3 text-sm">
                      <span>
                        Target: <strong>{entry.target}</strong>
                      </span>
                      <span className="text-primary">
                        Produced: <strong>{entry.completed}</strong>
                      </span>
                    </div>
                  </div>
                  {entry.materials.length > 0 ? (
                    <table className="w-full text-xs mt-2">
                      <thead>
                        <tr className="border-b text-muted-foreground">
                          <th className="text-left py-1">Material</th>
                          <th className="text-right py-1">Per Unit</th>
                          <th className="text-right py-1">Total Consumed</th>
                          <th className="text-left py-1">Unit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entry.materials.map((m, i) => (
                          <tr key={i} className="border-b last:border-0">
                            <td className="py-1">{m.name}</td>
                            <td className="py-1 text-right tabular-nums">{m.qtyPerUnit}</td>
                            <td className="py-1 text-right tabular-nums font-semibold text-primary">
                              {m.totalConsumed}
                            </td>
                            <td className="py-1 text-muted-foreground">{m.unit}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No materials assigned to this product
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
