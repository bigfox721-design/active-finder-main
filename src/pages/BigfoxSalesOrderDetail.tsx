import { useMemo, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { Link, useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  FileText,
  FolderOpen,
  History,
  Loader2,
  Package,
  PackageCheck,
  PackageOpen,
  Pencil,
  Plus,
  Receipt,
  Save,
  Trash2,
  Truck,
  Wand2,
} from "lucide-react";

import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { BigfoxSalesOrderPdfViewer } from "@/components/BigfoxSalesOrderPdfViewer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { useBranch } from "@/hooks/useBranch";
import { useProducts } from "@/hooks/useProduction";
import { useRole } from "@/hooks/useRole";
import {
  useBigfoxSalesOrder,
  useBigfoxSalesOrderAudit,
  useBigfoxSalesOrderDocuments,
  useBigfoxSalesOrderInvoiceLinks,
  useBigfoxSalesOrderLines,
  useReopenBigfoxSalesOrder,
  useSetBigfoxSalesOrderPoReference,
  useUpdateBigfoxSalesOrder,
  useCancelBigfoxSalesOrder,
} from "@/hooks/useBigfoxSalesOrders";
import { useBigfoxOrderInvoices, useBigfoxOrderReceipts } from "@/hooks/useBigfoxInvoices";
import {
  parsedLinesToRpcLines,
  totalsFromRpcLines,
  type BigfoxParsedLine,
} from "@/lib/bigfox-sales-order-pdf";
import { statusClass, type BigfoxSalesOrderStatus } from "@/lib/bigfox-sales-order";

const statusText: Record<BigfoxSalesOrderStatus, string> = {
  draft: "Draft",
  confirmed: "Confirmed",
  sent: "Sent",
  partially_dispatched: "Partially Dispatched",
  dispatched: "Dispatched",
  triplicate_pending: "Triplicate Pending",
  triplicate_received: "Triplicate Received",
  partially_delivered: "Partially Delivered",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const formatInr = (value: number | string | null | undefined) => {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return "—";
  return amount.toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  });
};

const formatDate = (value: string | null | undefined) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="glass">
      <CardContent className="space-y-1 p-4">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="text-lg font-semibold text-foreground">{value}</p>
      </CardContent>
    </Card>
  );
}

function NavCard({
  title,
  description,
  icon,
  onClick,
}: {
  title: string;
  description: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-start gap-3 rounded-xl border border-border/60 bg-card/60 p-4 text-left transition hover:border-primary/50 hover:bg-primary/5"
    >
      <span className="mt-0.5 text-primary">{icon}</span>
      <span className="flex-1">
        <span className="flex items-center gap-1 text-sm font-semibold text-foreground">
          {title}
          <ArrowRight className="h-3.5 w-3.5 opacity-0 transition group-hover:opacity-100" />
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}

type EditableLine = {
  key: string;
  productId: string;
  code: string;
  name: string;
  qty: string;
  unitPrice: string;
  taxRate: string;
};

type BigfoxRpcLinePayload = {
  line_no: number;
  product_id: string | null;
  sub_product_id: null;
  unmatched_code: string | null;
  unmatched_name: string | null;
  original_requested_qty: number;
  ordered_qty: number;
  unit_price: number;
  tax_rate: number;
  line_subtotal: number;
  line_total: number;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

const newRowKey = () => `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const emptyEditableLine = (): EditableLine => ({
  key: newRowKey(),
  productId: "",
  code: "",
  name: "",
  qty: "1",
  unitPrice: "0",
  taxRate: "0",
});

function editableRowsToRpcLines(rows: EditableLine[]): {
  lines: BigfoxRpcLinePayload[];
  error: string | null;
} {
  const lines: BigfoxRpcLinePayload[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const code = row.code.trim();
    const name = row.name.trim();
    const qty = Math.round(Number(row.qty));
    const unitPrice = Number(row.unitPrice);
    const taxRate = Number(row.taxRate);

    if (!code && !name) {
      const untouched =
        (!row.qty.trim() || Math.round(Number(row.qty)) === 1) &&
        (!row.unitPrice.trim() || Number(row.unitPrice) === 0) &&
        (!row.taxRate.trim() || Number(row.taxRate) === 0);
      if (untouched) continue;
      return { lines: [], error: `Row ${index + 1}: enter an item code or description.` };
    }
    if (!Number.isFinite(qty) || qty < 1) {
      return {
        lines: [],
        error: `Row ${index + 1}: quantity must be a whole number of at least 1.`,
      };
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return { lines: [], error: `Row ${index + 1}: rate must be zero or more.` };
    }
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      return { lines: [], error: `Row ${index + 1}: tax % must be between 0 and 100.` };
    }

    const lineSubtotal = round2(qty * unitPrice);
    const lineTotal = round2(lineSubtotal + lineSubtotal * (taxRate / 100));
    lines.push({
      line_no: lines.length + 1,
      product_id: row.productId || null,
      sub_product_id: null,
      unmatched_code: code || null,
      unmatched_name: name || code,
      original_requested_qty: qty,
      ordered_qty: qty,
      unit_price: round2(unitPrice),
      tax_rate: round2(taxRate),
      line_subtotal: lineSubtotal,
      line_total: lineTotal,
    });
  }
  return { lines, error: null };
}

export default function BigfoxSalesOrderDetail() {
  // IMPORTANT: this router version's useParams() requires an options object
  // (`useParams()` with no args reads `opts.from` off undefined and throws
  // "Cannot read properties of undefined (reading 'from')").
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();
  const { authoritativeLoading } = useBranch();
  const { role } = useRole();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const linesQuery = useBigfoxSalesOrderLines(orderId);
  const docsQuery = useBigfoxSalesOrderDocuments(orderId);
  const invoiceLinksQuery = useBigfoxSalesOrderInvoiceLinks(orderId);
  const auditQuery = useBigfoxSalesOrderAudit(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);
  const poReferenceMutation = useSetBigfoxSalesOrderPoReference();
  const reopenMutation = useReopenBigfoxSalesOrder();
  const cancelMutation = useCancelBigfoxSalesOrder();
  const productsQuery = useProducts();
  const updateMutation = useUpdateBigfoxSalesOrder();
  const [backfilling, setBackfilling] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [poDialogOpen, setPoDialogOpen] = useState(false);
  const [poReferenceDraft, setPoReferenceDraft] = useState("");
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [draftRows, setDraftRows] = useState<EditableLine[]>([]);
  const [savingLines, setSavingLines] = useState(false);

  const order = orderQuery.data ?? null;
  const lines = useMemo(() => linesQuery.data ?? [], [linesQuery.data]);
  const documents = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const invoiceLinks = useMemo(() => invoiceLinksQuery.data ?? [], [invoiceLinksQuery.data]);
  const audit = useMemo(() => auditQuery.data ?? [], [auditQuery.data]);
  const products = useMemo(() => productsQuery.data ?? [], [productsQuery.data]);

  const activeLinks = useMemo(
    () => invoiceLinks.filter((link) => link.status === "active"),
    [invoiceLinks],
  );

  const activeInvoices = useMemo(
    () => (invoicesQuery.data ?? []).filter((invoice) => invoice.status === "active"),
    [invoicesQuery.data],
  );
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);
  const receivedInvoiceIds = useMemo(
    () => new Set(receipts.map((receipt) => receipt.invoice_id)),
    [receipts],
  );
  const pendingTriplicates = useMemo(
    () => activeInvoices.filter((invoice) => !receivedInvoiceIds.has(invoice.id)),
    [activeInvoices, receivedInvoiceIds],
  );
  const triplicatesComplete = activeInvoices.length > 0 && pendingTriplicates.length === 0;
  const canEditPoReference =
    (role?.role === "accounts" || role?.role === "manager") && order?.status !== "cancelled";

  const invoicedByLine = useMemo(() => {
    const map = new Map<string, number>();
    for (const link of activeLinks) {
      const current = map.get(link.sales_order_line_id) ?? 0;
      map.set(link.sales_order_line_id, current + Number(link.invoiced_qty || 0));
    }
    return map;
  }, [activeLinks]);

  const totalOrdered = useMemo(
    () => lines.reduce((sum, line) => sum + Number(line.ordered_qty || 0), 0),
    [lines],
  );
  const totalInvoiced = useMemo(
    () => activeLinks.reduce((sum, link) => sum + Number(link.invoiced_qty || 0), 0),
    [activeLinks],
  );
  const totalRemaining = Math.max(totalOrdered - totalInvoiced, 0);

  // Older drafts were saved before extracted lines were persisted (the create
  // flow passed `lines: []`). The original parse is still stored on the order,
  // so surface a one-click recovery instead of forcing a re-upload.
  const extractedLines = useMemo<BigfoxParsedLine[]>(() => {
    const payload = order?.extracted_payload as { parsed?: { lines?: unknown } } | null | undefined;
    const raw = payload?.parsed?.lines;
    return Array.isArray(raw) ? (raw as BigfoxParsedLine[]) : [];
  }, [order]);

  const extractedRpcLines = useMemo(() => parsedLinesToRpcLines(extractedLines), [extractedLines]);

  const scannedPdf = Boolean(
    (order?.extracted_payload as { scanned_likely?: unknown } | null | undefined)?.scanned_likely,
  );

  const canBackfillLines =
    !linesQuery.isLoading &&
    lines.length === 0 &&
    order?.status === "draft" &&
    extractedRpcLines.length > 0;

  const handleBackfillLines = async () => {
    if (!order) return;
    if (extractedRpcLines.length === 0) {
      toast.error("No usable line items were found in the stored PDF extraction.");
      return;
    }
    setBackfilling(true);
    try {
      await updateMutation.mutateAsync({
        orderId: order.id,
        header: totalsFromRpcLines(extractedRpcLines),
        lines: extractedRpcLines,
      });
      toast.success(
        `Added ${extractedRpcLines.length} line${extractedRpcLines.length === 1 ? "" : "s"} from the stored PDF extraction`,
      );
    } catch (e) {
      toast.error(
        `Could not add the extracted lines: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setBackfilling(false);
    }
  };

  const canEditLines =
    !!order && order.status === "draft" && (role?.role === "accounts" || role?.role === "manager");

  const draftPreview = useMemo(() => {
    let subtotal = 0;
    let grand = 0;
    for (const row of draftRows) {
      const qty = Math.round(Number(row.qty));
      const price = Number(row.unitPrice);
      const tax = Number(row.taxRate);
      if (!Number.isFinite(qty) || qty < 1) continue;
      if (!Number.isFinite(price) || price < 0) continue;
      const sub = round2(qty * price);
      subtotal += sub;
      grand += sub * (1 + (Number.isFinite(tax) && tax > 0 ? tax : 0) / 100);
    }
    const roundedSubtotal = round2(subtotal);
    const roundedGrand = round2(grand);
    return {
      subtotal: roundedSubtotal,
      tax: round2(Math.max(roundedGrand - roundedSubtotal, 0)),
      grand: roundedGrand,
    };
  }, [draftRows]);

  const openLineEditor = () => {
    setDraftRows(
      lines.length > 0
        ? lines.map((line) => ({
            key: line.id,
            productId: line.product_id ?? "",
            code: line.unmatched_code ?? "",
            name: line.unmatched_name ?? "",
            qty: String(line.ordered_qty ?? 1),
            unitPrice: String(line.unit_price ?? 0),
            taxRate: String(line.tax_rate ?? 0),
          }))
        : [emptyEditableLine()],
    );
    setEditorOpen(true);
  };

  const updateDraftRow = (key: string, patch: Partial<EditableLine>) => {
    setDraftRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const addDraftRow = () => setDraftRows((rows) => [...rows, emptyEditableLine()]);

  const removeDraftRow = (key: string) =>
    setDraftRows((rows) =>
      rows.length <= 1 ? [emptyEditableLine()] : rows.filter((row) => row.key !== key),
    );

  const handleSaveLines = async () => {
    if (!order) return;
    const { lines: rpcLines, error } = editableRowsToRpcLines(draftRows);
    if (error) {
      toast.error(error);
      return;
    }
    if (rpcLines.length === 0) {
      toast.error("Add at least one line item before saving.");
      return;
    }
    setSavingLines(true);
    try {
      await updateMutation.mutateAsync({
        orderId: order.id,
        header: totalsFromRpcLines(rpcLines),
        lines: rpcLines,
      });
      toast.success(
        `Saved ${rpcLines.length} line${rpcLines.length === 1 ? "" : "s"} · ${formatInr(
          totalsFromRpcLines(rpcLines).grand_total,
        )}`,
      );
      setEditorOpen(false);
    } catch (e) {
      toast.error(
        `Could not save the order lines: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setSavingLines(false);
    }
  };

  if (authoritativeLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (!orderId) {
    return (
      <AppShell>
        <Card className="glass border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertCircle className="h-4 w-4 text-destructive" />
              Missing order reference
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            No sales order id was provided in the URL.
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (orderQuery.isLoading) {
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
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertCircle className="h-4 w-4 text-destructive" />
              Could not load sales order
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>{(orderQuery.error as Error).message}</p>
            <Button variant="outline" onClick={() => orderQuery.refetch()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (!order) {
    return (
      <AppShell>
        <Card className="glass">
          <CardHeader>
            <CardTitle className="text-base">Sales order not found</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>This order may have been removed, or belongs to another branch.</p>
            <Button variant="outline" onClick={() => navigate("/bigfox-sales-orders")}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Sales Orders
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const requiresEWayBill = Number(order.grand_total || 0) > 50000;
  const sub = (path: string) => navigate(`/bigfox-sales-orders/${order.id}/${path}`);

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 mb-2 text-muted-foreground"
              onClick={() => navigate("/bigfox-sales-orders")}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Sales Orders
            </Button>
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>
              {order.so_number}
            </PageTitle>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{order.customer_name ?? "Unnamed customer"}</span>
              <span className="text-border">•</span>
              <span>Order date {formatDate(order.order_date)}</span>
              {order.customer_gstin ? (
                <>
                  <span className="text-border">•</span>
                  <span>GSTIN {order.customer_gstin}</span>
                </>
              ) : null}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={statusClass(order.status)}>
              {statusText[order.status] ?? order.status}
            </Badge>
            {requiresEWayBill ? (
              <Badge variant="outline" className="bg-warning/10 text-warning border-warning/30">
                E-Way Bill required
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Ordered Qty" value={totalOrdered.toLocaleString("en-IN")} />
          <Stat label="Invoiced Qty" value={totalInvoiced.toLocaleString("en-IN")} />
          <Stat label="Remaining" value={totalRemaining.toLocaleString("en-IN")} />
          <Stat label="Grand Total" value={formatInr(order.grand_total)} />
        </div>

        <Card className="glass">
          <CardContent className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
              <div>
                <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Customer PO
                </p>
                <p className="font-mono text-xs">{order.customer_po_number || "Not set"}</p>
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Incoming PO
                </p>
                {order.incoming_order_id ? (
                  <Link
                    to={`/incoming-production-orders/${order.incoming_order_id}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    Open incoming PO
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                ) : (
                  <p className="text-xs text-muted-foreground">Not linked</p>
                )}
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Triplicates
                </p>
                <p className="text-xs">
                  {activeInvoices.length - pendingTriplicates.length} of {activeInvoices.length}{" "}
                  received
                  {triplicatesComplete
                    ? " · complete"
                    : activeInvoices.length
                      ? ` · ${pendingTriplicates.length} pending`
                      : " · no invoices yet"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Sent
                </p>
                <p className="text-xs">
                  {order.sent_at ? formatDate(order.sent_at) : "Waiting for triplicates"}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {canEditPoReference && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPoReferenceDraft(order.customer_po_number ?? "");
                    setPoDialogOpen(true);
                  }}
                >
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  Set PO reference
                </Button>
              )}
              {role?.role === "manager" && order.status === "sent" && (
                <Button variant="outline" size="sm" onClick={() => setReopenOpen(true)}>
                  Reopen order
                </Button>
              )}
              {(
                (order.status === "draft" && (role?.role === "accounts" || role?.role === "manager")) ||
                (order.status === "sent" && role?.role === "manager")
              ) && (
                <Button variant="destructive" size="sm" onClick={() => setCancelOpen(true)}>
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  Cancel order
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <NavCard
            title="Invoices"
            description={`${activeLinks.length} invoice link${activeLinks.length === 1 ? "" : "s"}`}
            icon={<Receipt className="h-5 w-5" />}
            onClick={() => sub("invoices")}
          />
          <NavCard
            title="Delivery"
            description="Dispatch & delivery tracking"
            icon={<Truck className="h-5 w-5" />}
            onClick={() => sub("delivery")}
          />
          <NavCard
            title="Documents"
            description={`${documents.length} document${documents.length === 1 ? "" : "s"}`}
            icon={<FolderOpen className="h-5 w-5" />}
            onClick={() => sub("documents")}
          />
          <NavCard
            title="Stock Movement"
            description="Triplicate & stock deduction"
            icon={<Package className="h-5 w-5" />}
            onClick={() => sub("stock")}
          />
        </div>

        <Card className="glass overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <PackageCheck className="h-4 w-4 text-primary" />
              Order Lines
            </CardTitle>
            <div className="flex items-center gap-2">
              {canEditLines ? (
                <Button variant="outline" size="sm" className="h-8" onClick={openLineEditor}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  {lines.length === 0 ? "Add lines" : "Edit lines"}
                </Button>
              ) : null}
              <Badge variant="outline" className="text-[10px]">
                {lines.length} line{lines.length === 1 ? "" : "s"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {linesQuery.isLoading ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : lines.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
                <p className="text-sm text-muted-foreground">
                  No line items have been recorded for this order.
                </p>
                {scannedPdf ? (
                  <p className="max-w-md text-xs text-muted-foreground">
                    The uploaded PDF is a scan without a text layer, so its lines could not be read
                    automatically. Add them manually below.
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {canEditLines ? (
                    <Button type="button" size="sm" onClick={openLineEditor}>
                      <Plus className="mr-1.5 h-4 w-4" />
                      Add order lines
                    </Button>
                  ) : null}
                  {canBackfillLines ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleBackfillLines}
                      disabled={backfilling}
                    >
                      {backfilling ? (
                        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                      ) : (
                        <Wand2 className="mr-1.5 h-4 w-4" />
                      )}
                      Add {extractedRpcLines.length} extracted line
                      {extractedRpcLines.length === 1 ? "" : "s"}
                    </Button>
                  ) : null}
                </div>
                {canBackfillLines ? (
                  <p className="max-w-md text-xs text-muted-foreground">
                    The uploaded PDF was parsed when this draft was created, but the lines were not
                    saved. They are still available in the stored extraction.
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">#</th>
                      <th className="px-4 py-2 text-left font-medium">Item</th>
                      <th className="px-4 py-2 text-right font-medium">Ordered</th>
                      <th className="px-4 py-2 text-right font-medium">Invoiced</th>
                      <th className="px-4 py-2 text-right font-medium">Remaining</th>
                      <th className="px-4 py-2 text-right font-medium">Rate</th>
                      <th className="px-4 py-2 text-right font-medium">Tax %</th>
                      <th className="px-4 py-2 text-right font-medium">Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => {
                      const invoiced = invoicedByLine.get(line.id) ?? 0;
                      const remaining = Math.max(Number(line.ordered_qty || 0) - invoiced, 0);
                      const itemLabel =
                        line.unmatched_name ||
                        line.unmatched_code ||
                        (line.product_id ? `Product ${line.product_id}` : null) ||
                        (line.sub_product_id ? `Sub-product ${line.sub_product_id}` : null) ||
                        "Unnamed item";
                      return (
                        <tr key={line.id} className="border-t border-border/50">
                          <td className="px-4 py-2 text-muted-foreground">{line.line_no}</td>
                          <td className="px-4 py-2 font-medium text-foreground">{itemLabel}</td>
                          <td className="px-4 py-2 text-right">{Number(line.ordered_qty || 0)}</td>
                          <td className="px-4 py-2 text-right">{invoiced}</td>
                          <td className="px-4 py-2 text-right">{remaining}</td>
                          <td className="px-4 py-2 text-right">{formatInr(line.unit_price)}</td>
                          <td className="px-4 py-2 text-right">{Number(line.tax_rate || 0)}%</td>
                          <td className="px-4 py-2 text-right font-medium">
                            {formatInr(line.line_total)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-muted/30 text-sm">
                    <tr className="border-t border-border/60">
                      <td className="px-4 py-2" colSpan={5} />
                      <td className="px-4 py-2 text-right text-muted-foreground">Subtotal</td>
                      <td className="px-4 py-2 text-right" colSpan={2}>
                        {formatInr(order.subtotal)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-4 py-2" colSpan={5} />
                      <td className="px-4 py-2 text-right text-muted-foreground">Tax</td>
                      <td className="px-4 py-2 text-right" colSpan={2}>
                        {formatInr(order.tax_total)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-4 py-2" colSpan={5} />
                      <td className="px-4 py-2 text-right font-semibold">Grand Total</td>
                      <td className="px-4 py-2 text-right font-semibold" colSpan={2}>
                        {formatInr(order.grand_total)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <NavCard
            title="Audit History"
            description={`${audit.length} event${audit.length === 1 ? "" : "s"} recorded`}
            icon={<History className="h-5 w-5" />}
            onClick={() => sub("audit")}
          />
          <NavCard
            title="Triplicate Verification"
            description="Receive sealed triplicate & confirm delivery"
            icon={<Building2 className="h-5 w-5" />}
            onClick={() => sub("triplicate-verification")}
          />
          <NavCard
            title="Partial Delivery"
            description="Invoiced vs confirmed quantities"
            icon={<PackageOpen className="h-5 w-5" />}
            onClick={() => sub("partial-delivery")}
          />
        </div>

        <BigfoxSalesOrderPdfViewer
          documents={documents}
          documentsLoading={docsQuery.isLoading}
          documentsError={docsQuery.error ? (docsQuery.error as Error).message : null}
        />

        <Dialog
          open={editorOpen}
          onOpenChange={(next) => {
            if (!savingLines) setEditorOpen(next);
          }}
        >
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>Order lines</DialogTitle>
              <DialogDescription>
                Enter the line items from the customer's sales order. Quantities are whole numbers;
                all amounts are in INR. Saving replaces the current lines. Link each line to a
                branch product so it can be invoiced and its stock deducted later.
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {draftRows.map((row, index) => (
                <div key={row.key} className="rounded-lg border border-border/60 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-muted-foreground">
                      Line {index + 1}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      onClick={() => removeDraftRow(row.key)}
                      aria-label={`Remove line ${index + 1}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-[11px]">Item code</Label>
                      <Input
                        value={row.code}
                        onChange={(e) => updateDraftRow(row.key, { code: e.target.value })}
                        placeholder="e.g. C12"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Description</Label>
                      <Input
                        value={row.name}
                        onChange={(e) => updateDraftRow(row.key, { name: e.target.value })}
                        placeholder="Item description"
                      />
                    </div>
                  </div>

                  <div className="mt-2 space-y-1">
                    <Label className="text-[11px]">
                      Linked product{" "}
                      <span className="font-normal text-muted-foreground">
                        (required before this line can be invoiced)
                      </span>
                    </Label>
                    <Select
                      value={row.productId || "none"}
                      onValueChange={(value) =>
                        updateDraftRow(row.key, { productId: value === "none" ? "" : value })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Not mapped" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Not mapped</SelectItem>
                        {products.map((product) => (
                          <SelectItem key={product.id} value={product.id}>
                            {product.name}
                            {product.code ? ` (${product.code})` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {!productsQuery.isLoading && products.length === 0 ? (
                      <p className="text-[10px] text-muted-foreground">
                        No active products exist in this branch to link against.
                      </p>
                    ) : null}
                  </div>

                  <div className="mt-2 grid grid-cols-3 gap-2">
                    <div className="space-y-1">
                      <Label className="text-[11px]">Qty</Label>
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        value={row.qty}
                        onChange={(e) => updateDraftRow(row.key, { qty: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Rate (₹)</Label>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        value={row.unitPrice}
                        onChange={(e) => updateDraftRow(row.key, { unitPrice: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Tax %</Label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        value={row.taxRate}
                        onChange={(e) => updateDraftRow(row.key, { taxRate: e.target.value })}
                      />
                    </div>
                  </div>
                </div>
              ))}

              <Button type="button" variant="outline" size="sm" onClick={addDraftRow}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add line
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                Subtotal {formatInr(draftPreview.subtotal)}
              </span>
              <span className="text-muted-foreground">Tax {formatInr(draftPreview.tax)}</span>
              <span className="font-semibold text-foreground">
                Grand total {formatInr(draftPreview.grand)}
              </span>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditorOpen(false)}
                disabled={savingLines}
              >
                Cancel
              </Button>
              <Button type="button" onClick={handleSaveLines} disabled={savingLines}>
                {savingLines ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-4 w-4" />
                )}
                Save lines
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={poDialogOpen} onOpenChange={setPoDialogOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Customer PO reference</DialogTitle>
              <DialogDescription>
                The customer's own PO number. It links this sales order to the matching Incoming
                Production Order.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="bfso-po-reference">PO number</Label>
              <Input
                id="bfso-po-reference"
                value={poReferenceDraft}
                onChange={(event) => setPoReferenceDraft(event.target.value)}
                placeholder="e.g. PO/2026/014"
                autoComplete="off"
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setPoDialogOpen(false)}
                disabled={poReferenceMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  try {
                    const result = await poReferenceMutation.mutateAsync({
                      orderId: order.id,
                      reference: poReferenceDraft.trim() || null,
                    });
                    setPoDialogOpen(false);
                    toast.success(
                      result?.linked
                        ? "PO reference saved and linked to the incoming PO"
                        : "PO reference saved. No matching incoming PO was found yet.",
                    );
                  } catch (error) {
                    toast.error(
                      error instanceof Error ? error.message : "Could not save the PO reference",
                    );
                  }
                }}
                disabled={poReferenceMutation.isPending}
              >
                {poReferenceMutation.isPending && (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                )}
                Save reference
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={reopenOpen} onOpenChange={setReopenOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Reopen sent order</DialogTitle>
              <DialogDescription>
                The linked Incoming PO returns to Draft. Record why this order is being reopened.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="bfso-reopen-reason">Reason</Label>
              <Textarea
                id="bfso-reopen-reason"
                value={reopenReason}
                onChange={(event) => setReopenReason(event.target.value)}
                placeholder="e.g. Customer rejected the sealed triplicate"
                rows={3}
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setReopenOpen(false)}
                disabled={reopenMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={async () => {
                  try {
                    await reopenMutation.mutateAsync({
                      orderId: order.id,
                      reason: reopenReason.trim(),
                    });
                    setReopenOpen(false);
                    setReopenReason("");
                    toast.success("Sales order reopened. The incoming PO is back to Draft.");
                  } catch (error) {
                    toast.error(
                      error instanceof Error ? error.message : "Could not reopen the sales order",
                    );
                  }
                }}
                disabled={reopenMutation.isPending || !reopenReason.trim()}
              >
                {reopenMutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                Reopen order
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Cancel sales order</DialogTitle>
              <DialogDescription>
                Record why this order is being cancelled. The order status will change to
                "Cancelled" and the linked Incoming PO (if any) will remain unchanged.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="bfso-cancel-reason">Reason</Label>
              <Textarea
                id="bfso-cancel-reason"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder="e.g. Customer no longer requires this order"
                rows={3}
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setCancelOpen(false)}
                disabled={cancelMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={async () => {
                  try {
                    await cancelMutation.mutateAsync({
                      orderId: order.id,
                      reason: cancelReason.trim(),
                    });
                    setCancelOpen(false);
                    setCancelReason("");
                    toast.success("Sales order cancelled.");
                  } catch (error) {
                    toast.error(
                      error instanceof Error ? error.message : "Could not cancel the sales order",
                    );
                  }
                }}
                disabled={cancelMutation.isPending || !cancelReason.trim()}
              >
                {cancelMutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                Cancel order
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

      </div>
    </AppShell>
  );
}
