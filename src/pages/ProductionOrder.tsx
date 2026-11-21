import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  DialogFooter,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useCreateActivityLog } from "@/hooks/useActivityLog";
import { toast } from "sonner";
import type {
  ProductionOrder,
  MaterialConsumption,
  BomMaterial,
  FinishedGood,
  ReworkOrder,
} from "@/lib/types";
import {
  Factory,
  Loader2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Package,
  ArrowDownCircle,
  XCircle,
  ClipboardCheck,
  RefreshCw,
  Box,
  ArrowRight,
  Undo2,
  Play,
  TrendingDown,
  TrendingUp,
} from "lucide-react";

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  pending: {
    label: "Pending",
    color: "bg-yellow-500/10 text-yellow-600 border-yellow-200",
    icon: Clock,
  },
  in_progress: {
    label: "In Progress",
    color: "bg-blue-500/10 text-blue-600 border-blue-200",
    icon: Factory,
  },
  material_issued: {
    label: "Material Issued",
    color: "bg-purple-500/10 text-purple-600 border-purple-200",
    icon: ArrowDownCircle,
  },
  completed: {
    label: "Completed",
    color: "bg-green-500/10 text-green-600 border-green-200",
    icon: CheckCircle2,
  },
  cancelled: {
    label: "Cancelled",
    color: "bg-red-500/10 text-red-600 border-red-200",
    icon: XCircle,
  },
};

const MATERIAL_STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  not_issued: {
    label: "Not Issued",
    color: "bg-secondary text-muted-foreground border-secondary",
  },
  partially_issued: {
    label: "Partially Issued",
    color: "bg-amber-500/10 text-amber-600 border-amber-200",
  },
  fully_issued: {
    label: "Fully Issued",
    color: "bg-green-500/10 text-green-600 border-green-200",
  },
  blocked: {
    label: "Blocked",
    color: "bg-red-500/10 text-red-600 border-red-200",
  },
};

function ReworkOrdersPanel({ branchId }: { branchId: string | null }) {
  const qc = useQueryClient();

  const { data: reworkOrders = [], isLoading } = useQuery({
    queryKey: ["rework_orders_production", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("rework_orders")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .in("status", ["pending", "in_progress"])
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as ReworkOrder[];
    },
  });

  const startReworkMutation = useMutation({
    mutationFn: async (reworkOrderId: string) => {
      const { data, error } = await (supabase as any).rpc("start_rework", {
        p_rework_order_id: reworkOrderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Rework started — production can begin.");
      qc.invalidateQueries({ queryKey: ["rework_orders_production"] });
      qc.invalidateQueries({ queryKey: ["rework_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to start rework"),
  });

  const completeReworkMutation = useMutation({
    mutationFn: async ({
      reworkOrderId,
      actualQty,
    }: {
      reworkOrderId: string;
      actualQty?: number;
    }) => {
      const { data, error } = await (supabase as any).rpc("complete_rework", {
        p_rework_order_id: reworkOrderId,
        p_actual_qty: actualQty ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Rework completed — reworked quantity sent to QA for re-inspection.");
      qc.invalidateQueries({ queryKey: ["rework_orders_production"] });
      qc.invalidateQueries({ queryKey: ["rework_orders"] });
      qc.invalidateQueries({ queryKey: ["finished_goods_pending"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to complete rework"),
  });

  if (isLoading || reworkOrders.length === 0) return null;

  return (
    <Card className="p-5 mb-6 border-amber-500/20">
      <div className="flex items-center gap-2 mb-4">
        <RefreshCw className="h-5 w-5 text-amber-500" />
        <h2 className="text-base font-semibold text-amber-700">
          Rework Orders — Pending Production
        </h2>
        <Badge variant="outline" className="bg-amber-500/10 text-amber-600 border-amber-200">
          {reworkOrders.length}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        Batches rejected by QA with rework instructions. Start rework, complete, and re-send to QA.
      </p>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead>Original Batch</TableHead>
              <TableHead className="text-center">Cycle</TableHead>
              <TableHead className="text-right">Original Qty</TableHead>
              <TableHead className="text-right">Rework Qty</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {reworkOrders.map((ro) => (
              <TableRow key={ro.id}>
                <TableCell>
                  <div className="font-medium">{ro.product?.name ?? "Unknown"}</div>
                  {ro.sub_product && (
                    <div className="text-xs text-muted-foreground">{ro.sub_product.name}</div>
                  )}
                </TableCell>
                <TableCell className="text-xs font-mono text-muted-foreground">
                  {ro.original_finished_goods?.batch_number ?? "—"}
                </TableCell>
                <TableCell className="text-center">
                  <Badge
                    variant="outline"
                    className="text-xs bg-amber-500/10 text-amber-700 border-amber-200"
                  >
                    C{ro.rework_cycle ?? 1}
                  </Badge>
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {ro.original_qty}
                </TableCell>
                <TableCell className="text-right tabular-nums font-semibold text-amber-600">
                  {ro.rework_qty}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                  {ro.rework_reason ?? "—"}
                </TableCell>
                <TableCell>
                  <Badge
                    variant="outline"
                    className={
                      ro.status === "pending"
                        ? "bg-secondary text-muted-foreground border-secondary"
                        : "bg-blue-500/10 text-blue-600 border-blue-200"
                    }
                  >
                    {ro.status === "pending" ? "Awaiting Start" : "In Progress"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  {ro.status === "pending" && (
                    <Button
                      size="sm"
                      className="h-7 text-xs gap-1"
                      disabled={startReworkMutation.isPending}
                      onClick={() => startReworkMutation.mutate(ro.id)}
                    >
                      {startReworkMutation.isPending ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      Start Rework
                    </Button>
                  )}
                  {ro.status === "in_progress" && (
                    <Button
                      size="sm"
                      className="h-7 text-xs gap-1 bg-green-600 hover:bg-green-700"
                      disabled={completeReworkMutation.isPending}
                      onClick={() =>
                        completeReworkMutation.mutate({
                          reworkOrderId: ro.id,
                          actualQty: ro.rework_qty,
                        })
                      }
                    >
                      {completeReworkMutation.isPending ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3" />
                      )}
                      Complete & Send to QA
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

function MaterialRequirementPanel({
  orderId,
  orderProductName,
  orderSubProductName,
  orderQty,
  materialStatus,
  orderStatus,
}: {
  orderId: string;
  orderProductName: string;
  orderSubProductName?: string;
  orderQty: number;
  materialStatus: string;
  orderStatus: string;
}) {
  const { branchId } = useBranch();
  const qc = useQueryClient();
  const logActivity = useCreateActivityLog();

  const { data: requirements, isLoading } = useQuery({
    queryKey: ["material_requirements", orderId],
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("get_material_requirements", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data as {
        order_id: string;
        material_status: string;
        materials: Array<{
          raw_material_id: string;
          name: string;
          unit: string;
          per_unit: number;
          required: number;
          available: number;
          shortage: number;
          status: string;
        }>;
      };
    },
  });

  const issueMaterialsMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await (supabase as any).rpc("issue_production_materials", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data: any) => {
      toast.success("Materials issued and stock deducted.");
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        action: "MATERIAL_ISSUE_CONFIRMED",
        description: `Materials issued for production order (${orderProductName}). Ref: ${data?.reference_number ?? "N/A"}`,
        metadata: {
          order_id: orderId,
          quantity: orderQty,
          reference_number: data?.reference_number,
        },
      });
      qc.invalidateQueries({ queryKey: ["production_orders"] });
      qc.invalidateQueries({ queryKey: ["material_requirements"] });
      qc.invalidateQueries({ queryKey: ["material_consumption"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
    },
    onError: (e: any) => {
      toast.error(e?.message ?? "Failed to issue materials");
      if (e?.message?.includes("Insufficient")) {
        logActivity.mutate({
          branch_id: branchId ?? undefined,
          action: "MATERIAL_SHORTAGE",
          description: `Material issue blocked for (${orderProductName}): ${e?.message}`,
          metadata: { order_id: orderId },
        });
      }
    },
  });

  const cancelMaterialsMutation = useMutation({
    mutationFn: async (reason: string) => {
      const { data, error } = await (supabase as any).rpc("cancel_material_issue", {
        p_order_id: orderId,
        p_reason: reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data: any) => {
      toast.success("Material issue cancelled. Stock restored.");
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        action: "MATERIAL_ISSUE_CANCELLED",
        description: `Material issue cancelled for production order (${orderProductName}). Ref: ${data?.reference_number ?? "N/A"}`,
        metadata: {
          order_id: orderId,
          reference_number: data?.reference_number,
          materials_reversed: data?.materials_reversed,
        },
      });
      qc.invalidateQueries({ queryKey: ["production_orders"] });
      qc.invalidateQueries({ queryKey: ["material_requirements"] });
      qc.invalidateQueries({ queryKey: ["material_consumption"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to cancel material issue"),
  });

  if (isLoading) {
    return (
      <Card className="p-5 mb-6 border-blue-500/20">
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span className="text-sm text-muted-foreground">Loading material requirements...</span>
        </div>
      </Card>
    );
  }

  if (!requirements || requirements.materials.length === 0) return null;

  const allAvailable = requirements.materials.every((m) => m.status === "available");
  const canIssue =
    (orderStatus === "pending" || orderStatus === "in_progress") &&
    allAvailable &&
    materialStatus === "not_issued";
  const canCancel = orderStatus === "material_issued" && materialStatus === "fully_issued";

  return (
    <Card className="p-5 mb-6 border-blue-500/20">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Box className="h-5 w-5 text-blue-500" />
          <h3 className="text-sm font-semibold">Material Requirement</h3>
          <Badge variant="outline" className="text-xs">
            {orderProductName}
            {orderSubProductName && ` — ${orderSubProductName}`}
          </Badge>
          <Badge variant="outline" className="text-xs">
            Qty: {orderQty}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className={
              MATERIAL_STATUS_CONFIG[materialStatus]?.color ??
              MATERIAL_STATUS_CONFIG.not_issued.color
            }
          >
            {MATERIAL_STATUS_CONFIG[materialStatus]?.label ?? materialStatus}
          </Badge>
          {canIssue && (
            <Button
              size="sm"
              className="gap-1.5"
              disabled={issueMaterialsMutation.isPending}
              onClick={() => issueMaterialsMutation.mutate()}
            >
              {issueMaterialsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowDownCircle className="h-3.5 w-3.5" />
              )}
              Confirm Material Issue
            </Button>
          )}
          {canCancel && (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 text-red-600 border-red-200 hover:bg-red-50"
              disabled={cancelMaterialsMutation.isPending}
              onClick={() => {
                const reason = window.prompt("Reason for cancelling material issue:");
                if (reason !== null) {
                  cancelMaterialsMutation.mutate(reason || "No reason provided");
                }
              }}
            >
              {cancelMaterialsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Undo2 className="h-3.5 w-3.5" />
              )}
              Cancel Issue
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Material</TableHead>
              <TableHead>Unit</TableHead>
              <TableHead className="text-right">Per Unit</TableHead>
              <TableHead className="text-right">Required</TableHead>
              <TableHead className="text-right">Available</TableHead>
              <TableHead className="text-right">Shortage</TableHead>
              <TableHead className="text-center">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {requirements.materials.map((m) => (
              <TableRow key={m.raw_material_id}>
                <TableCell className="font-medium">{m.name}</TableCell>
                <TableCell className="text-muted-foreground">{m.unit}</TableCell>
                <TableCell className="text-right tabular-nums">{m.per_unit}</TableCell>
                <TableCell className="text-right tabular-nums font-semibold">
                  {m.required}
                </TableCell>
                <TableCell className="text-right tabular-nums">{m.available}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {m.shortage > 0 ? (
                    <span className="text-red-600 font-semibold">{m.shortage}</span>
                  ) : (
                    <span className="text-muted-foreground">0</span>
                  )}
                </TableCell>
                <TableCell className="text-center">
                  {m.status === "available" ? (
                    <Badge
                      variant="secondary"
                      className="text-xs bg-green-100 text-green-700 border-green-200"
                    >
                      Available
                    </Badge>
                  ) : (
                    <Badge variant="destructive" className="text-xs gap-1">
                      <AlertTriangle className="h-3 w-3" />
                      Shortage
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {!allAvailable && (
        <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-200">
          <div className="flex items-center gap-2 text-red-700 text-sm font-medium">
            <AlertTriangle className="h-4 w-4" />
            Material Issue Blocked — Insufficient Stock
          </div>
          <p className="text-xs text-red-600 mt-1">
            The following materials are insufficient. Production cannot proceed until stock is
            available or the order is cancelled.
          </p>
          <div className="mt-2 space-y-1">
            {requirements.materials
              .filter((m) => m.status === "shortage")
              .map((m) => (
                <div key={m.raw_material_id} className="text-xs text-red-600">
                  • {m.name}: Need {m.required} {m.unit}, Available {m.available} {m.unit}{" "}
                  (Shortage: {m.shortage} {m.unit})
                </div>
              ))}
          </div>
        </div>
      )}
    </Card>
  );
}

export default function ProductionOrderPage() {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const { role } = useRole();
  const isManager = role?.role === "manager";
  const logActivity = useCreateActivityLog();

  const [formProductId, setFormProductId] = useState("");
  const [formSubProductId, setFormSubProductId] = useState("ALL");
  const [formQty, setFormQty] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [completeDialog, setCompleteDialog] = useState<{
    orderId: string;
    productName: string;
    orderQty: number;
  } | null>(null);
  const [actualQtyInput, setActualQtyInput] = useState("");
  const [materialDialogOrderId, setMaterialDialogOrderId] = useState<string | null>(null);

  // Fetch products
  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("id, name, unit, active")
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return data as { id: string; name: string; unit: string | null; active: boolean }[];
    },
  });

  // Fetch sub-products for selected product
  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products", formProductId],
    enabled: !!formProductId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sub_products")
        .select("id, name, product_id")
        .eq("product_id", formProductId)
        .order("name");
      if (error) throw error;
      return data as { id: string; name: string; product_id: string }[];
    },
  });

  // Fetch BOM for selected product/sub-product + stock levels
  const targetId = formSubProductId !== "ALL" ? formSubProductId : formProductId;
  const targetTable = formSubProductId !== "ALL" ? "sub_product_materials" : "product_materials";
  const targetCol = formSubProductId !== "ALL" ? "sub_product_id" : "product_id";

  const { data: bomMaterials = [] } = useQuery({
    queryKey: ["bom_check", targetId, formSubProductId],
    enabled: !!targetId,
    queryFn: async () => {
      const { data: bom, error: bomErr } = await (supabase as any)
        .from(targetTable)
        .select("raw_material_id, quantity")
        .eq(targetCol, targetId);
      if (bomErr) throw bomErr;
      if (!bom || bom.length === 0) return [];

      const materialIds = bom.map((b: any) => b.raw_material_id);
      const { data: rmData } = await supabase
        .from("raw_materials")
        .select("id, name, unit")
        .in("id", materialIds);

      const nameMap = new Map<string, { name: string; unit: string | null }>();
      (rmData ?? []).forEach((r: any) => nameMap.set(r.id, { name: r.name, unit: r.unit }));

      // Fetch stock
      const { data: stockData } = branchId
        ? await (supabase as any)
            .from("raw_material_stock")
            .select("raw_material_id, quantity")
            .eq("branch_id", branchId)
            .in("raw_material_id", materialIds)
        : { data: [] };

      const stockMap = new Map<string, number>();
      (stockData ?? []).forEach((s: any) => stockMap.set(s.raw_material_id, s.quantity));

      return bom.map((b: any) => {
        const info = nameMap.get(b.raw_material_id) ?? { name: "Unknown", unit: "pcs" };
        const stock = stockMap.get(b.raw_material_id) ?? 0;
        return {
          raw_material_id: b.raw_material_id,
          quantity: b.quantity,
          name: info.name,
          unit: info.unit ?? "pcs",
          stock,
        } as BomMaterial & { stock: number };
      });
    },
  });

  const qty = Number(formQty) || 0;

  const bomWithRequired = useMemo(() => {
    if (qty <= 0) return [];
    return bomMaterials.map((b: BomMaterial & { stock: number }) => ({
      ...b,
      required: b.quantity * qty,
    }));
  }, [bomMaterials, qty]);

  const hasInsufficient = useMemo(
    () =>
      bomWithRequired.some(
        (b: BomMaterial & { stock: number; required: number }) => b.required > b.stock,
      ),
    [bomWithRequired],
  );

  // Fetch production orders
  const { data: orders = [], isLoading: loadingOrders } = useQuery({
    queryKey: ["production_orders", branchId, statusFilter],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("production_orders")
        .select("*, product:products(name, unit), sub_product:sub_products(name)")
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      if (statusFilter !== "all") q = q.eq("status", statusFilter);
      const { data, error } = await q;
      if (error) throw error;
      return data as ProductionOrder[];
    },
  });

  // Fetch finished goods (QA pending batches)
  const { data: finishedGoods = [] } = useQuery({
    queryKey: ["finished_goods", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("finished_goods")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .order("produced_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as FinishedGood[];
    },
  });

  // Fetch recent consumption records (exclude cancelled)
  const { data: consumptions = [] } = useQuery({
    queryKey: ["material_consumption", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("material_consumption")
        .select("*, raw_material:raw_materials(name)")
        .is("cancelled_at", null)
        .order("consumed_at", { ascending: false })
        .limit(50);
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as MaterialConsumption[];
    },
  });

  // Stats
  const stats = useMemo(() => {
    const total = orders.length;
    const pending = orders.filter((o) => o.status === "pending").length;
    const inProgress = orders.filter(
      (o) => o.status === "in_progress" || o.status === "material_issued",
    ).length;
    const completed = orders.filter((o) => o.status === "completed").length;
    const qaPending = finishedGoods.filter((fg) => fg.qa_status === "pending").length;
    const blocked = orders.filter((o) => o.material_status === "blocked").length;
    return { total, pending, inProgress, completed, qaPending, blocked };
  }, [orders, finishedGoods]);

  // Create order mutation
  const createOrder = useMutation({
    mutationFn: async () => {
      if (!branchId) throw new Error("No branch selected.");
      if (!formProductId) throw new Error("Select a product.");
      const q = Number(formQty);
      if (!Number.isFinite(q) || q <= 0) throw new Error("Enter a valid quantity.");

      const user = (await supabase.auth.getUser()).data.user;
      const { error } = await (supabase as any).from("production_orders").insert({
        branch_id: branchId,
        product_id: formProductId,
        sub_product_id: formSubProductId !== "ALL" ? formSubProductId : null,
        quantity: q,
        status: "pending",
        material_status: "not_issued",
        notes: formNotes || null,
        created_by: user?.id ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Production order created.");
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        action: "MATERIAL_ISSUE_CREATED",
        description: `Production order created (${products.find((p) => p.id === formProductId)?.name ?? "Unknown"}, Qty: ${formQty})`,
        metadata: {
          product_id: formProductId,
          quantity: Number(formQty),
          sub_product_id: formSubProductId !== "ALL" ? formSubProductId : null,
        },
      });
      setFormProductId("");
      setFormSubProductId("ALL");
      setFormQty("");
      setFormNotes("");
      qc.invalidateQueries({ queryKey: ["production_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to create order"),
  });

  // Issue materials mutation (now via the UI panel)
  const issueMaterials = useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await (supabase as any).rpc("issue_production_materials", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Materials issued and stock deducted.");
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        action: "MATERIAL_ISSUE_CONFIRMED",
        description: "Materials issued for production order",
      });
      qc.invalidateQueries({ queryKey: ["production_orders"] });
      qc.invalidateQueries({ queryKey: ["material_consumption"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to issue materials"),
  });

  // Start production mutation
  const startProduction = useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await (supabase as any).rpc("start_production", {
        p_order_id: orderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Production started.");
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        action: "PRODUCTION_STARTED",
        description: "Production started for order",
      });
      qc.invalidateQueries({ queryKey: ["production_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to start production"),
  });

  // Complete order mutation
  const completeOrder = useMutation({
    mutationFn: async ({ orderId, actualQty }: { orderId: string; actualQty: number }) => {
      const { data, error } = await (supabase as any).rpc("complete_production_order", {
        p_order_id: orderId,
        p_actual_qty: actualQty,
      });
      if (error) throw error;
      return data as {
        success: boolean;
        batch_number: string;
        planned_qty: number;
        actual_qty: number;
        variance: number;
        yield_pct: number;
        finished_goods_id: string;
      };
    },
    onSuccess: (data) => {
      const variance = data?.variance ?? 0;
      const yieldPct = data?.yield_pct ?? 100;
      toast.success(
        `Production completed. Batch ${data?.batch_number ?? "N/A"} created (${data?.actual_qty} units, Yield: ${yieldPct}%).`,
      );
      logActivity.mutate({
        branch_id: branchId ?? undefined,
        action: "PRODUCTION_COMPLETED",
        description: `Production completed. Batch ${data?.batch_number ?? "N/A"}: ${data?.actual_qty} units produced (Planned: ${data?.planned_qty}, Variance: ${variance}, Yield: ${yieldPct}%). Sent to QA.`,
        metadata: {
          batch_number: data?.batch_number,
          planned_qty: data?.planned_qty,
          actual_qty: data?.actual_qty,
          variance,
          yield_pct: yieldPct,
          finished_goods_id: data?.finished_goods_id,
        },
      });
      setCompleteDialog(null);
      setActualQtyInput("");
      qc.invalidateQueries({ queryKey: ["production_orders"] });
      qc.invalidateQueries({ queryKey: ["finished_goods"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to complete order"),
  });

  // Cancel order mutation
  const cancelOrder = useMutation({
    mutationFn: async (orderId: string) => {
      const { error } = await (supabase as any)
        .from("production_orders")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("id", orderId)
        .in("status", ["pending", "in_progress"]);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Production order cancelled.");
      qc.invalidateQueries({ queryKey: ["production_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to cancel order"),
  });

  const selectedMaterialOrder = orders.find((o) => o.id === materialDialogOrderId);

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <Factory className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            Production <span className="text-gradient">Orders</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">
            Create orders, issue raw materials, complete production
          </p>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-4 mb-6">
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-blue-500/10 grid place-items-center">
              <Factory className="h-5 w-5 text-blue-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.total}</p>
              <p className="text-xs text-muted-foreground">Total Orders</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-yellow-500/10 grid place-items-center">
              <Clock className="h-5 w-5 text-yellow-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.pending}</p>
              <p className="text-xs text-muted-foreground">Pending</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-purple-500/10 grid place-items-center">
              <ArrowDownCircle className="h-5 w-5 text-purple-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.inProgress}</p>
              <p className="text-xs text-muted-foreground">In Progress / Issued</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-green-500/10 grid place-items-center">
              <CheckCircle2 className="h-5 w-5 text-green-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.completed}</p>
              <p className="text-xs text-muted-foreground">Completed</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-orange-500/10 grid place-items-center">
              <ClipboardCheck className="h-5 w-5 text-orange-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.qaPending}</p>
              <p className="text-xs text-muted-foreground">QA Pending</p>
            </div>
          </div>
        </Card>
        {stats.blocked > 0 && (
          <Card className="p-4 glass border-red-500/30">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-red-500/10 grid place-items-center">
                <AlertTriangle className="h-5 w-5 text-red-500" />
              </div>
              <div>
                <p className="text-2xl font-bold text-red-600">{stats.blocked}</p>
                <p className="text-xs text-muted-foreground">Blocked</p>
              </div>
            </div>
          </Card>
        )}
      </div>

      {/* Create Production Order */}
      <Card className="p-5 mb-6">
        <h2 className="text-base font-semibold mb-4">Create Production Order</h2>
        {!isManager ? (
          <p className="text-sm text-muted-foreground">
            Only managers can create production orders.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <Label className="mb-1.5 block">Product *</Label>
              <Select
                value={formProductId}
                onValueChange={(v) => {
                  setFormProductId(v);
                  setFormSubProductId("ALL");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select product" />
                </SelectTrigger>
                <SelectContent>
                  {products.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="mb-1.5 block">Sub-Product (optional)</Label>
              <Select
                value={formSubProductId}
                onValueChange={setFormSubProductId}
                disabled={!formProductId || subProducts.length === 0}
              >
                <SelectTrigger>
                  <SelectValue placeholder="All / None" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All (use parent BOM)</SelectItem>
                  {subProducts.map((sp) => (
                    <SelectItem key={sp.id} value={sp.id}>
                      {sp.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="mb-1.5 block">Quantity *</Label>
              <Input
                type="number"
                min={1}
                value={formQty}
                onChange={(e) => setFormQty(e.target.value)}
                placeholder="Production qty"
              />
            </div>
            <div className="flex items-end">
              <Button
                className="w-full gap-1.5"
                disabled={!formProductId || !formQty || createOrder.isPending}
                onClick={() => createOrder.mutate()}
              >
                {createOrder.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Factory className="h-4 w-4" />
                )}
                Create Order
              </Button>
            </div>
            {formProductId && (
              <div className="md:col-span-4">
                <Label className="mb-1.5 block">Notes (optional)</Label>
                <Input
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Production notes"
                />
              </div>
            )}
          </div>
        )}

        {/* BOM Preview */}
        {bomWithRequired.length > 0 && (
          <div className="mt-4 border-t pt-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold">BOM Materials Required</h3>
              {hasInsufficient && (
                <Badge variant="destructive" className="text-xs gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  Insufficient Stock
                </Badge>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="text-left py-2 px-3">#</th>
                    <th className="text-left py-2 px-3">Material</th>
                    <th className="text-left py-2 px-3">Unit</th>
                    <th className="text-right py-2 px-3">Per Unit</th>
                    <th className="text-right py-2 px-3">Required</th>
                    <th className="text-right py-2 px-3">In Stock</th>
                    <th className="text-center py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {bomWithRequired.map(
                    (b: BomMaterial & { stock: number; required: number }, idx: number) => {
                      const sufficient = b.stock >= b.required;
                      return (
                        <tr key={b.raw_material_id} className="border-b last:border-0">
                          <td className="py-2 px-3 text-muted-foreground">{idx + 1}</td>
                          <td className="py-2 px-3 font-medium">{b.name}</td>
                          <td className="py-2 px-3 text-muted-foreground">{b.unit}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{b.quantity}</td>
                          <td className="py-2 px-3 text-right tabular-nums font-semibold">
                            {b.required}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">{b.stock}</td>
                          <td className="py-2 px-3 text-center">
                            {sufficient ? (
                              <Badge
                                variant="secondary"
                                className="text-xs bg-green-100 text-green-700 border-green-200"
                              >
                                OK
                              </Badge>
                            ) : (
                              <Badge variant="destructive" className="text-xs">
                                Short
                              </Badge>
                            )}
                          </td>
                        </tr>
                      );
                    },
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>

      {/* Production Orders List */}
      <Card className="p-5 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold">Production Orders</h2>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="in_progress">In Progress</SelectItem>
              <SelectItem value="material_issued">Material Issued</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {loadingOrders ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Quantity</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Material</TableHead>
                  <TableHead>Production</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((order) => {
                  const sc = STATUS_CONFIG[order.status] ?? STATUS_CONFIG.pending;
                  const StatusIcon = sc.icon;
                  const msc =
                    MATERIAL_STATUS_CONFIG[order.material_status] ??
                    MATERIAL_STATUS_CONFIG.not_issued;
                  const canIssue =
                    (order.status === "pending" || order.status === "in_progress") &&
                    order.material_status === "not_issued" &&
                    isManager;
                  const canStart =
                    order.status === "material_issued" &&
                    order.material_status === "fully_issued" &&
                    order.production_status === "planned" &&
                    isManager;
                  const canComplete =
                    order.status === "material_issued" &&
                    order.material_status === "fully_issued" &&
                    order.production_status === "in_production" &&
                    isManager;
                  const canCancel =
                    (order.status === "pending" || order.status === "in_progress") && isManager;

                  const prodStatusLabel =
                    order.production_status === "planned"
                      ? "Planned"
                      : order.production_status === "in_production"
                        ? "In Production"
                        : order.production_status === "completed"
                          ? "Completed"
                          : order.production_status === "cancelled"
                            ? "Cancelled"
                            : order.production_status;
                  const prodStatusColor =
                    order.production_status === "in_production"
                      ? "bg-blue-500/10 text-blue-600 border-blue-200"
                      : order.production_status === "completed"
                        ? "bg-green-500/10 text-green-600 border-green-200"
                        : order.production_status === "cancelled"
                          ? "bg-red-500/10 text-red-600 border-red-200"
                          : "bg-secondary text-muted-foreground border-secondary";

                  const variance =
                    order.actual_qty != null ? order.actual_qty - order.quantity : null;

                  return (
                    <TableRow
                      key={order.id}
                      className={order.material_status === "blocked" ? "bg-red-50/50" : ""}
                    >
                      <TableCell>
                        <div className="font-medium">{order.product?.name ?? "Unknown"}</div>
                        {order.sub_product && (
                          <div className="text-xs text-muted-foreground">
                            {order.sub_product.name}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {order.quantity}
                        {order.status === "completed" && order.actual_qty != null && (
                          <span className="text-xs text-muted-foreground ml-1">
                            (produced: {order.actual_qty})
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={sc.color}>
                          <StatusIcon className="h-3 w-3 mr-1" />
                          {sc.label}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={msc.color}>
                          {msc.label}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={prodStatusColor}>
                          {prodStatusLabel}
                        </Badge>
                        {order.status === "completed" && variance != null && variance !== 0 && (
                          <div
                            className={`text-xs mt-1 font-medium ${variance < 0 ? "text-red-600" : "text-green-600"}`}
                          >
                            {variance < 0 ? (
                              <TrendingDown className="h-3 w-3 inline mr-0.5" />
                            ) : (
                              <TrendingUp className="h-3 w-3 inline mr-0.5" />
                            )}
                            {variance > 0 ? "+" : ""}
                            {variance} ({Math.round((order.actual_qty! / order.quantity) * 100)}%)
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {new Date(order.created_at).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          {canIssue && (
                            <Button
                              size="sm"
                              onClick={() => setMaterialDialogOrderId(order.id)}
                              className="gap-1"
                            >
                              <ArrowDownCircle className="h-3.5 w-3.5" />
                              View Materials
                            </Button>
                          )}
                          {order.material_status === "blocked" &&
                            isManager &&
                            order.status !== "cancelled" && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setMaterialDialogOrderId(order.id)}
                                className="gap-1 text-red-600 border-red-200"
                              >
                                <AlertTriangle className="h-3.5 w-3.5" />
                                View Shortage
                              </Button>
                            )}
                          {canStart && (
                            <Button
                              size="sm"
                              onClick={() => startProduction.mutate(order.id)}
                              disabled={startProduction.isPending}
                              className="gap-1 bg-blue-600 hover:bg-blue-700"
                            >
                              {startProduction.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Play className="h-3.5 w-3.5" />
                              )}
                              Start Production
                            </Button>
                          )}
                          {canComplete && (
                            <Button
                              size="sm"
                              onClick={() =>
                                setCompleteDialog({
                                  orderId: order.id,
                                  productName: order.product?.name ?? "Unknown",
                                  orderQty: order.quantity,
                                })
                              }
                              className="gap-1"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Complete
                            </Button>
                          )}
                          {canCancel && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => cancelOrder.mutate(order.id)}
                              disabled={cancelOrder.isPending}
                            >
                              <XCircle className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {orders.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      No production orders found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {/* Material Requirement Panel (selected order) */}
      {selectedMaterialOrder && (
        <MaterialRequirementPanel
          orderId={selectedMaterialOrder.id}
          orderProductName={selectedMaterialOrder.product?.name ?? "Unknown"}
          orderSubProductName={selectedMaterialOrder.sub_product?.name}
          orderQty={selectedMaterialOrder.quantity}
          materialStatus={selectedMaterialOrder.material_status}
          orderStatus={selectedMaterialOrder.status}
        />
      )}

      {/* Finished Goods (QA Pending) */}
      <Card className="p-5 mb-6">
        <div className="flex items-center gap-2 mb-4">
          <ClipboardCheck className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold">Finished Goods — QA Queue</h2>
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Batch Number</TableHead>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Produced Qty</TableHead>
                <TableHead className="text-right">Order Qty</TableHead>
                <TableHead>QA Status</TableHead>
                <TableHead>Billable</TableHead>
                <TableHead>Produced At</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {finishedGoods.map((fg) => (
                <TableRow key={fg.id}>
                  <TableCell className="text-xs font-mono text-muted-foreground">
                    {fg.batch_number ?? "—"}
                  </TableCell>
                  <TableCell>
                    <div className="font-medium">{fg.product?.name ?? "Unknown"}</div>
                    {fg.sub_product && (
                      <div className="text-xs text-muted-foreground">{fg.sub_product.name}</div>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-semibold">
                    {fg.quantity}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {fg.production_order?.quantity ?? "—"}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={
                        fg.qa_status === "pending"
                          ? "bg-orange-500/10 text-orange-600 border-orange-200"
                          : fg.qa_status === "passed"
                            ? "bg-green-500/10 text-green-600 border-green-200"
                            : "bg-red-500/10 text-red-600 border-red-200"
                      }
                    >
                      {fg.qa_status === "pending" && <Clock className="h-3 w-3 mr-1" />}
                      {fg.qa_status === "passed" && <CheckCircle2 className="h-3 w-3 mr-1" />}
                      {fg.qa_status === "rejected" && <XCircle className="h-3 w-3 mr-1" />}
                      {fg.qa_status.charAt(0).toUpperCase() + fg.qa_status.slice(1)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {fg.billable ? (
                      <Badge
                        variant="outline"
                        className="text-xs bg-green-100 text-green-700 border-green-200"
                      >
                        Yes
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="text-xs bg-secondary text-muted-foreground"
                      >
                        No
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {new Date(fg.produced_at).toLocaleDateString("en-IN", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </TableCell>
                </TableRow>
              ))}
              {finishedGoods.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                    No finished goods yet. Complete a production order to create batches.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>

      {/* Rework Orders */}
      <ReworkOrdersPanel branchId={branchId} />

      {/* Material Requirement Dialog (for mobile / quick access) */}
      <Dialog
        open={!!materialDialogOrderId && !!selectedMaterialOrder}
        onOpenChange={(open) => {
          if (!open) setMaterialDialogOrderId(null);
        }}
      >
        <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Material Issue</DialogTitle>
          </DialogHeader>
          {selectedMaterialOrder && (
            <MaterialRequirementPanel
              orderId={selectedMaterialOrder.id}
              orderProductName={selectedMaterialOrder.product?.name ?? "Unknown"}
              orderSubProductName={selectedMaterialOrder.sub_product?.name}
              orderQty={selectedMaterialOrder.quantity}
              materialStatus={selectedMaterialOrder.material_status}
              orderStatus={selectedMaterialOrder.status}
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setMaterialDialogOrderId(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Complete Production Dialog */}
      <Dialog
        open={!!completeDialog}
        onOpenChange={(open) => {
          if (!open) {
            setCompleteDialog(null);
            setActualQtyInput("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Complete Production</DialogTitle>
          </DialogHeader>
          {completeDialog && (
            <div className="space-y-4">
              <div className="text-sm">
                <p>
                  Product: <span className="font-medium">{completeDialog.productName}</span>
                </p>
                <p>
                  Planned Quantity: <span className="font-medium">{completeDialog.orderQty}</span>
                </p>
              </div>
              <div>
                <Label className="mb-1.5 block">Actual Quantity Produced *</Label>
                <Input
                  type="number"
                  min={1}
                  max={completeDialog.orderQty}
                  value={actualQtyInput}
                  onChange={(e) => setActualQtyInput(e.target.value)}
                  placeholder="Enter actual qty produced"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Must be between 1 and {completeDialog.orderQty}. Cannot exceed planned quantity.
                </p>
              </div>
              {actualQtyInput && Number(actualQtyInput) > 0 && (
                <div
                  className={`p-3 rounded-lg border ${Number(actualQtyInput) < completeDialog.orderQty ? "bg-amber-50 border-amber-200" : "bg-green-50 border-green-200"}`}
                >
                  <div className="text-sm font-medium mb-1">Production Summary</div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <span className="text-muted-foreground">Planned: </span>
                      <span className="font-medium">{completeDialog.orderQty}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">Actual: </span>
                      <span className="font-medium">{Number(actualQtyInput)}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">Variance: </span>
                      <span
                        className={`font-semibold ${Number(actualQtyInput) < completeDialog.orderQty ? "text-red-600" : Number(actualQtyInput) === completeDialog.orderQty ? "text-green-600" : ""}`}
                      >
                        {Number(actualQtyInput) - completeDialog.orderQty}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1 text-xs">
                    <span className="text-muted-foreground">Yield: </span>
                    <span className="font-semibold">
                      {Math.round((Number(actualQtyInput) / completeDialog.orderQty) * 100)}%
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-2">
                    Finished goods will be created with QA Pending status and not billable until QA
                    approves.
                  </p>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setCompleteDialog(null);
                setActualQtyInput("");
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={!actualQtyInput || Number(actualQtyInput) <= 0 || completeOrder.isPending}
              onClick={() => {
                if (completeDialog) {
                  completeOrder.mutate({
                    orderId: completeDialog.orderId,
                    actualQty: Number(actualQtyInput),
                  });
                }
              }}
            >
              {completeOrder.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <CheckCircle2 className="h-4 w-4 mr-1" />
              )}
              Complete & Send to QA
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Material Consumption History */}
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-4">
          <Package className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold">Material Consumption History</h2>
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead>Material</TableHead>
                <TableHead className="text-right">Consumed</TableHead>
                <TableHead className="text-right">Stock Before</TableHead>
                <TableHead className="text-right">Stock After</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead>Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {consumptions.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="text-xs font-mono text-muted-foreground">
                    {c.reference_number ?? "—"}
                  </TableCell>
                  <TableCell className="font-medium">{c.raw_material?.name ?? "Unknown"}</TableCell>
                  <TableCell className="text-right tabular-nums text-red-600 font-semibold">
                    −{c.quantity}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {c.previous_stock ?? "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-semibold text-primary">
                    {c.new_stock ?? "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{c.unit}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {new Date(c.consumed_at).toLocaleDateString("en-IN", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </TableCell>
                </TableRow>
              ))}
              {consumptions.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                    No consumption records yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
    </AppShell>
  );
}
