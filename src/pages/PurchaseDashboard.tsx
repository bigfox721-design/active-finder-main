import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { KpiCard } from "@/components/KpiCard";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { BranchBadge } from "@/components/BranchBadge";
import { NotificationBell } from "@/components/NotificationBell";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { todayISO } from "@/lib/format";
import type { PurchaseOrder } from "@/lib/types";
import {
  ShoppingCart,
  Truck,
  Package,
  Clock,
  CheckCircle2,
  Loader2,
  Calendar,
  AlertTriangle,
  ArrowRight,
  ArrowDownCircle,
  Users,
  Boxes,
  Ban,
} from "lucide-react";
import { Link } from "@/lib/router-shim";

const PO_STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  draft: { label: "Draft", color: "bg-gray-500/10 text-gray-500" },
  sent: { label: "Sent", color: "bg-blue-500/10 text-blue-500" },
  confirmed: { label: "Confirmed", color: "bg-purple-500/10 text-purple-500" },
  partially_received: { label: "Partial", color: "bg-orange-500/10 text-orange-500" },
  fully_received: { label: "Fully Received", color: "bg-green-500/10 text-green-600" },
  cancelled: { label: "Cancelled", color: "bg-red-500/10 text-red-500" },
};

export default function PurchaseDashboard() {
  const { branchId } = useBranch();
  const [selectedDate, setSelectedDate] = useState(todayISO());

  const { data: requests = [], isLoading: loadingReqs } = useQuery({
    queryKey: ["purchase_requests", branchId, selectedDate],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("purchase_requests")
        .select("*")
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: purchaseOrders = [], isLoading: loadingPos } = useQuery({
    queryKey: ["purchase_orders", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("purchase_orders")
        .select("*, supplier:suppliers(name), raw_material:raw_materials(name, unit)")
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as PurchaseOrder[];
    },
  });

  // All purchase requests (not just today)
  const { data: allRequests = [] } = useQuery({
    queryKey: ["purchase_requests_all", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("purchase_requests")
        .select("*")
        .eq("branch_id", branchId!);
      if (error) throw error;
      return data ?? [];
    },
  });

  // Low stock raw materials
  const { data: lowStockMaterials = [] } = useQuery({
    queryKey: ["low_stock_materials", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data: materials } = await (supabase as any)
        .from("raw_materials")
        .select("id, name, unit, reorder_level");
      if (!materials || materials.length === 0) return [];
      const { data: stock } = await (supabase as any)
        .from("raw_material_stock")
        .select("raw_material_id, quantity")
        .eq("branch_id", branchId!);
      const stockMap = new Map((stock ?? []).map((s: any) => [s.raw_material_id, s.quantity]));
      return materials
        .filter((m: any) => {
          const qty = stockMap.get(m.id) ?? 0;
          return m.reorder_level && qty <= m.reorder_level;
        })
        .map((m: any) => ({
          ...m,
          current_stock: stockMap.get(m.id) ?? 0,
          shortage: Math.max(
            0,
            ((m.reorder_level as number) ?? 0) - ((stockMap.get(m.id) as number) ?? 0),
          ),
        }));
    },
  });

  // Pending goods receipts
  const { data: pendingReceipts = [] } = useQuery({
    queryKey: ["pending_receipts", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("purchase_orders")
        .select("*, suppliers!inner(name), raw_materials!inner(name, unit)")
        .eq("branch_id", branchId!)
        .in("status", ["confirmed", "partially_received"])
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  const prStats = useMemo(
    () => ({
      total: allRequests.length,
      pending: allRequests.filter((r: any) => r.status === "pending").length,
      approved: allRequests.filter((r: any) => r.status === "approved").length,
      purchased: allRequests.filter((r: any) => r.status === "purchased").length,
      received: allRequests.filter((r: any) => r.status === "received").length,
    }),
    [allRequests],
  );

  const poStats = useMemo(
    () => ({
      total: purchaseOrders.length,
      draft: purchaseOrders.filter((po) => po.status === "draft").length,
      sent: purchaseOrders.filter((po) => po.status === "sent").length,
      confirmed: purchaseOrders.filter((po) => po.status === "confirmed").length,
      partially_received: purchaseOrders.filter((po) => po.status === "partially_received").length,
      fully_received: purchaseOrders.filter((po) => po.status === "fully_received").length,
      cancelled: purchaseOrders.filter((po) => po.status === "cancelled").length,
    }),
    [purchaseOrders],
  );

  const isToday = selectedDate === todayISO();

  // Action items
  const actionItems = useMemo(() => {
    const items: Array<{
      icon: any;
      color: string;
      text: string;
      link: string;
      badge?: string;
      badgeColor?: string;
    }> = [];
    lowStockMaterials.forEach((m: any) => {
      items.push({
        icon: AlertTriangle,
        color: "text-red-600",
        text: `${m.name} shortage: ${m.shortage} ${m.unit}`,
        link: "/raw-materials",
        badge: "Low Stock",
        badgeColor: "bg-red-100 text-red-700",
      });
    });
    pendingReceipts.forEach((po: any) => {
      const remaining = po.quantity - (po.received_qty ?? 0);
      items.push({
        icon: Truck,
        color: "text-blue-600",
        text: `${po.po_number} — ${po.raw_materials?.name ?? "material"}: ${remaining} ${po.unit} to receive`,
        link: "/goods-receipt",
        badge: "Receipt",
        badgeColor: "bg-blue-100 text-blue-700",
      });
    });
    if (prStats.pending > 0)
      items.push({
        icon: ShoppingCart,
        color: "text-amber-600",
        text: `${prStats.pending} purchase requests pending approval`,
        link: "/purchase-requests",
        badge: "Pending",
        badgeColor: "bg-amber-100 text-amber-700",
      });
    if (poStats.draft > 0)
      items.push({
        icon: Package,
        color: "text-gray-600",
        text: `${poStats.draft} draft purchase orders`,
        link: "/purchase-orders",
        badge: "Draft",
        badgeColor: "bg-gray-100 text-gray-700",
      });
    return items;
  }, [lowStockMaterials, pendingReceipts, prStats, poStats]);

  return (
    <AppShell>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="font-display text-3xl md:text-4xl font-bold tracking-tight">
            Purchase <span className="text-gradient">Dashboard</span>
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {new Date().toLocaleDateString(undefined, {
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
        </div>
      </div>

      {/* Purchase Request KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
        <KpiCard label="Total Requests" value={prStats.total} icon={ShoppingCart} />
        <KpiCard
          label="Pending Approval"
          value={prStats.pending}
          icon={Clock}
          tone={prStats.pending > 0 ? "warning" : "default"}
        />
        <KpiCard label="Approved" value={prStats.approved} icon={CheckCircle2} tone="success" />
        <KpiCard
          label="Low Stock Materials"
          value={lowStockMaterials.length}
          icon={AlertTriangle}
          tone={lowStockMaterials.length > 0 ? "danger" : "default"}
        />
        <KpiCard
          label="Pending Receipts"
          value={pendingReceipts.length}
          icon={Truck}
          tone={pendingReceipts.length > 0 ? "warning" : "default"}
        />
      </div>

      {/* Purchase Order Status */}
      <Card className="p-5 mb-6">
        <h2 className="text-base font-semibold mb-4">Purchase Order Status</h2>
        <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
          <div className="text-center p-3 rounded-lg bg-secondary/30">
            <p className="text-xl font-bold">{poStats.draft}</p>
            <p className="text-xs text-muted-foreground">Draft</p>
          </div>
          <div className="text-center p-3 rounded-lg bg-blue-500/10">
            <p className="text-xl font-bold text-blue-600">{poStats.sent}</p>
            <p className="text-xs text-muted-foreground">Sent</p>
          </div>
          <div className="text-center p-3 rounded-lg bg-purple-500/10">
            <p className="text-xl font-bold text-purple-600">{poStats.confirmed}</p>
            <p className="text-xs text-muted-foreground">Confirmed</p>
          </div>
          <div className="text-center p-3 rounded-lg bg-orange-500/10">
            <p className="text-xl font-bold text-orange-600">{poStats.partially_received}</p>
            <p className="text-xs text-muted-foreground">Partial</p>
          </div>
          <div className="text-center p-3 rounded-lg bg-green-500/10">
            <p className="text-xl font-bold text-green-600">{poStats.fully_received}</p>
            <p className="text-xs text-muted-foreground">Fully Received</p>
          </div>
          <div className="text-center p-3 rounded-lg bg-red-500/10">
            <p className="text-xl font-bold text-red-600">{poStats.cancelled}</p>
            <p className="text-xs text-muted-foreground">Cancelled</p>
          </div>
        </div>
      </Card>

      {/* Action Required Section */}
      {actionItems.length > 0 && (
        <Card className="p-5 mb-6 border-amber-500/30 bg-amber-500/5">
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="h-5 w-5 text-amber-600" />
            <h2 className="text-base font-semibold text-amber-700">Action Required</h2>
            <Badge variant="outline" className="bg-amber-500/10 text-amber-600 border-amber-200">
              {actionItems.length} items
            </Badge>
          </div>
          <div className="space-y-2">
            {actionItems.map((item, i) => (
              <Link key={i} to={item.link}>
                <div className="flex items-center justify-between p-2.5 rounded-lg hover:bg-amber-500/10 transition-colors cursor-pointer group">
                  <div className="flex items-center gap-3">
                    <item.icon className={`h-4 w-4 ${item.color}`} />
                    <span className="text-sm">{item.text}</span>
                    {item.badge && (
                      <Badge variant="outline" className={`text-[10px] ${item.badgeColor}`}>
                        {item.badge}
                      </Badge>
                    )}
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {/* Navigation Links */}
      <div className="grid md:grid-cols-3 gap-6 mb-6">
        <Link to="/purchase-requests">
          <Card className="p-6 glass hover:border-primary/40 transition-colors cursor-pointer">
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-xl bg-primary/10 grid place-items-center">
                <ShoppingCart className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h3 className="font-semibold">Purchase Requests</h3>
                <p className="text-sm text-muted-foreground">
                  {prStats.pending} pending, {prStats.approved} approved
                </p>
              </div>
            </div>
          </Card>
        </Link>

        <Link to="/suppliers">
          <Card className="p-6 glass hover:border-primary/40 transition-colors cursor-pointer">
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-xl bg-primary/10 grid place-items-center">
                <Users className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h3 className="font-semibold">Suppliers</h3>
                <p className="text-sm text-muted-foreground">Manage vendor contacts</p>
              </div>
            </div>
          </Card>
        </Link>

        <Link to="/goods-receipt">
          <Card className="p-6 glass hover:border-primary/40 transition-colors cursor-pointer">
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-xl bg-primary/10 grid place-items-center">
                <ArrowDownCircle className="h-6 w-6 text-primary" />
              </div>
              <div>
                <h3 className="font-semibold">Goods Receipt</h3>
                <p className="text-sm text-muted-foreground">
                  {pendingReceipts.length} POs to receive
                </p>
              </div>
            </div>
          </Card>
        </Link>
      </div>

      {/* Low Stock Materials */}
      {lowStockMaterials.length > 0 && (
        <Card className="p-5 mb-6 border-red-500/20">
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            <h2 className="text-base font-semibold text-red-600">Low Stock Materials</h2>
            <Badge variant="outline" className="bg-red-500/10 text-red-600 border-red-200">
              {lowStockMaterials.length} items
            </Badge>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left py-2 px-3">Material</th>
                  <th className="text-right py-2 px-3">Current Stock</th>
                  <th className="text-right py-2 px-3">Reorder Level</th>
                  <th className="text-right py-2 px-3">Shortage</th>
                </tr>
              </thead>
              <tbody>
                {lowStockMaterials.map((m: any) => (
                  <tr key={m.id} className="border-b last:border-0 hover:bg-red-500/5">
                    <td className="py-2.5 px-3 font-medium">{m.name}</td>
                    <td className="py-2.5 px-3 text-right text-red-600">
                      {m.current_stock} {m.unit}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {m.reorder_level} {m.unit}
                    </td>
                    <td className="py-2.5 px-3 text-right font-medium text-red-600">
                      {m.shortage} {m.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Pending Goods Receipts */}
      {pendingReceipts.length > 0 && (
        <Card className="p-5 mb-6 border-blue-500/20">
          <div className="flex items-center gap-2 mb-4">
            <Truck className="h-5 w-5 text-blue-500" />
            <h2 className="text-base font-semibold text-blue-600">Pending Goods Receipts</h2>
          </div>
          <div className="space-y-3">
            {pendingReceipts.map((po: any) => {
              const remaining = po.quantity - (po.received_qty ?? 0);
              const st = PO_STATUS_CONFIG[po.status] ?? PO_STATUS_CONFIG.draft;
              return (
                <div
                  key={po.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-blue-500/5"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold">{po.po_number}</span>
                      <Badge variant="outline" className={st.color}>
                        {st.label}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {po.suppliers?.name} — {po.raw_materials?.name} | Qty: {po.quantity} {po.unit}{" "}
                      | Remaining: {remaining} {po.unit}
                    </p>
                  </div>
                  <Link to="/goods-receipt">
                    <Badge
                      variant="outline"
                      className="bg-blue-100 text-blue-700 cursor-pointer hover:bg-blue-200"
                    >
                      Receive <ArrowRight className="h-3 w-3 ml-1" />
                    </Badge>
                  </Link>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Recent Purchase Orders */}
      {purchaseOrders.length > 0 && (
        <Card className="p-5 mb-6">
          <h2 className="text-base font-semibold mb-4">Recent Purchase Orders</h2>
          <div className="space-y-3">
            {purchaseOrders.slice(0, 10).map((po) => {
              const st = PO_STATUS_CONFIG[po.status] ?? PO_STATUS_CONFIG.draft;
              return (
                <div
                  key={po.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-secondary/30"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold">{po.po_number}</span>
                      <span className="text-sm text-muted-foreground">
                        — {po.raw_material?.name ?? "Unknown"}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {po.supplier?.name ?? "No supplier"} | Qty: {po.quantity} {po.unit} |
                      Received: {po.received_qty}
                    </p>
                  </div>
                  <Badge variant="outline" className={st.color}>
                    {st.label}
                  </Badge>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {(loadingReqs || loadingPos) && (
        <div className="flex justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      )}

      {requests.length > 0 && (
        <Card className="p-5">
          <h2 className="text-base font-semibold mb-4">
            {isToday ? "Today's" : "Selected Date's"} Purchase Requests
          </h2>
          <div className="space-y-3">
            {requests.slice(0, 10).map((req: any) => (
              <div
                key={req.id}
                className="flex items-center justify-between p-3 rounded-lg bg-secondary/30"
              >
                <div>
                  <p className="text-sm font-medium">
                    {req.quantity} {req.unit} of material
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Priority: {req.priority} | Status: {req.status}
                  </p>
                </div>
                <span
                  className={`text-xs px-2 py-1 rounded-full ${
                    req.status === "pending"
                      ? "bg-yellow-500/10 text-yellow-500"
                      : req.status === "approved"
                        ? "bg-blue-500/10 text-blue-500"
                        : "bg-green-500/10 text-green-500"
                  }`}
                >
                  {req.status}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </AppShell>
  );
}
