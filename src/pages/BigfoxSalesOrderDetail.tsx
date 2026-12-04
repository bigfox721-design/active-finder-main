import { useMemo, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useIncomingCustomers, useIncomingProducts, useIncomingSubProducts } from "@/hooks/useIncomingProductionOrders";
import {
  useBigfoxSalesOrder,
  useBigfoxSalesOrderLines,
  useBigfoxSalesOrderDocuments,
  useBigfoxSalesOrderInvoiceLinks,
  useBigfoxSalesOrderAudit,
  useUpdateBigfoxSalesOrder,
  useConfirmBigfoxSalesOrder,
  useCancelBigfoxSalesOrder,
  useRequestBigfoxSalesOrderCancellation,
  useRecordBigfoxSoInvoice,
  useCancelBigfoxSoInvoice,
  useCreateBigfoxSalesOrderRevision,
  useRegisterBigfoxSoDocument,
  uploadBigfoxSoPdf,
  useBigfoxSignedUrl,
} from "@/hooks/useBigfoxSalesOrders";
import { BigfoxSalesOrderPdfViewer } from "@/components/BigfoxSalesOrderPdfViewer";
import { statusClass as bfStatusClass } from "@/lib/bigfox-sales-order";
import { remainingRequirement, lineTotals } from "@/lib/bigfox-sales-order";
import { Loader2, ArrowLeft, Save, CheckCircle2, XCircle, Plus, Trash2, Upload, FileText } from "lucide-react";

const dateOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

type EditableLine = {
  key: string;
  id?: string;
  line_no: number;
  product_id: string;
  sub_product_id: string;
  original_requested_qty: number;
  ordered_qty: number;
  unit_price: number;
  tax_rate: number;
  unmatched_code: string;
  unmatched_name: string;
};

export default function BigfoxSalesOrderDetailPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params.orderId ?? null;
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();
  const isAccounts = role?.role === "accounts";
  const canManage = role?.role === "accounts" || role?.role === "manager";
  const canConfirm = role?.role === "manager";

  const orderQuery = useBigfoxSalesOrder(orderId);
  const order = orderQuery.data ?? null;
  const linesQuery = useBigfoxSalesOrderLines(orderId);
  const lines = linesQuery.data ?? [];
  const docsQuery = useBigfoxSalesOrderDocuments(orderId);
  const docs = docsQuery.data ?? [];
  const linksQuery = useBigfoxSalesOrderInvoiceLinks(orderId);
  const links = linksQuery.data ?? [];
  const auditQuery = useBigfoxSalesOrderAudit(orderId);
  const audit = auditQuery.data ?? [];

  const { data: customers = [] } = useIncomingCustomers(order?.branch_id ?? authoritativeBranchId);
  const { data: products = [] } = useIncomingProducts(order?.branch_id ?? authoritativeBranchId);
  const { data: subProducts = [] } = useIncomingSubProducts();

  const updateMutation = useUpdateBigfoxSalesOrder();
  const confirmMutation = useConfirmBigfoxSalesOrder();
  const cancelMutation = useCancelBigfoxSalesOrder();
  const requestCancellationMutation = useRequestBigfoxSalesOrderCancellation();
  const revisionMutation = useCreateBigfoxSalesOrderRevision();
  const recordInvoiceMutation = useRecordBigfoxSoInvoice();
  const cancelInvoiceMutation = useCancelBigfoxSoInvoice();
  const registerMutation = useRegisterBigfoxSoDocument();

  const [header, setHeader] = useState({
    customer_name: order?.customer_name ?? "",
    customer_gstin: order?.customer_gstin ?? "",
    so_number: order?.so_number ?? "",
    order_date: order?.order_date ?? "",
    notes: order?.notes ?? "",
  });
  const [editableLines, setEditableLines] = useState<EditableLine[]>([]);
  const [headerInitialized, setHeaderInitialized] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelMode, setCancelMode] = useState<"cancel" | "request">("cancel");
  const [cancelReason, setCancelReason] = useState("");
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceLineId, setInvoiceLineId] = useState<string | null>(null);
  const [invoiceQty, setInvoiceQty] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [uploadBusy, setUploadBusy] = useState(false);

  if (!headerInitialized && order) {
    setHeader({
      customer_name: order.customer_name ?? "",
      customer_gstin: order.customer_gstin ?? "",
      so_number: order.so_number ?? "",
      order_date: order.order_date ?? "",
      notes: order.notes ?? "",
    });
    setHeaderInitialized(true);
  }
  if (lines.length > 0 && editableLines.length === 0) {
    setEditableLines(
      lines.map((l) => ({
        key: l.id,
        id: l.id,
        line_no: l.line_no,
        product_id: l.product_id ?? "",
        sub_product_id: l.sub_product_id ?? "",
        original_requested_qty: l.original_requested_qty ?? 0,
        ordered_qty: l.ordered_qty,
        unit_price: Number(l.unit_price ?? 0),
        tax_rate: Number(l.tax_rate ?? 0),
        unmatched_code: l.unmatched_code ?? "",
        unmatched_name: l.unmatched_name ?? "",
      })),
    );
  }

  const invoicedByLine = useMemo(() => {
    const map = new Map<string, number>();
    links
      .filter((l) => l.status === "active")
      .forEach((l) => {
        map.set(l.sales_order_line_id, (map.get(l.sales_order_line_id) ?? 0) + l.invoiced_qty);
      });
    return map;
  }, [links]);

  if (roleLoading || authoritativeLoading || orderQuery.isLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (orderQuery.error) {
    return (
      <AppShell>
        <Card className="glass border-destructive/40">
          <CardContent className="p-6 text-sm text-destructive">
            Could not load this Sales Order. {(orderQuery.error as Error).message}
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (!authoritativeBranchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/bigfox-sales-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Sales Orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">No active branch selected</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Select a branch on the Main Dashboard to open its Sales Orders.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (order && order.branch_id !== authoritativeBranchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/bigfox-sales-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Sales Orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">This Sales Order belongs to a different branch</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Switch to that branch on the Main Dashboard to open it. Branch pages never show
                records from all branches.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (!order) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/bigfox-sales-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Sales Orders
          </Button>
          <Card className="glass">
            <CardContent className="p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">Sales Order not found or not available to your role.</p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  const isDraft = order.status === "draft";
  const isConfirmed = order.status === "confirmed";
  const isCancelled = order.status === "cancelled";
  const canEdit = canManage && isDraft && order.is_current;
  const hasPendingCancellation = !!order.cancellation_requested_at;
  const canUpload = canManage && order.is_current && (isDraft || isConfirmed);
  const canRecordInvoice = canManage && isConfirmed && order.is_current;
  const canCancel = order.is_current && !isCancelled && ((isDraft && canManage) || (isConfirmed && canConfirm));
  const canRequestCancellation =
    order.is_current && isConfirmed && isAccounts && !hasPendingCancellation;

  const handleSave = async () => {
    if (!order) return;
    const linesPayload = editableLines.map((l) => {
      const { subtotal, total } = lineTotals(l.ordered_qty, l.unit_price, l.tax_rate);
      return {
        line_no: l.line_no,
        product_id: l.product_id || null,
        sub_product_id: l.sub_product_id || null,
        unmatched_code: l.unmatched_code || null,
        unmatched_name: l.unmatched_name || null,
        original_requested_qty: l.original_requested_qty,
        ordered_qty: l.ordered_qty,
        unit_price: l.unit_price,
        tax_rate: l.tax_rate,
        line_subtotal: subtotal,
        line_total: total,
      };
    });
    const subtotal = linesPayload.reduce((s, l) => s + l.line_subtotal, 0);
    const taxTotal = linesPayload.reduce((s, l) => s + (l.line_total - l.line_subtotal), 0);
    const grandTotal = linesPayload.reduce((s, l) => s + l.line_total, 0);
    try {
      await updateMutation.mutateAsync({
        orderId: order.id,
        header: {
          customer_name: header.customer_name || null,
          customer_gstin: header.customer_gstin || null,
          so_number: header.so_number,
          order_date: header.order_date,
          notes: header.notes || null,
          subtotal,
          tax_total: taxTotal,
          grand_total: grandTotal,
        },
        lines: linesPayload,
      });
      toast.success("Sales Order saved");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not save");
    }
  };

  const handleConfirm = async () => {
    if (!order) return;
    if (editableLines.some((l) => !l.product_id && !l.unmatched_name)) {
      // allow unmatched by code? block if no product mapping
    }
    if (editableLines.some((l) => !l.product_id)) {
      toast.error("All product lines must be mapped to a product before confirmation");
      return;
    }
    try {
      await confirmMutation.mutateAsync(order.id);
      toast.success("Sales Order confirmed");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not confirm");
    }
  };

  const handleCancel = async () => {
    if (!order) return;
    if (!cancelReason.trim()) {
      toast.error("Cancel reason is required");
      return;
    }
    try {
      if (cancelMode === "request") {
        await requestCancellationMutation.mutateAsync({ orderId: order.id, reason: cancelReason.trim() });
        toast.success("Cancellation requested");
      } else {
        await cancelMutation.mutateAsync({ orderId: order.id, reason: cancelReason.trim() });
        toast.success("Sales Order cancelled");
      }
      setCancelOpen(false);
      setCancelReason("");
    } catch (e: any) {
      toast.error(e?.message ?? (cancelMode === "request" ? "Could not request cancellation" : "Could not cancel"));
    }
  };

  const handleRevision = async () => {
    if (!order) return;
    try {
      const result: any = await revisionMutation.mutateAsync(order.id);
      toast.success("Revision created");
      if (result?.sales_order_id) navigate(`/bigfox-sales-orders/${result.sales_order_id}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not create revision");
    }
  };

  const handleRecordInvoice = async () => {
    if (!invoiceLineId) return;
    const qty = Number(invoiceQty);
    if (!qty || qty <= 0) {
      toast.error("Quantity must be greater than 0");
      return;
    }
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      await recordInvoiceMutation.mutateAsync({
        lineId: invoiceLineId,
        qty,
        invoiceNumber: invoiceNumber.trim() || null,
        idempotencyKey,
      });
      setInvoiceOpen(false);
      setInvoiceQty("");
      setInvoiceNumber("");
      setInvoiceLineId(null);
      toast.success("Invoice quantity recorded");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not record invoice");
    }
  };

  const handleUpload = async (f: File) => {
    if (!order) return;
    setUploadBusy(true);
    try {
      const uploaded = await uploadBigfoxSoPdf(order.branch_id, order.id, f);
      await registerMutation.mutateAsync({
        orderId: order.id,
        branchId: order.branch_id,
        path: uploaded.path,
        fileName: uploaded.fileName,
        sha256: uploaded.sha256,
        size: uploaded.size,
      });
      toast.success("PDF uploaded");
    } catch (e: any) {
      toast.error(e?.message ?? "Upload failed");
    } finally {
      setUploadBusy(false);
      setUploadFile(null);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };

  const customerName = order.customer_name || "Unmatched customer";

  const addLine = () => {
    setEditableLines((prev) => {
      const nextNo = prev.length ? Math.max(...prev.map((l) => l.line_no)) + 1 : 1;
      return [
        ...prev,
        {
          key: `new-${Date.now()}`,
          line_no: nextNo,
          product_id: "",
          sub_product_id: "",
          original_requested_qty: 0,
          ordered_qty: 1,
          unit_price: 0,
          tax_rate: 0,
          unmatched_code: "",
          unmatched_name: "",
        },
      ];
    });
  };

  const removeLine = (key: string) => {
    setEditableLines((prev) => prev.filter((l) => l.key !== key));
  };

  const updateLine = (key: string, patch: Partial<EditableLine>) => {
    setEditableLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <Button variant="ghost" size="sm" className="-ml-2 mb-1" onClick={() => navigate("/bigfox-sales-orders")}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Sales Orders
            </Button>
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>
              {order.so_number ? `SO ${order.so_number}` : "Sales Order"}
            </PageTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="outline" className={bfStatusClass(order.status)}>
                {order.status}
              </Badge>
              <span>{customerName}</span>
              <span>·</span>
              <span>Version date {dateOnly(order.order_date)}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <Button variant="outline" onClick={() => void handleSave()} disabled={updateMutation.isPending}>
                {updateMutation.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}
                Save draft
              </Button>
            )}
            {canConfirm && isDraft && order.is_current && (
              <Button onClick={() => void handleConfirm()} disabled={confirmMutation.isPending}>
                {confirmMutation.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-4 w-4" />}
                Confirm
              </Button>
            )}
            {canConfirm && isConfirmed && order.is_current && (
              <Button variant="outline" onClick={() => void handleRevision()} disabled={revisionMutation.isPending}>
                {revisionMutation.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileText className="mr-1.5 h-4 w-4" />}
                Create revision
              </Button>
            )}
            {canCancel && (
              <Button
                variant="destructive"
                onClick={() => {
                  setCancelMode("cancel");
                  setCancelReason("");
                  setCancelOpen(true);
                }}
              >
                <XCircle className="mr-1.5 h-4 w-4" />
                Cancel
              </Button>
            )}
            {canRequestCancellation && (
              <Button
                variant="outline"
                onClick={() => {
                  setCancelMode("request");
                  setCancelReason("");
                  setCancelOpen(true);
                }}
              >
                <XCircle className="mr-1.5 h-4 w-4" />
                Request cancellation
              </Button>
            )}
          </div>
        </div>

        {!order.is_current && (
          <Card className="glass border-muted-foreground/40">
            <CardContent className="p-4 text-sm">
              <div className="font-medium">Superseded revision</div>
              <div className="text-muted-foreground">
                A newer confirmed revision replaced this order. It is read-only; invoice and audit history are preserved.
              </div>
            </CardContent>
          </Card>
        )}

        {hasPendingCancellation && !isCancelled && (
          <Card className="glass border-amber-500/40">
            <CardContent className="p-4 text-sm">
              <div className="font-medium">Cancellation requested</div>
              <div className="text-muted-foreground">
                {order.cancellation_request_reason || "No reason provided"} · awaiting manager action.
              </div>
            </CardContent>
          </Card>
        )}

        <Card className="glass">
          <CardHeader>
            <CardTitle className="text-base">Header</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            <div>
              <Label>Customer name</Label>
              <Input
                value={header.customer_name}
                onChange={(e) => setHeader((h) => ({ ...h, customer_name: e.target.value }))}
                disabled={!canEdit}
              />
            </div>
            <div>
              <Label>Customer GSTIN</Label>
              <Input
                value={header.customer_gstin}
                onChange={(e) => setHeader((h) => ({ ...h, customer_gstin: e.target.value }))}
                disabled={!canEdit}
              />
            </div>
            <div>
              <Label>Sales Order number</Label>
              <Input
                value={header.so_number}
                onChange={(e) => setHeader((h) => ({ ...h, so_number: e.target.value }))}
                disabled={!canEdit}
              />
            </div>
            <div>
              <Label>Order date</Label>
              <Input
                type="date"
                value={header.order_date}
                onChange={(e) => setHeader((h) => ({ ...h, order_date: e.target.value }))}
                disabled={!canEdit}
              />
            </div>
            <div className="md:col-span-2">
              <Label>Notes</Label>
              <Textarea
                value={header.notes}
                onChange={(e) => setHeader((h) => ({ ...h, notes: e.target.value }))}
                disabled={!canEdit}
              />
            </div>
          </CardContent>
        </Card>

        <Card className="glass">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Product lines</CardTitle>
            {canEdit && (
              <Button variant="outline" size="sm" onClick={addLine}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add line
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {editableLines.length === 0 && lines.length === 0 ? (
              <p className="py-4 text-sm text-muted-foreground">No lines yet. Add a product line.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border/60">
                      <th className="px-2 py-2 text-left">Product</th>
                      <th className="px-2 py-2 text-left">Sub-product</th>
                      <th className="px-2 py-2 text-right">Orig. requested</th>
                      <th className="px-2 py-2 text-right">Ordered</th>
                      <th className="px-2 py-2 text-right">Invoiced</th>
                      <th className="px-2 py-2 text-right">Remaining</th>
                      <th className="px-2 py-2 text-right">Unit price</th>
                      <th className="px-2 py-2 text-right">Tax %</th>
                      <th className="px-2 py-2 text-right">Total</th>
                      <th className="px-2 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(canEdit ? editableLines : lines.map((l) => ({
                      key: l.id,
                      id: l.id,
                      line_no: l.line_no,
                      product_id: l.product_id ?? "",
                      sub_product_id: l.sub_product_id ?? "",
                      original_requested_qty: l.original_requested_qty,
                      ordered_qty: l.ordered_qty,
                      unit_price: Number(l.unit_price),
                      tax_rate: Number(l.tax_rate),
                      unmatched_code: l.unmatched_code ?? "",
                      unmatched_name: l.unmatched_name ?? "",
                    }))).map((l: any) => {
                      const invoiced = invoicedByLine.get(l.key) ?? invoicedByLine.get(l.id) ?? 0;
                      const rem = remainingRequirement(l.ordered_qty, invoiced);
                      const { total } = lineTotals(l.ordered_qty, l.unit_price, l.tax_rate);
                      return (
                        <tr key={l.key} className="border-b border-border/40">
                          <td className="px-2 py-2">
                            {canEdit ? (
                              <Select
                                value={l.product_id || "none"}
                                onValueChange={(v) => updateLine(l.key, { product_id: v === "none" ? "" : v })}
                              >
                                <SelectTrigger className="h-8 w-44">
                                  <SelectValue placeholder="Select product" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none">Unmatched</SelectItem>
                                  {products.map((p: any) => (
                                    <SelectItem key={p.id} value={p.id}>
                                      {p.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              products.find((p: any) => p.id === l.product_id)?.name ||
                              l.unmatched_name ||
                              l.unmatched_code ||
                              "—"
                            )}
                          </td>
                          <td className="px-2 py-2">
                            {canEdit ? (
                              <Select
                                value={l.sub_product_id || "none"}
                                onValueChange={(v) => updateLine(l.key, { sub_product_id: v === "none" ? "" : v })}
                              >
                                <SelectTrigger className="h-8 w-36">
                                  <SelectValue placeholder="Sub-product" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none">None</SelectItem>
                                  {subProducts
                                    .filter((s: any) => !l.product_id || s.product_id === l.product_id)
                                    .map((s: any) => (
                                      <SelectItem key={s.id} value={s.id}>
                                        {s.name}
                                      </SelectItem>
                                    ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              subProducts.find((s: any) => s.id === l.sub_product_id)?.name || "—"
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">
                            {canEdit ? (
                              <Input
                                type="number"
                                className="h-8 w-20 text-right"
                                value={l.original_requested_qty}
                                onChange={(e) => updateLine(l.key, { original_requested_qty: Number(e.target.value) })}
                              />
                            ) : (
                              l.original_requested_qty
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">
                            {canEdit ? (
                              <Input
                                type="number"
                                className="h-8 w-20 text-right"
                                value={l.ordered_qty}
                                onChange={(e) => updateLine(l.key, { ordered_qty: Number(e.target.value) })}
                              />
                            ) : (
                              l.ordered_qty
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">{invoiced}</td>
                          <td className="px-2 py-2 text-right font-medium">{rem}</td>
                          <td className="px-2 py-2 text-right">
                            {canEdit ? (
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 w-20 text-right"
                                value={l.unit_price}
                                onChange={(e) => updateLine(l.key, { unit_price: Number(e.target.value) })}
                              />
                            ) : (
                              Number(l.unit_price).toFixed(2)
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">
                            {canEdit ? (
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 w-16 text-right"
                                value={l.tax_rate}
                                onChange={(e) => updateLine(l.key, { tax_rate: Number(e.target.value) })}
                              />
                            ) : (
                              l.tax_rate
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">{total.toFixed(2)}</td>
                          <td className="px-2 py-2 text-right">
                            {canEdit && (
                              <Button variant="ghost" size="sm" onClick={() => removeLine(l.key)}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {canRecordInvoice && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setInvoiceLineId(l.id ?? l.key);
                                  setInvoiceOpen(true);
                                }}
                              >
                                Record invoiced quantity (link)
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <BigfoxSalesOrderPdfViewer
            documents={docs}
            title="BIGFOX Sales Order PDF"
            emptyMessage="No PDF is attached to this Sales Order yet."
            documentsLoading={docsQuery.isLoading}
            documentsError={docsQuery.error ? (docsQuery.error as Error).message : null}
          />
          <Card className="glass">
            <CardHeader>
              <CardTitle className="text-base">Invoice links / remaining</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {links.length === 0 ? (
                <p className="text-sm text-muted-foreground">No invoice quantities recorded yet.</p>
              ) : (
                links.map((lk) => (
                  <div key={lk.id} className="flex items-center justify-between rounded border border-border/60 px-3 py-2 text-xs">
                    <div>
                      <div className="font-medium">{lk.invoice_number || "Invoice"}</div>
                      <div className="text-muted-foreground">
                        Qty {lk.invoiced_qty} · {lk.status}
                      </div>
                    </div>
                    {lk.status === "active" && canManage && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          const reason = window.prompt("Cancel reason") || "";
                          if (!reason) return;
                          try {
                            await cancelInvoiceMutation.mutateAsync({ linkId: lk.id, reason });
                            toast.success("Invoice link cancelled");
                          } catch (e: any) {
                            toast.error(e?.message ?? "Could not cancel");
                          }
                        }}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="glass">
          <CardHeader>
            <CardTitle className="text-base">Audit history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {audit.length === 0 ? (
              <p className="text-sm text-muted-foreground">No audit events.</p>
            ) : (
              audit.map((a) => (
                <div key={a.id} className="rounded border border-border/60 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{a.action}</span>
                    <span className="text-muted-foreground">{dateOnly(a.created_at)}</span>
                  </div>
                  {a.reason && <div className="text-muted-foreground">Reason: {a.reason}</div>}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="glass">
          <CardHeader>
            <CardTitle className="text-base">Upload / replace PDF</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <Input
              ref={uploadRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
              disabled={uploadBusy || !canUpload}
            />
            <Button
              onClick={() => uploadFile && void handleUpload(uploadFile)}
              disabled={!uploadFile || uploadBusy || !canUpload}
            >
              {uploadBusy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}
              Upload PDF
            </Button>
            {!canUpload && (
              <p className="text-xs text-muted-foreground">
                PDFs can be attached to current draft or confirmed orders. Cancelled and superseded orders are read-only.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={cancelOpen}
        onOpenChange={(next) => {
          setCancelOpen(next);
          if (!next) setCancelReason("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{cancelMode === "request" ? "Request cancellation" : "Cancel Sales Order"}</DialogTitle>
            <DialogDescription>
              {cancelMode === "request"
                ? "Send a cancellation request to the manager. The order stays confirmed until a manager executes the cancellation."
                : "Provide a reason. This cannot be undone. Invoice links and audit history are preserved."}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={cancelReason}
            placeholder="Reason"
            onChange={(e) => setCancelReason(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              Back
            </Button>
            <Button
              variant={cancelMode === "request" ? "default" : "destructive"}
              onClick={() => void handleCancel()}
              disabled={cancelMutation.isPending || requestCancellationMutation.isPending}
            >
              {cancelMode === "request" ? "Request cancellation" : "Cancel order"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={invoiceOpen} onOpenChange={setInvoiceOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record invoiced quantity (link)</DialogTitle>
            <DialogDescription>
              This records an invoice quantity reference only. It does not generate a tax invoice,
              dispatch goods or deduct physical stock. The remaining customer requirement is reduced
              by this quantity.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Quantity</Label>
              <Input type="number" value={invoiceQty} onChange={(e) => setInvoiceQty(e.target.value)} />
            </div>
            <div>
              <Label>Invoice number (optional)</Label>
              <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInvoiceOpen(false)}>
              Back
            </Button>
            <Button onClick={() => void handleRecordInvoice()}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
