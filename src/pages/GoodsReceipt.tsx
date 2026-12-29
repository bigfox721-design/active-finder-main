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
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

const db = supabase as unknown as SupabaseClient;
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import type { PurchaseOrder } from "@/lib/types";
import {
  Package,
  Loader2,
  CheckCircle2,
  Clock,
  Truck,
  ArrowDownCircle,
  AlertTriangle,
  FileText,
  ShoppingCart,
  XCircle,
  Filter,
} from "lucide-react";

import { availableToOrder } from "@/lib/purchase-workflow";
type PurchaseRequestRow = {
  committed_qty: number;
  id: string;
  branch_id: string;
  raw_material_id: string;
  product_id: string | null;
  quantity: number;
  unit: string;
  status: string;
  received_qty: number;
  created_at: string;
  raw_material?: { name: string; unit: string | null } | null;
  product?: { name: string } | null;
};

type ReceiptRow = {
  id: string;
  branch_id: string;
  purchase_request_id: string;
  raw_material_id: string;
  quantity_received: number;
  received_by: string | null;
  notes: string | null;
  purchase_order_id: string | null;
  status: string;
  receipt_number: string | null;
  created_at: string;
  raw_material?: { name: string } | null;
  purchase_order?: { po_number: string; supplier?: { name: string } | null } | null;
};

type PurchaseOrderRow = PurchaseOrder & {
  supplier?: { name: string } | null;
  raw_material?: { name: string; unit: string | null } | null;
};

type StockSummary = {
  raw_material_id: string;
  raw_material_name: string;
  unit: string;
  current_stock: number;
  total_purchased: number;
  total_consumed: number;
  available_stock: number;
  last_receipt_date: string | null;
};

const RECEIPT_STATUS_CONFIG: Record<
  string,
  { label: string; color: string; icon: React.ElementType }
> = {
  draft: {
    label: "Draft",
    color: "bg-yellow-500/10 text-yellow-600 border-yellow-200",
    icon: Clock,
  },
  confirmed: {
    label: "Confirmed",
    color: "bg-green-500/10 text-green-600 border-green-200",
    icon: CheckCircle2,
  },
  cancelled: {
    label: "Cancelled",
    color: "bg-red-500/10 text-red-600 border-red-200",
    icon: XCircle,
  },
};

export default function GoodsReceipt() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { branchId } = useBranch();
  const { role } = useRole();
  const isPurchaseOrManager = role?.role === "purchase" || role?.role === "manager";

  const [receiveMode, setReceiveMode] = useState<"pr" | "po">("po");
  const [selectedReqId, setSelectedReqId] = useState<string>("");
  const [selectedPoId, setSelectedPoId] = useState<string>("");
  const [receiveQty, setReceiveQty] = useState<string>("");
  const [receiveNotes, setReceiveNotes] = useState<string>("");
  const [receiptStatusFilter, setReceiptStatusFilter] = useState<string>("all");

  // Fetch purchase requests
  const { data: requests = [] } = useQuery({
    queryKey: ["purchase_requests", "receipt", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = db
        .from("purchase_requests")
        .select(
          "*, raw_material:raw_materials(name, unit), product:products(name),orders:purchase_orders(status,quantity,received_qty)",
        )
        .in("status", ["approved", "purchased", "received"])
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as PurchaseRequestRow[];
    },
  });

  // Fetch purchase orders that can receive goods (no payment/proforma gate)
  const { data: purchaseOrders = [] } = useQuery({
    queryKey: ["purchase_orders", "receipt", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = db
        .from("purchase_orders")
        .select("*, supplier:suppliers(name), raw_material:raw_materials(name, unit)")
        .in("status", ["ordered", "sent", "proforma_uploaded", "confirmed", "partially_received"])
        .not("raw_material_id", "is", null)
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as PurchaseOrderRow[];
    },
  });

  // Fetch receipts
  const { data: receipts = [], isLoading: loadingReceipts } = useQuery({
    queryKey: ["raw_material_receipts", branchId, receiptStatusFilter],
    enabled: !!branchId,
    queryFn: async () => {
      let q = db
        .from("raw_material_receipts")
        .select(
          "*, raw_material:raw_materials(name), purchase_order:purchase_orders(po_number, supplier:suppliers(name))",
        )
        .order("created_at", { ascending: false })
        .limit(100);
      if (branchId) q = q.eq("branch_id", branchId);
      if (receiptStatusFilter !== "all") q = q.eq("status", receiptStatusFilter);
      const { data, error } = await q;
      if (error) throw error;
      return data as ReceiptRow[];
    },
  });

  // Fetch stock summary
  const { data: stockSummary = [] } = useQuery({
    queryKey: ["raw_material_stock_summary", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = db
        .from("raw_material_stock")
        .select("*, raw_material:raw_materials(name, unit)")
        .order("quantity", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data as StockSummary[];
    },
  });

  const receivableRequests = useMemo(
    () => requests.filter((r) => availableToOrder(r) > 0),
    [requests],
  );

  const selectedReq = useMemo(
    () => receivableRequests.find((r) => r.id === selectedReqId) ?? null,
    [receivableRequests, selectedReqId],
  );

  const selectedPo = useMemo(
    () => purchaseOrders.find((po) => po.id === selectedPoId) ?? null,
    [purchaseOrders, selectedPoId],
  );

  const reqRemaining = selectedReq ? availableToOrder(selectedReq) : 0;
  const poRemaining = selectedPo ? selectedPo.quantity - selectedPo.received_qty : 0;

  // Create draft receipt
  const receiveMutation = useMutation({
    mutationFn: async (mode: "pr" | "po") => {
      const qty = Number(receiveQty);
      if (!Number.isFinite(qty) || qty <= 0) throw new Error("Enter a valid received quantity.");

      if (mode === "po") {
        if (!selectedPoId) throw new Error("Select a purchase order.");
        if (qty > poRemaining)
          throw new Error(`Cannot receive ${qty}. Only ${poRemaining} remaining.`);
        const { data, error } = await db.rpc("receive_po_goods", {
          p_po_id: selectedPoId,
          p_quantity: qty,
          p_notes: receiveNotes || null,
        });
        if (error) throw error;
        return data;
      } else {
        if (!selectedReqId) throw new Error("Select a purchase request.");
        if (qty > reqRemaining)
          throw new Error(`Cannot receive ${qty}. Only ${reqRemaining} remaining.`);
        const { data, error } = await db.rpc("receive_purchase_goods", {
          p_request_id: selectedReqId,
          p_quantity: qty,
          p_notes: receiveNotes || null,
        });
        if (error) throw error;
        return data;
      }
    },
    onSuccess: (data: unknown, mode) => {
      const r = data as { receipt_number?: string | null } | null;
      toast.success(
        mode === "po"
          ? `Receipt ${r?.receipt_number} created as draft. Upload the supplier bill on the purchase order and use Update Stock.`
          : `Receipt ${r?.receipt_number} created as draft. Confirm to update stock.`,
      );
      setSelectedReqId("");
      setSelectedPoId("");
      setReceiveQty("");
      setReceiveNotes("");
      qc.invalidateQueries({ queryKey: ["raw_material_receipts"] });
      qc.invalidateQueries({ queryKey: ["purchase_requests"] });
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
    },
    onError: (e: unknown) =>
      toast.error((e as { message?: string | undefined })?.message ?? "Failed to create receipt"),
  });

  // Confirm receipt
  const confirmMutation = useMutation({
    mutationFn: async (receiptId: string) => {
      const { data, error } = await db.rpc("confirm_receipt", {
        p_receipt_id: receiptId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: unknown) => {
      const c = data as {
        stock_before?: number | null;
        stock_after?: number | null;
        quantity_received?: number | null;
      } | null;
      toast.success(
        `Receipt confirmed! Stock: ${c?.stock_before} → ${c?.stock_after} (+${c?.quantity_received})`,
      );
      qc.invalidateQueries({ queryKey: ["raw_material_receipts"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock_summary"] });
      qc.invalidateQueries({ queryKey: ["low_stock_materials"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock_bom"] });
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      qc.invalidateQueries({ queryKey: ["purchase_requests"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
    },
    onError: (e: unknown) =>
      toast.error((e as { message?: string | undefined })?.message ?? "Failed to confirm receipt"),
  });

  // Cancel receipt
  const cancelMutation = useMutation({
    mutationFn: async (receiptId: string) => {
      const { data, error } = await db.rpc("cancel_receipt", {
        p_receipt_id: receiptId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Receipt cancelled");
      qc.invalidateQueries({ queryKey: ["raw_material_receipts"] });
    },
    onError: (e: unknown) =>
      toast.error((e as { message?: string | undefined })?.message ?? "Failed to cancel receipt"),
  });

  const currentRemaining = receiveMode === "po" ? poRemaining : reqRemaining;
  const currentMaterialName =
    receiveMode === "po" ? selectedPo?.raw_material?.name : selectedReq?.raw_material?.name;

  const draftCount = receipts.filter((r) => r.status === "draft").length;

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <ArrowDownCircle className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            Goods <span className="text-gradient">Receipt</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">
            Receive materials against Purchase Orders — Draft → Confirm → Stock Update
          </p>
        </div>
      </div>

      {/* Draft Alert */}
      {draftCount > 0 && (
        <div className="mb-6 p-4 rounded-lg bg-yellow-500/10 border border-yellow-200 flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-yellow-600 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-yellow-700">
              {draftCount} receipt(s) pending confirmation
            </p>
            <p className="text-xs text-yellow-600">
              Confirm PR-direct draft receipts below to update raw material stock. For purchase
              order receipts, record the supplier bill and use Update Stock on the PO page.
            </p>
          </div>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-blue-500/10 grid place-items-center">
              <FileText className="h-5 w-5 text-blue-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{purchaseOrders.length}</p>
              <p className="text-xs text-muted-foreground">Ready to Receive</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-yellow-500/10 grid place-items-center">
              <Clock className="h-5 w-5 text-yellow-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{draftCount}</p>
              <p className="text-xs text-muted-foreground">Draft Receipts</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-green-500/10 grid place-items-center">
              <CheckCircle2 className="h-5 w-5 text-green-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">
                {receipts.filter((r) => r.status === "confirmed").length}
              </p>
              <p className="text-xs text-muted-foreground">Confirmed</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-orange-500/10 grid place-items-center">
              <Package className="h-5 w-5 text-orange-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{receivableRequests.length}</p>
              <p className="text-xs text-muted-foreground">Pending PRs</p>
            </div>
          </div>
        </Card>
      </div>

      {/* Receive Form */}
      <Card className="p-5 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold">Create Receipt</h2>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={receiveMode === "po" ? "default" : "outline"}
              onClick={() => {
                setReceiveMode("po");
                setSelectedReqId("");
                setReceiveQty("");
                setReceiveNotes("");
              }}
            >
              <FileText className="h-4 w-4 mr-1" />
              By Purchase Order
            </Button>
            <Button
              size="sm"
              variant={receiveMode === "pr" ? "default" : "outline"}
              onClick={() => {
                setReceiveMode("pr");
                setSelectedPoId("");
                setReceiveQty("");
                setReceiveNotes("");
              }}
            >
              <ShoppingCart className="h-4 w-4 mr-1" />
              By Purchase Request
            </Button>
          </div>
        </div>

        {!isPurchaseOrManager ? (
          <p className="text-sm text-muted-foreground">
            You do not have permission to receive goods.
          </p>
        ) : receiveMode === "po" && purchaseOrders.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No purchase orders are ready to receive. Purchase orders must be marked as Ordered or
            Partially Received.
          </p>
        ) : receiveMode === "pr" && receivableRequests.length === 0 ? (
          <p className="text-sm text-muted-foreground">No purchase requests pending receipt.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="md:col-span-2">
              <Label className="mb-1.5 block">
                {receiveMode === "po" ? "Purchase Order" : "Purchase Request"}
              </Label>
              {receiveMode === "po" ? (
                <Select value={selectedPoId} onValueChange={setSelectedPoId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a purchase order" />
                  </SelectTrigger>
                  <SelectContent>
                    {purchaseOrders.map((po) => {
                      const rem = po.quantity - po.received_qty;
                      return (
                        <SelectItem key={po.id} value={po.id}>
                          {po.po_number} — {po.raw_material?.name ?? "Unknown"} — {rem} {po.unit}{" "}
                          remaining
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              ) : (
                <Select value={selectedReqId} onValueChange={setSelectedReqId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a purchase request" />
                  </SelectTrigger>
                  <SelectContent>
                    {receivableRequests.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.raw_material?.name ?? "Unknown"} — {availableToOrder(r)} {r.unit}{" "}
                        remaining
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div>
              <Label className="mb-1.5 block">
                Receipt Quantity
                {(selectedReq || selectedPo) && (
                  <span className="text-muted-foreground font-normal ml-1">
                    (max {currentRemaining})
                  </span>
                )}
              </Label>
              <Input
                type="number"
                min={1}
                max={currentRemaining}
                value={receiveQty}
                onChange={(e) => setReceiveQty(e.target.value)}
                placeholder={selectedReq || selectedPo ? `1 – ${currentRemaining}` : "Qty"}
                disabled={!selectedReq && !selectedPo}
              />
            </div>
            <div className="flex items-end">
              <Button
                className="w-full gap-1.5"
                disabled={(!selectedReq && !selectedPo) || !receiveQty || receiveMutation.isPending}
                onClick={() => receiveMutation.mutate(receiveMode)}
              >
                {receiveMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowDownCircle className="h-4 w-4" />
                )}
                Create Draft Receipt
              </Button>
            </div>
            {(selectedReq || selectedPo) && (
              <div className="md:col-span-4">
                <Label className="mb-1.5 block">Notes (optional)</Label>
                <Input
                  value={receiveNotes}
                  onChange={(e) => setReceiveNotes(e.target.value)}
                  placeholder="e.g. Delivery note #123"
                />
              </div>
            )}
            {(selectedReq || selectedPo) && (
              <div className="md:col-span-4 flex items-center gap-4 text-sm">
                {receiveMode === "po" && selectedPo && (
                  <>
                    <div>
                      PO: <span className="font-semibold">{selectedPo.po_number}</span>
                    </div>
                    <div>
                      Supplier:{" "}
                      <span className="font-medium">{selectedPo.supplier?.name ?? "—"}</span>
                    </div>
                  </>
                )}
                <div>
                  Material: <span className="font-medium">{currentMaterialName ?? "—"}</span>
                </div>
                <div>
                  Ordered:{" "}
                  <span className="font-semibold">
                    {receiveMode === "po" ? selectedPo?.quantity : selectedReq?.quantity}{" "}
                    {receiveMode === "po" ? selectedPo?.unit : selectedReq?.unit}
                  </span>
                </div>
                <div>
                  Remaining:{" "}
                  <span className="font-semibold text-primary">
                    {currentRemaining} {receiveMode === "po" ? selectedPo?.unit : selectedReq?.unit}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Receipts Ledger */}
      <Card className="p-5 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold">Receipts Ledger</h2>
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-muted-foreground" />
            <Select value={receiptStatusFilter} onValueChange={setReceiptStatusFilter}>
              <SelectTrigger className="w-[140px]">
                <SelectValue placeholder="Filter" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="confirmed">Confirmed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {loadingReceipts ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Receipt #</TableHead>
                  <TableHead>PO Number</TableHead>
                  <TableHead>Material</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Status</TableHead>
                  {isPurchaseOrManager && <TableHead className="text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {receipts.map((r) => {
                  const st = RECEIPT_STATUS_CONFIG[r.status] ?? RECEIPT_STATUS_CONFIG.draft;
                  const StatusIcon = st.icon;
                  return (
                    <TableRow
                      key={r.id}
                      className={r.status === "cancelled" ? "opacity-50 line-through" : ""}
                    >
                      <TableCell className="font-mono text-sm font-medium">
                        {r.receipt_number ?? "—"}
                      </TableCell>
                      <TableCell className="font-mono text-sm">
                        {r.purchase_order?.po_number ?? "—"}
                      </TableCell>
                      <TableCell className="font-medium">
                        {r.raw_material?.name ?? "Unknown"}
                      </TableCell>
                      <TableCell>{r.purchase_order?.supplier?.name ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        +{r.quantity_received}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {new Date(r.created_at).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={st.color}>
                          <StatusIcon className="h-3 w-3 mr-1" />
                          {st.label}
                        </Badge>
                      </TableCell>
                      {isPurchaseOrManager && (
                        <TableCell className="text-right">
                          {r.status === "draft" && (
                            <div className="flex items-center justify-end gap-1">
                              {r.purchase_order_id ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs gap-1"
                                  onClick={() =>
                                    navigate(`/purchase-orders/${r.purchase_order_id}`)
                                  }
                                >
                                  <FileText className="h-3 w-3" />
                                  Bill &amp; Update Stock
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  className="h-7 text-xs gap-1 bg-green-600 hover:bg-green-700"
                                  disabled={confirmMutation.isPending}
                                  onClick={() => confirmMutation.mutate(r.id)}
                                >
                                  {confirmMutation.isPending ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-3 w-3" />
                                  )}
                                  Confirm
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs text-red-500"
                                disabled={cancelMutation.isPending}
                                onClick={() => cancelMutation.mutate(r.id)}
                              >
                                <XCircle className="h-3 w-3 mr-1" />
                                Cancel
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
                {receipts.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={isPurchaseOrManager ? 8 : 7}
                      className="text-center py-8 text-muted-foreground"
                    >
                      No receipts found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {/* Active Purchase Orders */}
      {purchaseOrders.length > 0 && (
        <Card className="p-5 mb-6">
          <h2 className="text-base font-semibold mb-4">Active Purchase Orders</h2>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>PO Number</TableHead>
                  <TableHead>Material</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead className="text-right">Ordered</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {purchaseOrders.map((po) => {
                  const rem = po.quantity - po.received_qty;
                  return (
                    <TableRow key={po.id}>
                      <TableCell className="font-mono font-medium">{po.po_number}</TableCell>
                      <TableCell className="font-medium">
                        {po.raw_material?.name ?? "Unknown"}
                      </TableCell>
                      <TableCell>{po.supplier?.name ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {po.quantity} {po.unit}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {po.received_qty} {po.unit}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span
                          className={rem > 0 ? "font-semibold text-orange-600" : "text-emerald-600"}
                        >
                          {rem} {po.unit}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={
                            po.status === "fully_received"
                              ? "bg-green-500/10 text-green-600 border-green-200"
                              : po.status === "partially_received"
                                ? "bg-orange-500/10 text-orange-600 border-orange-200"
                                : "bg-blue-500/10 text-blue-600 border-blue-200"
                          }
                        >
                          {po.status === "fully_received"
                            ? "Fully Received"
                            : po.status === "partially_received"
                              ? "Partially Received"
                              : "Ordered"}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}
    </AppShell>
  );
}
