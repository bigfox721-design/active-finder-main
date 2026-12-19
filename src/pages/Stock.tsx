import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useAccessories, useAccessoryInventory } from "@/hooks/useInventory";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { todayISO } from "@/lib/format";
import {
  Package,
  Warehouse,
  Layers,
  Plus,
  Loader2,
  ArrowDownCircle,
  ArrowUpCircle,
  History,
  Calendar,
  Filter,
  Search,
  Download,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";

type ApprovedProductStock = {
  product_id: string;
  quantity: number;
  product?: { name: string } | null;
};
type RawMaterial = { id: string; name: string; unit: string | null };
type RawMaterialStock = {
  id: string;
  raw_material_id: string;
  quantity: number;
  branch_id: string;
  updated_at: string;
  raw_material?: RawMaterial | null;
};

const HIDDEN_STOCK_HISTORY_LOG_IDS = new Set([
  "c68d2a2f-7b8a-49b9-a5f1-ee8ab24d03b1",
  "4c647ef7-27cf-4604-a01a-cb65bbb74352",
]);

export default function StockPage() {
  const { branchId, branches } = useBranch();
  const { role } = useRole();
  const { data: accessories = [] } = useAccessories();
  const { data: accessoryInv = [] } = useAccessoryInventory();
  const qc = useQueryClient();

  const [showAddStock, setShowAddStock] = useState(false);
  const [addMaterialId, setAddMaterialId] = useState("");
  const [addQuantity, setAddQuantity] = useState("");
  const [addType, setAddType] = useState<"add" | "deduct">("add");

  // Product stock is sourced from QA-approved batches, not from the inventory
  // row that is written when production is completed and still awaiting QC.
  const { data: approvedProductStock = [] } = useQuery({
    queryKey: ["approved_stock_summary", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      // approved_stock is a migration-backed table missing from generated client types.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any)
        .from("approved_stock")
        .select("product_id, quantity, product:products!inner(name)")
        .eq("branch_id", branchId!)
        .gt("quantity", 0);
      if (error) throw error;
      return (data ?? []) as ApprovedProductStock[];
    },
  });

  const { data: rawMaterials = [] } = useQuery({
    queryKey: ["raw_materials", "stock"],
    queryFn: async () => {
      const { data, error } = await supabase.from("raw_materials").select("id, name, unit");
      if (error) throw error;
      return data as RawMaterial[];
    },
  });

  const { data: rawMaterialStock = [] } = useQuery({
    queryKey: ["raw_material_stock", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("raw_material_stock")
        .select("*, raw_material:raw_materials(id, name, unit)")
        .eq("branch_id", branchId);
      if (error) throw error;
      return data as RawMaterialStock[];
    },
  });

  const addStockMutation = useMutation({
    mutationFn: async () => {
      if (!addMaterialId) throw new Error("Select a raw material");
      const qty = Number(addQuantity);
      if (!qty || qty <= 0) throw new Error("Enter a valid quantity");

      if (addType === "add") {
        const { error } = await (supabase as any).rpc("add_raw_material_stock", {
          p_raw_material_id: addMaterialId,
          p_branch_id: branchId,
          p_quantity: qty,
        });
        if (error) throw error;
      } else {
        const { error } = await (supabase as any).rpc("deduct_raw_material_stock", {
          p_raw_material_id: addMaterialId,
          p_branch_id: branchId,
          p_quantity: qty,
        });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(addType === "add" ? "Stock added" : "Stock deducted");
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      setShowAddStock(false);
      setAddMaterialId("");
      setAddQuantity("");
    },
    onError: (e: any) => {
      toast.error(e?.message ?? "Failed");
    },
  });

  const [tab, setTab] = useState<"products" | "raw_materials" | "history" | "rejected">("products");
  const [historyDate, setHistoryDate] = useState(todayISO());
  const [rawMaterialSearch, setRawMaterialSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const LOW_STOCK_THRESHOLD = 10;
  const branchName = branches.find((b) => b.id === branchId)?.name ?? "Current Branch";

  const { data: stockHistory = [] } = useQuery({
    queryKey: ["stock_history", branchId, historyDate],
    enabled: !!branchId && tab === "history",
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("inventory_logs")
        .select("*, raw_material:raw_materials(name, unit)")
        .eq("branch_id", branchId)
        .not("raw_material_id", "is", null)
        .gte("created_at", historyDate + "T00:00:00")
        .lte("created_at", historyDate + "T23:59:59")
        .order("created_at", { ascending: false });
      if (error) throw error;
      // UI-only hide list for specific stock history log IDs (display-only;
      // no database records are modified).
      return (data ?? []).filter((l: any) => !HIDDEN_STOCK_HISTORY_LOG_IDS.has(l.id));
    },
  });

  // Rejected stock from batch-based QA system
  const { data: rejectedStock = [] } = useQuery({
    queryKey: ["rejected_stock_stock", branchId],
    enabled: !!branchId && tab === "rejected",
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

  const groupedHistory = useMemo(() => {
    const groups: Record<string, { time: string; date: string; type: string; items: any[] }> = {};
    const visibleLogs = stockHistory.filter(
      (log: any) => !HIDDEN_STOCK_HISTORY_LOG_IDS.has(log.id),
    );
    visibleLogs.forEach((log: any) => {
      const d = new Date(log.created_at);
      const dateStr = d.toLocaleDateString();
      const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const secStr = d.getSeconds().toString().padStart(2, "0");
      const key = `${dateStr}_${timeStr}_${secStr}`;
      if (!groups[key]) {
        let typeLabel = log.change_type;
        if (log.change_type === "production" || log.change_type === "PRODUCTION_CONSUMPTION") {
          typeLabel = "Production Consumption";
        } else if (log.change_type === "PURCHASE_RECEIPT") {
          typeLabel = "Purchase Receipt";
        } else if (log.change_type === "MATERIAL_ISSUE_REVERSAL") {
          typeLabel = "Material Issue Reversal";
        } else if (log.change_type === "manual") {
          typeLabel = "Manual Adjustment";
        } else if (log.change_type === "sale") {
          typeLabel = "Sale";
        } else if (log.change_type === "transfer") {
          typeLabel = "Transfer";
        }
        groups[key] = {
          date: dateStr,
          time: timeStr,
          type: typeLabel,
          items: [],
        };
      }
      groups[key].items.push(log);
    });
    return Object.values(groups);
  }, [stockHistory]);

  const productRows = useMemo(() => {
    const grouped = new Map<string, { name: string; stock: number }>();
    approvedProductStock.forEach((row) => {
      const existing = grouped.get(row.product_id);
      if (existing) {
        existing.stock += row.quantity;
      } else {
        grouped.set(row.product_id, {
          name: row.product?.name ?? row.product_id,
          stock: row.quantity,
        });
      }
    });

    return Array.from(grouped.entries())
      .map(([product_id, stock]) => ({ product_id, ...stock }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [approvedProductStock]);

  const rawMaterialRows = useMemo(() => {
    return rawMaterialStock.map((r) => ({
      id: r.raw_material_id,
      name: r.raw_material?.name ?? "—",
      unit: r.raw_material?.unit ?? "pcs",
      stock: r.quantity,
    }));
  }, [rawMaterialStock]);

  const filteredRawMaterials = useMemo(() => {
    if (!rawMaterialSearch) return rawMaterialRows;
    const q = rawMaterialSearch.toLowerCase();
    return rawMaterialRows.filter((r) => r.name.toLowerCase().includes(q));
  }, [rawMaterialRows, rawMaterialSearch]);

  const filteredProducts = useMemo(() => {
    if (!productSearch) return productRows;
    const q = productSearch.toLowerCase();
    return productRows.filter((r) => r.name.toLowerCase().includes(q));
  }, [productRows, productSearch]);

  const rawMaterialMaxStock = useMemo(() => {
    return Math.max(...rawMaterialRows.map((r) => r.stock), 1);
  }, [rawMaterialRows]);

  const lowStockCount = useMemo(() => {
    return rawMaterialRows.filter((r) => r.stock < LOW_STOCK_THRESHOLD).length;
  }, [rawMaterialRows]);

  const outOfStockCount = useMemo(() => {
    return rawMaterialRows.filter((r) => r.stock === 0).length;
  }, [rawMaterialRows]);

  const exportStock = () => {
    const rows: any[] = [];
    rawMaterialRows.forEach((r) => {
      rows.push({
        Type: "Raw Material",
        Name: r.name,
        "In Stock": r.stock,
        Unit: r.unit,
        Status: r.stock === 0 ? "Out of Stock" : r.stock < LOW_STOCK_THRESHOLD ? "Low Stock" : "OK",
      });
    });
    productRows.forEach((r) => {
      rows.push({ Type: "Product", Name: r.name, "In Stock": r.stock, Unit: "pcs", Status: "OK" });
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Stock");
    XLSX.writeFile(wb, `stock-${todayISO()}.xlsx`);
    toast.success("Stock exported to Excel");
  };

  const isManager = role?.role === "manager";

  return (
    <AppShell>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
            <Warehouse className="h-5 w-5" />
          </div>
          <div>
            <PageTitle>
              Stock <span className="text-gradient">Details</span>
            </PageTitle>
            <p className="text-sm text-muted-foreground">Current stock levels for {branchName}</p>
          </div>
        </div>
        {isManager && (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="gap-2" onClick={exportStock}>
              <Download className="h-4 w-4" />
              Export
            </Button>
            <Dialog open={showAddStock} onOpenChange={setShowAddStock}>
              <DialogTrigger asChild>
                <Button className="gap-2">
                  <Plus className="h-4 w-4" />
                  Add / Deduct Stock
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Update Raw Material Stock</DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                  <div>
                    <Label>Raw Material</Label>
                    <Select value={addMaterialId} onValueChange={setAddMaterialId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select material" />
                      </SelectTrigger>
                      <SelectContent>
                        {rawMaterials.map((m) => (
                          <SelectItem key={m.id} value={m.id}>
                            {m.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Action</Label>
                    <div className="flex gap-2 mt-1.5">
                      <Button
                        type="button"
                        variant={addType === "add" ? "default" : "outline"}
                        onClick={() => setAddType("add")}
                        className="flex-1 gap-2"
                      >
                        <ArrowDownCircle className="h-4 w-4" /> Add Stock
                      </Button>
                      <Button
                        type="button"
                        variant={addType === "deduct" ? "default" : "outline"}
                        onClick={() => setAddType("deduct")}
                        className="flex-1 gap-2"
                      >
                        <ArrowUpCircle className="h-4 w-4" /> Deduct Stock
                      </Button>
                    </div>
                  </div>
                  <div>
                    <Label>Quantity</Label>
                    <Input
                      type="number"
                      min={1}
                      value={addQuantity}
                      onChange={(e) => setAddQuantity(e.target.value)}
                      placeholder="0"
                    />
                  </div>
                  <Button
                    onClick={() => addStockMutation.mutate()}
                    disabled={addStockMutation.isPending}
                    className="w-full"
                  >
                    {addStockMutation.isPending && (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    )}
                    {addType === "add" ? "Add Stock" : "Deduct Stock"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      {/* Tab Switch */}
      <div className="flex gap-2 mb-6">
        <button
          onClick={() => setTab("products")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            tab === "products"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <Package className="h-4 w-4" />
          Products
        </button>
        <button
          onClick={() => setTab("raw_materials")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            tab === "raw_materials"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <Layers className="h-4 w-4" />
          Raw Materials
        </button>
        <button
          onClick={() => setTab("history")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            tab === "history"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <History className="h-4 w-4" />
          Stock History
        </button>
        <button
          onClick={() => setTab("rejected")}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
            tab === "rejected"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary/60 text-muted-foreground hover:text-foreground"
          }`}
        >
          <AlertTriangle className="h-4 w-4" />
          Rejected Stock
          {rejectedStock.filter((r: any) => r.status === "pending").length > 0 && (
            <span className="text-xs bg-red-500/10 text-red-600 px-1.5 py-0.5 rounded-full ml-1">
              {rejectedStock.filter((r: any) => r.status === "pending").length}
            </span>
          )}
        </button>
      </div>

      {/* Low Stock Warning Banner */}
      {tab === "raw_materials" && lowStockCount > 0 && (
        <div
          className={`flex items-center gap-3 px-4 py-3 rounded-lg mb-4 text-sm ${outOfStockCount > 0 ? "bg-red-500/10 border border-red-500/20" : "bg-amber-500/10 border border-amber-500/20"}`}
        >
          <AlertTriangle
            className={`h-4 w-4 shrink-0 ${outOfStockCount > 0 ? "text-red-600" : "text-amber-600"}`}
          />
          <span className={outOfStockCount > 0 ? "text-red-700" : "text-amber-700"}>
            {outOfStockCount > 0 && (
              <>
                <strong>{outOfStockCount}</strong> out of stock
                {lowStockCount > outOfStockCount ? ", " : ""}
              </>
            )}
            {lowStockCount > outOfStockCount && (
              <>
                <strong>{lowStockCount - outOfStockCount}</strong> low on stock
              </>
            )}
            {" — threshold: {LOW_STOCK_THRESHOLD} units"}
          </span>
        </div>
      )}

      {/* Products Tab */}
      {tab === "products" && (
        <Card className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold">Product Stock</h2>
              <p className="text-xs text-muted-foreground">
                QA-approved finished goods available in stock
              </p>
            </div>
            <div className="relative w-[220px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search products..."
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className="pl-9 h-9"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            {filteredProducts.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">
                {productSearch
                  ? "No products match your search"
                  : "No QA-approved product stock available"}
              </p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr className="border-b text-sm font-medium text-muted-foreground">
                    <th className="text-left py-3 px-2">Product</th>
                    <th className="text-right py-3 px-2">In Stock</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProducts.map((r) => (
                    <tr key={r.product_id} className="border-b last:border-0">
                      <td className="py-3 px-2 font-medium">{r.name}</td>
                      <td className="py-3 px-2 text-right tabular-nums font-semibold text-primary">
                        {r.stock}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      )}

      {/* Raw Materials Tab */}
      {tab === "raw_materials" && (
        <Card className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold">Raw Material Stock</h2>
              <p className="text-xs text-muted-foreground">Current raw material inventory</p>
            </div>
            <div className="relative w-[220px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search materials..."
                value={rawMaterialSearch}
                onChange={(e) => setRawMaterialSearch(e.target.value)}
                className="pl-9 h-9"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            {filteredRawMaterials.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">
                {rawMaterialSearch
                  ? "No materials match your search"
                  : 'No raw material stock. Click "Add / Deduct Stock" to add materials.'}
              </p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr className="border-b text-sm font-medium text-muted-foreground">
                    <th className="text-left py-3 px-2">Raw Material</th>
                    <th className="text-right py-3 px-2">In Stock</th>
                    <th className="text-left py-3 px-2 w-[140px]">Level</th>
                    <th className="text-left py-3 px-2">Unit</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRawMaterials.map((r, i) => {
                    const pct = Math.min((r.stock / rawMaterialMaxStock) * 100, 100);
                    const isOut = r.stock === 0;
                    const isLow = r.stock > 0 && r.stock < LOW_STOCK_THRESHOLD;
                    return (
                      <tr
                        key={i}
                        className={`border-b last:border-0 transition-colors ${
                          isOut
                            ? "bg-red-500/5 hover:bg-red-500/10"
                            : isLow
                              ? "bg-amber-500/5 hover:bg-amber-500/10"
                              : "hover:bg-secondary/20"
                        }`}
                      >
                        <td className="py-3 px-2 font-medium">
                          <div className="flex items-center gap-2">
                            {(isOut || isLow) && (
                              <span
                                className={`h-2 w-2 rounded-full shrink-0 ${isOut ? "bg-red-500" : "bg-amber-500"}`}
                              />
                            )}
                            {r.name}
                          </div>
                        </td>
                        <td
                          className={`py-3 px-2 text-right tabular-nums font-semibold ${isOut ? "text-red-600" : isLow ? "text-amber-600" : "text-primary"}`}
                        >
                          {r.stock}
                        </td>
                        <td className="py-3 px-2">
                          <div className="w-full h-2 rounded-full bg-secondary/50 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${isOut ? "bg-red-500" : isLow ? "bg-amber-500" : "bg-emerald-500"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-3 px-2 text-muted-foreground">{r.unit}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      )}

      {/* Stock History Tab */}
      {tab === "history" && (
        <Card className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold">Stock Change History</h2>
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground" />
              <Input
                type="date"
                value={historyDate}
                onChange={(e) => setHistoryDate(e.target.value)}
                className="w-[160px]"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            {groupedHistory.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">
                No stock changes recorded yet
              </p>
            ) : (
              <div className="space-y-4">
                {groupedHistory.map((group, gi) => (
                  <div key={gi} className="rounded-lg border border-border/50 overflow-hidden">
                    <div className="flex items-center justify-between px-4 py-2.5 bg-secondary/40">
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-semibold">{group.date}</span>
                        <span className="text-xs text-muted-foreground">{group.time}</span>
                      </div>
                      <span
                        className={`text-xs px-2 py-1 rounded-full ${
                          group.type === "Production Consumption"
                            ? "bg-red-500/10 text-red-600"
                            : group.type === "Material Issue Reversal"
                              ? "bg-amber-500/10 text-amber-600"
                              : group.type === "Purchase Receipt"
                                ? "bg-green-500/10 text-green-600"
                                : group.type === "Manual Adjustment"
                                  ? "bg-blue-500/10 text-blue-600"
                                  : "bg-gray-500/10 text-gray-600"
                        }`}
                      >
                        {group.type}
                      </span>
                    </div>
                    <table className="w-full">
                      <thead>
                        <tr className="border-b text-xs font-medium text-muted-foreground">
                          <th className="text-left py-2 px-4">Material</th>
                          <th className="text-right py-2 px-4">Before</th>
                          <th className="text-right py-2 px-4">Change</th>
                          <th className="text-right py-2 px-4">After</th>
                          <th className="text-left py-2 px-4">Unit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((log: any) => {
                          const isDeduct = log.quantity_change < 0;
                          return (
                            <tr key={log.id} className="border-b last:border-0">
                              <td className="py-2 px-4 font-medium text-sm">
                                {log.raw_material?.name ?? "—"}
                              </td>
                              <td className="py-2 px-4 text-right tabular-nums text-sm">
                                {log.previous_stock ?? "—"}
                              </td>
                              <td
                                className={`py-2 px-4 text-right tabular-nums font-semibold text-sm ${isDeduct ? "text-red-600" : "text-green-600"}`}
                              >
                                {isDeduct ? "" : "+"}
                                {log.quantity_change}
                              </td>
                              <td className="py-2 px-4 text-right tabular-nums font-semibold text-primary text-sm">
                                {log.new_stock ?? "—"}
                              </td>
                              <td className="py-2 px-4 text-muted-foreground text-sm">
                                {log.raw_material?.unit ?? "pcs"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      {/* Rejected Stock Tab */}
      {tab === "rejected" && (
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="h-4.5 w-4.5 text-red-500" />
            <h3 className="text-sm font-semibold">Rejected Stock — Batch QA</h3>
            <span className="text-xs text-muted-foreground">
              ({rejectedStock.filter((r: any) => r.status === "pending").length} pending review)
            </span>
          </div>
          {rejectedStock.length === 0 ? (
            <p className="text-center text-muted-foreground py-8 text-sm">
              No rejected stock from batch QA
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="text-left py-2 px-3">Batch</th>
                    <th className="text-left py-2 px-3">Product</th>
                    <th className="text-right py-2 px-3">Rejected Qty</th>
                    <th className="text-right py-2 px-3">Rework Qty</th>
                    <th className="text-left py-2 px-3">Reason</th>
                    <th className="text-left py-2 px-3">Status</th>
                    <th className="text-left py-2 px-3">Rejected At</th>
                  </tr>
                </thead>
                <tbody>
                  {rejectedStock.map((rs: any) => (
                    <tr key={rs.id} className="border-b last:border-0 hover:bg-red-500/5">
                      <td className="py-2.5 px-3 text-xs font-mono text-muted-foreground">
                        {rs.batch_number ?? "—"}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-medium">{rs.product_name}</span>
                        {rs.sub_product_name && (
                          <span className="text-xs text-muted-foreground ml-1">
                            ({rs.sub_product_name})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-red-600">
                        {rs.quantity}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-amber-600">
                        {rs.rework_qty > 0 ? rs.rework_qty : "—"}
                      </td>
                      <td className="py-2.5 px-3 text-xs max-w-[200px] truncate">
                        {rs.rejection_reason ?? "—"}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`text-xs px-2 py-1 rounded-full font-medium ${
                            rs.status === "pending"
                              ? "bg-red-500/10 text-red-700"
                              : rs.status === "reviewed"
                                ? "bg-green-500/10 text-green-700"
                                : "bg-gray-500/10 text-gray-700"
                          }`}
                        >
                          {rs.status === "pending"
                            ? "Pending Review"
                            : rs.status === "reviewed"
                              ? rs.manager_decision === "approved_for_rework"
                                ? "Approved for Rework"
                                : rs.manager_decision === "disposed"
                                  ? "Disposed"
                                  : "Returned to Stock"
                              : "Disposed"}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-xs text-muted-foreground">
                        {new Date(rs.created_at).toLocaleString("en-IN", {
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
          )}
        </Card>
      )}
    </AppShell>
  );
}
