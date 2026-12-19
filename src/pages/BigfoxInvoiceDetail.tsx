import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import {
  ArrowLeft,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  History,
  Info,
  Loader2,
  Lock,
  PackageCheck,
  Pencil,
  Receipt,
  ShieldCheck,
  Truck,
  Upload,
  XCircle,
} from "lucide-react";

import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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

import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import {
  useBigfoxSalesOrder,
  useBigfoxSalesOrderAudit,
  useBigfoxSalesOrderLines,
  useBigfoxSignedUrl,
} from "@/hooks/useBigfoxSalesOrders";
import {
  uploadBigfoxInvoicePdf,
  useBigfoxEwayThreshold,
  useBigfoxInvoice,
  useBigfoxInvoiceDocuments,
  useBigfoxInvoiceReceipt,
  useBigfoxInvoiceStockMovements,
  useCancelBigfoxInvoice,
  useConfirmBigfoxTriplicateReceipt,
  useRegisterBigfoxInvoiceDocument,
  useUpdateBigfoxInvoice,
} from "@/hooks/useBigfoxInvoices";
import type { BigfoxInvoiceDocument, BigfoxInvoiceDocumentType } from "@/lib/bigfox-sales-order";
import {
  currentDocument,
  deliveryClass,
  deliveryLabel,
  documentVersions,
  ewayClass,
  ewayLabel,
  ewayState,
  INVOICE_DOCUMENT_HINTS,
  INVOICE_DOCUMENT_LABELS,
  INVOICE_DOCUMENT_TYPES,
  invoiceStatusClass,
  invoiceStatusLabel,
  triplicateClass,
  triplicateLabel,
} from "@/lib/bigfox-invoice";

const dateOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
};

const dateTime = (value: string | null | undefined) => {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const inr = (value: number | null | undefined) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value ?? 0));

const qty = (value: number | null | undefined) =>
  new Intl.NumberFormat("en-IN").format(Number(value ?? 0));

const shortId = (value: string | null | undefined) => (value ? `${value.slice(0, 8)}…` : "—");

const fileSize = (bytes: number | null | undefined) => {
  const value = Number(bytes ?? 0);
  if (!value) return "—";
  return value >= 1024 * 1024
    ? `${(value / 1048576).toFixed(1)} MB`
    : `${(value / 1024).toFixed(1)} KB`;
};

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : fallback;

const today = () => new Date().toISOString().slice(0, 10);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 truncate text-sm text-foreground">{children}</div>
    </div>
  );
}

async function downloadPdf(signedUrl: string, fileName: string) {
  const separator = signedUrl.includes("?") ? "&" : "?";
  const href = `${signedUrl}${separator}download=${encodeURIComponent(fileName)}`;
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = fileName;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function DocumentCard({
  invoiceId,
  orderId,
  branchId,
  type,
  documents,
  canManage,
  locked,
  required,
}: {
  invoiceId: string;
  orderId: string;
  branchId: string;
  type: BigfoxInvoiceDocumentType;
  documents: BigfoxInvoiceDocument[];
  canManage: boolean;
  locked: boolean;
  required?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const current = currentDocument(documents, type);
  const versions = documentVersions(documents, type);
  const signed = useBigfoxSignedUrl(current?.storage_path ?? null);
  const register = useRegisterBigfoxInvoiceDocument();

  const handleUpload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const uploaded = await uploadBigfoxInvoicePdf(branchId, orderId, type, file);
      await register.mutateAsync({
        invoiceId,
        orderId,
        documentType: type,
        path: uploaded.path,
        fileName: uploaded.fileName,
        sha256: uploaded.sha256,
        size: uploaded.size,
      });
      toast.success(`${INVOICE_DOCUMENT_LABELS[type]} uploaded`);
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
    } catch (e) {
      toast.error(errorMessage(e, "Upload failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleView = () => {
    if (!signed.data) {
      toast.error("Preparing document link, try again in a moment");
      return;
    }
    window.open(signed.data, "_blank", "noopener,noreferrer");
  };

  const handleDownload = async () => {
    if (!current) return;
    if (!signed.data) {
      toast.error("Preparing document link, try again in a moment");
      return;
    }
    try {
      await downloadPdf(signed.data, current.file_name);
    } catch (e) {
      toast.error(errorMessage(e, "Download failed"));
    }
  };

  return (
    <Card className="glass h-full">
      <CardHeader className="space-y-1 pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <FileText className="h-4 w-4 text-primary" />
            {INVOICE_DOCUMENT_LABELS[type]}
          </CardTitle>
          {current ? (
            <Badge variant="outline" className="bg-success/10 text-success border-success/30">
              v{current.version} · Uploaded
            </Badge>
          ) : required ? (
            <Badge variant="outline" className="bg-warning/10 text-warning border-warning/30">
              Required
            </Badge>
          ) : (
            <Badge variant="outline" className="bg-muted/40 text-muted-foreground border-border">
              Not uploaded
            </Badge>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {INVOICE_DOCUMENT_HINTS[type]}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {current ? (
          <div className="rounded-lg border border-border/60 bg-background/40 p-3 text-xs">
            <div className="truncate font-medium text-foreground">{current.file_name}</div>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
              <span>v{current.version}</span>
              <span>{fileSize(current.size_bytes)}</span>
              <span>{dateTime(current.uploaded_at)}</span>
              <span>By {shortId(current.uploaded_by)}</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={handleView} disabled={signed.isLoading}>
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                View
              </Button>
              <Button size="sm" variant="outline" onClick={() => void handleDownload()}>
                <Download className="mr-1.5 h-3.5 w-3.5" />
                Download
              </Button>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border/60 bg-background/20 p-4 text-center text-xs text-muted-foreground">
            No document uploaded.
          </div>
        )}

        {canManage && !locked && (
          <div className="space-y-2 border-t border-border/50 pt-3">
            <Input
              ref={fileRef}
              type="file"
              accept="application/pdf,.pdf"
              disabled={busy}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <Button size="sm" onClick={() => void handleUpload()} disabled={!file || busy}>
              {busy ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Upload className="mr-1.5 h-4 w-4" />
              )}
              {current ? "Replace (new version)" : "Upload PDF"}
            </Button>
            {current && (
              <p className="text-[10px] text-muted-foreground">
                Replacing keeps version {current.version} in history. Nothing is overwritten.
              </p>
            )}
          </div>
        )}

        {versions.length > 1 && (
          <div className="border-t border-border/50 pt-3">
            <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Version history
            </div>
            <ul className="mt-1.5 space-y-1 text-[11px] text-muted-foreground">
              {versions.map((version) => (
                <li key={version.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    v{version.version} · {version.file_name}
                  </span>
                  <span className="shrink-0">{dateOnly(version.uploaded_at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function BigfoxInvoiceDetailPage() {
  const params = useParams({ strict: false }) as { orderId?: string; invoiceId?: string };
  const orderId = params.orderId ?? null;
  const invoiceId = params.invoiceId ?? null;
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();

  const isAccounts = role?.role === "accounts";
  const isManager = role?.role === "manager";
  const canManage = isAccounts || isManager;

  const invoiceQuery = useBigfoxInvoice(invoiceId);
  const invoice = invoiceQuery.data ?? null;
  const orderQuery = useBigfoxSalesOrder(invoice?.sales_order_id ?? orderId);
  const order = orderQuery.data ?? null;
  const linesQuery = useBigfoxSalesOrderLines(invoice?.sales_order_id ?? orderId);
  const lines = useMemo(() => linesQuery.data ?? [], [linesQuery.data]);
  const docsQuery = useBigfoxInvoiceDocuments(invoiceId);
  const documents = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const receiptQuery = useBigfoxInvoiceReceipt(invoiceId);
  const receipt = receiptQuery.data ?? null;
  const movesQuery = useBigfoxInvoiceStockMovements(invoiceId);
  const movements = movesQuery.data ?? [];
  const auditQuery = useBigfoxSalesOrderAudit(invoice?.sales_order_id ?? orderId);
  const audit = useMemo(() => auditQuery.data ?? [], [auditQuery.data]);
  const thresholdQuery = useBigfoxEwayThreshold();
  const threshold = thresholdQuery.data ?? 50000;

  const register = useRegisterBigfoxInvoiceDocument();
  const confirmMutation = useConfirmBigfoxTriplicateReceipt();
  const cancelMutation = useCancelBigfoxInvoice();
  const updateMutation = useUpdateBigfoxInvoice();

  const [sealedFile, setSealedFile] = useState<File | null>(null);
  const [sealedBusy, setSealedBusy] = useState(false);
  const sealedRef = useRef<HTMLInputElement>(null);
  const [receivedDate, setReceivedDate] = useState(today());
  const [receivedBy, setReceivedBy] = useState("");
  const [confirmedQty, setConfirmedQty] = useState("");
  const [sealVerified, setSealVerified] = useState(false);
  const [receiptNotes, setReceiptNotes] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [edit, setEdit] = useState({
    invoiceNumber: "",
    invoiceDate: "",
    qty: "",
    unitPrice: "",
    taxRate: "",
    notes: "",
  });

  const line = useMemo(
    () => lines.find((l) => l.id === invoice?.sales_order_line_id) ?? null,
    [lines, invoice?.sales_order_line_id],
  );

  const productName = useMemo(() => {
    if (!line) return "—";
    return line.unmatched_name || line.unmatched_code || line.product_id || "—";
  }, [line]);

  // Default "Received By" to the signed-in accounts user, but keep it editable.
  useEffect(() => {
    if (!receivedBy && role?.name) setReceivedBy(role.name);
  }, [role?.name, receivedBy]);

  const sealedDoc = currentDocument(documents, "triplicate_sealed");
  const initialTriplicate = currentDocument(documents, "triplicate");
  const eway = invoice ? ewayState(invoice, documents, threshold) : "not_required";
  const locked = !!receipt;

  const invoiceAudit = useMemo(() => {
    if (!invoice) return [];
    return audit.filter(
      (event) =>
        event.entity_id === invoice.id ||
        (event.metadata && event.metadata.invoice_number === invoice.invoice_number),
    );
  }, [audit, invoice]);

  if (roleLoading || authoritativeLoading || invoiceQuery.isLoading || orderQuery.isLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (invoiceQuery.error) {
    return (
      <AppShell>
        <Card className="glass border-destructive/40">
          <CardContent className="p-6 text-sm text-destructive">
            Could not load this invoice. {(invoiceQuery.error as Error).message}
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
                Select a branch on the Main Dashboard to open its invoices.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (!invoice) {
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
              <p className="mt-3 font-medium">Invoice not found or not available to your role.</p>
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
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">The parent Sales Order is not accessible.</p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (order.branch_id !== authoritativeBranchId) {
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
              <p className="mt-3 font-medium">This invoice belongs to a different branch</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Switch to that branch on the Main Dashboard to open it.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  const canConfirmReceipt =
    canManage &&
    invoice.status === "active" &&
    !receipt &&
    !!sealedDoc &&
    sealVerified &&
    receivedBy.trim().length > 0;

  const handleUploadSealed = async () => {
    if (!sealedFile) return;
    setSealedBusy(true);
    try {
      const uploaded = await uploadBigfoxInvoicePdf(
        order.branch_id,
        order.id,
        "triplicate_sealed",
        sealedFile,
      );
      await register.mutateAsync({
        invoiceId: invoice.id,
        orderId: order.id,
        documentType: "triplicate_sealed",
        path: uploaded.path,
        fileName: uploaded.fileName,
        sha256: uploaded.sha256,
        size: uploaded.size,
      });
      toast.success("Customer-sealed triplicate uploaded");
      setSealedFile(null);
      if (sealedRef.current) sealedRef.current.value = "";
    } catch (e) {
      toast.error(errorMessage(e, "Upload failed"));
    } finally {
      setSealedBusy(false);
    }
  };

  const handleConfirmReceipt = async () => {
    if (!sealedDoc) {
      toast.error("Upload the customer-sealed triplicate first");
      return;
    }
    if (!sealVerified) {
      toast.error("Verify the customer's company seal before confirming");
      return;
    }
    if (!receivedBy.trim()) {
      toast.error("Enter who received the returned triplicate");
      return;
    }
    const qtyValue = Number(confirmedQty || invoice.invoiced_qty);
    if (!qtyValue || qtyValue <= 0) {
      toast.error("Confirmed quantity must be greater than 0");
      return;
    }
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const result = await confirmMutation.mutateAsync({
        invoiceId: invoice.id,
        orderId: order.id,
        documentId: sealedDoc.id,
        receivedDate,
        receivedBy: receivedBy.trim(),
        confirmedQty: qtyValue,
        notes: receiptNotes.trim() || null,
        idempotencyKey,
      });
      if (result?.idempotent) {
        toast.message("Triplicate receipt was already confirmed — stock was not deducted again");
      } else {
        toast.success(
          `Triplicate confirmed. Stock ${qty(result?.previous_stock)} → ${qty(result?.new_stock)}`,
        );
      }
    } catch (e) {
      toast.error(errorMessage(e, "Could not confirm triplicate receipt"));
    }
  };

  const handleCancel = async () => {
    if (!cancelReason.trim()) {
      toast.error("A cancellation reason is required");
      return;
    }
    try {
      await cancelMutation.mutateAsync({
        invoiceId: invoice.id,
        orderId: order.id,
        reason: cancelReason.trim(),
      });
      toast.success("Invoice cancelled");
      setCancelOpen(false);
      setCancelReason("");
    } catch (e) {
      toast.error(errorMessage(e, "Could not cancel invoice"));
    }
  };

  const openEdit = () => {
    setEdit({
      invoiceNumber: invoice.invoice_number,
      invoiceDate: invoice.invoice_date,
      qty: String(invoice.invoiced_qty),
      unitPrice: String(invoice.unit_price),
      taxRate: String(invoice.tax_rate),
      notes: invoice.notes ?? "",
    });
    setEditOpen(true);
  };

  const handleUpdate = async () => {
    try {
      await updateMutation.mutateAsync({
        invoiceId: invoice.id,
        orderId: order.id,
        invoiceNumber: edit.invoiceNumber.trim(),
        invoiceDate: edit.invoiceDate,
        qty: Number(edit.qty),
        unitPrice: Number(edit.unitPrice),
        taxRate: Number(edit.taxRate),
        notes: edit.notes.trim() || null,
      });
      toast.success("Invoice updated");
      setEditOpen(false);
    } catch (e) {
      toast.error(errorMessage(e, "Could not update invoice"));
    }
  };

  return (
    <AppShell>
      <div className="space-y-5">
        <div className="space-y-3">
          <nav
            aria-label="Breadcrumb"
            className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
          >
            <button
              type="button"
              onClick={() => navigate("/bigfox-sales-orders")}
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Sales Orders
            </button>
            <ChevronRight className="h-3.5 w-3.5 opacity-60" />
            <button
              type="button"
              onClick={() => navigate(`/bigfox-sales-orders/${order.id}`)}
              className="rounded px-1 py-0.5 transition-colors hover:text-primary"
            >
              {order.so_number}
            </button>
            <ChevronRight className="h-3.5 w-3.5 opacity-60" />
            <span className="font-medium text-foreground/80">{invoice.invoice_number}</span>
          </nav>

          <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
            <div>
              <PageTitle icon={<Receipt className="h-7 w-7 text-primary" />}>
                Invoice {invoice.invoice_number}
              </PageTitle>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <Badge variant="outline" className={invoiceStatusClass(invoice)}>
                  {invoiceStatusLabel(invoice)}
                </Badge>
                <Badge variant="outline" className={triplicateClass(invoice, receipt)}>
                  {triplicateLabel(invoice, receipt)}
                </Badge>
                <span>{order.customer_name || "Unmatched customer"}</span>
                <span className="opacity-60">·</span>
                <span>Invoice date {dateOnly(invoice.invoice_date)}</span>
                <span className="opacity-60">·</span>
                <span>{inr(invoice.total_amount)}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 xl:justify-end">
              {canManage && invoice.status === "active" && !receipt && (
                <Button size="sm" variant="outline" onClick={openEdit}>
                  <Pencil className="mr-1.5 h-4 w-4" />
                  Edit invoice
                </Button>
              )}
              {canManage && invoice.status === "active" && (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    setCancelReason("");
                    setCancelOpen(true);
                  }}
                  disabled={locked}
                  title={
                    locked
                      ? "Triplicate receipt is confirmed; stock reversal needs the authorized stock adjustment workflow"
                      : undefined
                  }
                >
                  <XCircle className="mr-1.5 h-4 w-4" />
                  Cancel invoice
                </Button>
              )}
            </div>
          </div>
        </div>

        {invoice.status === "cancelled" && (
          <Card className="glass border-destructive/40">
            <CardContent className="p-4 text-sm">
              <div className="font-medium">Invoice cancelled</div>
              <div className="text-muted-foreground">
                {invoice.cancel_reason || "No reason recorded"} · {dateTime(invoice.cancelled_at)}
                {receipt
                  ? " · Stock already deducted by the confirmed triplicate receipt is NOT reversed automatically."
                  : ""}
              </div>
            </CardContent>
          </Card>
        )}

        <div className="grid gap-4 xl:grid-cols-3">
          <Card className="glass h-full xl:col-span-2">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Info className="h-4 w-4 text-primary" />
                Invoice Summary
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Sales Order">
                  <button
                    type="button"
                    className="text-left transition-colors hover:text-primary"
                    onClick={() => navigate(`/bigfox-sales-orders/${order.id}`)}
                  >
                    {order.so_number}
                  </button>
                </Field>
                <Field label="Customer">{order.customer_name || "—"}</Field>
                <Field label="Customer GSTIN">{order.customer_gstin || "—"}</Field>
                <Field label="Product">{productName}</Field>
                <Field label="Invoice date">{dateOnly(invoice.invoice_date)}</Field>
                <Field label="Invoice quantity">{qty(invoice.invoiced_qty)}</Field>
                <Field label="Unit price">{inr(invoice.unit_price)}</Field>
                <Field label="Tax rate">{Number(invoice.tax_rate)}%</Field>
                <Field label="Branch">
                  <span className="inline-flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
                    {invoice.branch_id === order.branch_id ? "Order branch" : invoice.branch_id}
                  </span>
                </Field>
              </div>

              <div className="rounded-lg border border-border/60 bg-background/40 p-3">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums text-foreground">
                    {inr(invoice.subtotal)}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-xs text-muted-foreground">
                  <span>Tax</span>
                  <span className="font-mono tabular-nums text-foreground">
                    {inr(invoice.tax_amount)}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2 text-sm">
                  <span className="font-medium">Invoice amount</span>
                  <span className="font-mono font-semibold tabular-nums text-primary">
                    {inr(invoice.total_amount)}
                  </span>
                </div>
              </div>

              {invoice.notes && (
                <div>
                  <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                    Notes
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                    {invoice.notes}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <span>Created {dateTime(invoice.created_at)}</span>
                <span>Updated {dateTime(invoice.updated_at)}</span>
                <span className="font-mono">By {shortId(invoice.created_by)}</span>
              </div>
            </CardContent>
          </Card>

          <Card className="glass h-full">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Truck className="h-4 w-4 text-primary" />
                Workflow Status
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-lg border border-border/60 bg-background/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">E-Way Bill</span>
                  <Badge variant="outline" className={ewayClass(eway)}>
                    {ewayLabel(eway)}
                  </Badge>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  Threshold {inr(threshold)}. Invoice amount {inr(invoice.total_amount)}.
                  {eway === "required"
                    ? " Dispatch confirmation must stay blocked until the E-Way Bill PDF is uploaded."
                    : ""}
                </p>
              </div>

              <div className="rounded-lg border border-border/60 bg-background/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Triplicate receipt</span>
                  <Badge variant="outline" className={triplicateClass(invoice, receipt)}>
                    {receipt ? "Received" : "Pending"}
                  </Badge>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {receipt
                    ? `Received ${dateOnly(receipt.received_date)} · ${qty(receipt.confirmed_qty)} units confirmed.`
                    : "Stock is deducted only after the sealed triplicate is confirmed."}
                </p>
              </div>

              <div className="rounded-lg border border-border/60 bg-background/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Delivery</span>
                  <Badge variant="outline" className={deliveryClass(invoice, receipt)}>
                    {deliveryLabel(invoice, receipt)}
                  </Badge>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  Delivery is confirmed from the customer-sealed triplicate quantity, not from
                  invoice creation or PDF upload.
                </p>
              </div>

              {receipt && (
                <div className="rounded-lg border border-success/30 bg-success/5 p-3 text-xs">
                  <div className="font-medium text-success">{receipt.receipt_reference}</div>
                  <div className="mt-1 text-muted-foreground">
                    Confirmed by {shortId(receipt.confirmed_by)} · {dateTime(receipt.confirmed_at)}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div>
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <FileText className="h-4 w-4 text-primary" />
            Invoice Documents
          </h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {INVOICE_DOCUMENT_TYPES.filter((type) => type !== "triplicate_sealed").map((type) => (
              <DocumentCard
                key={type}
                invoiceId={invoice.id}
                orderId={order.id}
                branchId={order.branch_id}
                type={type}
                documents={documents}
                canManage={canManage}
                locked={locked}
                required={type === "eway_bill" && eway === "required"}
              />
            ))}
          </div>
        </div>

        <div className="grid gap-4 xl:grid-cols-2">
          <Card className="glass h-full">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="h-4 w-4 text-primary" />
                Customer-Sealed Triplicate Receipt
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-lg border border-border/60 bg-background/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Current status</span>
                  <Badge variant="outline" className={triplicateClass(invoice, receipt)}>
                    {triplicateLabel(invoice, receipt)}
                  </Badge>
                </div>
                {initialTriplicate ? (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    Initial triplicate v{initialTriplicate.version} is preserved as the original
                    upload.
                  </p>
                ) : (
                  <p className="mt-2 text-[11px] text-warning">
                    Upload the initial Triplicate Invoice before recording the returned sealed copy.
                  </p>
                )}
              </div>

              {receipt ? (
                <div className="space-y-2 rounded-lg border border-success/30 bg-success/5 p-3 text-xs">
                  <div className="flex items-center gap-2 font-medium text-success">
                    <CheckCircle2 className="h-4 w-4" />
                    Triplicate Received – Delivery Confirmed
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Field label="Receipt reference">{receipt.receipt_reference}</Field>
                    <Field label="Received date">{dateOnly(receipt.received_date)}</Field>
                    <Field label="Received by">{receipt.received_by_name || "—"}</Field>
                    <Field label="Confirmed quantity">{qty(receipt.confirmed_qty)}</Field>
                    <Field label="Confirmed at">{dateTime(receipt.confirmed_at)}</Field>
                    <Field label="Confirmed by">
                      <span className="font-mono">{shortId(receipt.confirmed_by)}</span>
                    </Field>
                    <Field label="Invoice">{invoice.invoice_number}</Field>
                  </div>
                  {receipt.notes && <p className="text-muted-foreground">Notes: {receipt.notes}</p>}
                  <p className="text-[11px] text-muted-foreground">
                    Re-confirmation is idempotent; stock will not be deducted twice.
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="sealed-file">Returned customer-sealed triplicate PDF</Label>
                    <Input
                      id="sealed-file"
                      ref={sealedRef}
                      type="file"
                      accept="application/pdf,.pdf"
                      disabled={!canManage || sealedBusy || invoice.status !== "active"}
                      onChange={(e) => setSealedFile(e.target.files?.[0] ?? null)}
                    />
                    {sealedDoc ? (
                      <p className="text-[11px] text-success">
                        Uploaded v{sealedDoc.version} · {sealedDoc.file_name}
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        This is a separate version from the initial triplicate and is never
                        overwritten.
                      </p>
                    )}
                    {canManage && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void handleUploadSealed()}
                        disabled={!sealedFile || sealedBusy || invoice.status !== "active"}
                      >
                        {sealedBusy ? (
                          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                        ) : (
                          <Upload className="mr-1.5 h-4 w-4" />
                        )}
                        {sealedDoc ? "Upload new sealed version" : "Upload sealed triplicate"}
                      </Button>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <Label htmlFor="received-date">Triplicate received date</Label>
                      <Input
                        id="received-date"
                        type="date"
                        value={receivedDate}
                        max={today()}
                        onChange={(e) => setReceivedDate(e.target.value)}
                        disabled={!canManage || invoice.status !== "active"}
                      />
                    </div>
                    <div>
                      <Label htmlFor="received-by">Received by</Label>
                      <Input
                        id="received-by"
                        value={receivedBy}
                        placeholder="Accounts team member"
                        onChange={(e) => setReceivedBy(e.target.value)}
                        disabled={!canManage || invoice.status !== "active"}
                      />
                    </div>
                    <div>
                      <Label htmlFor="confirmed-qty">Confirmed quantity</Label>
                      <Input
                        id="confirmed-qty"
                        type="number"
                        min="1"
                        max={invoice.invoiced_qty}
                        placeholder={String(invoice.invoiced_qty)}
                        value={confirmedQty}
                        onChange={(e) => setConfirmedQty(e.target.value)}
                        disabled={!canManage || invoice.status !== "active"}
                      />
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="receipt-notes">Notes (optional)</Label>
                    <Textarea
                      id="receipt-notes"
                      value={receiptNotes}
                      onChange={(e) => setReceiptNotes(e.target.value)}
                      disabled={!canManage || invoice.status !== "active"}
                    />
                  </div>

                  <label className="flex items-start gap-2 rounded-lg border border-border/60 bg-background/40 p-3 text-xs">
                    <Checkbox
                      checked={sealVerified}
                      onCheckedChange={(value) => setSealVerified(value === true)}
                      disabled={!canManage || invoice.status !== "active"}
                    />
                    <span>
                      I have manually verified the customer's company seal on the returned
                      triplicate. Confirming will deduct{" "}
                      {qty(Number(confirmedQty || invoice.invoiced_qty))} units from stock.
                    </span>
                  </label>

                  <Button
                    onClick={() => void handleConfirmReceipt()}
                    disabled={!canConfirmReceipt || confirmMutation.isPending}
                  >
                    {confirmMutation.isPending ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <PackageCheck className="mr-1.5 h-4 w-4" />
                    )}
                    Confirm Triplicate Receipt
                  </Button>

                  {!canManage && (
                    <p className="text-[11px] text-muted-foreground">
                      Only an Accounts Team member or Manager can confirm receipt.
                    </p>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          <Card className="glass h-full">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <PackageCheck className="h-4 w-4 text-primary" />
                Stock Movement
              </CardTitle>
            </CardHeader>
            <CardContent>
              {movesQuery.isLoading ? (
                <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading movements…
                </div>
              ) : movements.length === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">
                  No stock movement. Stock is deducted only when the customer-sealed triplicate is
                  confirmed.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-xs">
                    <thead>
                      <tr className="border-b border-border/60 text-muted-foreground">
                        <th className="px-2 py-2 text-left font-medium">Product</th>
                        <th className="px-2 py-2 text-right font-medium">Previous</th>
                        <th className="px-2 py-2 text-right font-medium">Deducted</th>
                        <th className="px-2 py-2 text-right font-medium">New</th>
                        <th className="px-2 py-2 text-left font-medium">Receipt</th>
                        <th className="px-2 py-2 text-left font-medium">Date</th>
                        <th className="px-2 py-2 text-left font-medium">Confirmed By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movements.map((movement) => (
                        <tr key={movement.id} className="border-b border-border/40 last:border-0">
                          <td className="px-2 py-2">{movement.product_name || "—"}</td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums">
                            {qty(movement.previous_stock)}
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-destructive">
                            −{qty(movement.deducted_qty)}
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-primary">
                            {qty(movement.new_stock)}
                          </td>
                          <td className="px-2 py-2 font-mono text-[11px]">
                            {movement.triplicate_receipt_reference}
                          </td>
                          <td className="px-2 py-2 text-muted-foreground">
                            {dateTime(movement.transaction_date)}
                          </td>
                          <td className="px-2 py-2">
                            {receipt?.received_by_name || shortId(movement.confirmed_by)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid gap-4 xl:grid-cols-2">
          <DocumentCard
            invoiceId={invoice.id}
            orderId={order.id}
            branchId={order.branch_id}
            type="triplicate_sealed"
            documents={documents}
            canManage={canManage}
            locked={false}
          />

          <Card className="glass h-full">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-primary" />
                Invoice Audit History
              </CardTitle>
            </CardHeader>
            <CardContent>
              {invoiceAudit.length === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">No invoice audit events yet.</p>
              ) : (
                <ol className="relative ml-1 space-y-4 border-l border-border/60 pl-4">
                  {invoiceAudit.map((event) => (
                    <li key={event.id} className="relative">
                      <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-primary shadow-[0_0_8px_hsl(var(--primary)/0.6)]" />
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="text-sm font-medium capitalize">
                          {event.action.replace(/_/g, " ")}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {dateTime(event.created_at)}
                        </span>
                      </div>
                      {event.reason && (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Reason: {event.reason}
                        </p>
                      )}
                      {event.metadata && (
                        <p className="mt-0.5 break-all font-mono text-[10px] text-muted-foreground/80">
                          {Object.entries(event.metadata)
                            .map(([key, value]) => `${key}=${String(value)}`)
                            .join(" · ")}
                        </p>
                      )}
                      {event.actor_id && (
                        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground/80">
                          Actor {shortId(event.actor_id)}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="glass">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarDays className="h-4 w-4 text-primary" />
              Invoice Metadata
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Invoice ID">
              <span className="font-mono text-xs">{shortId(invoice.id)}</span>
            </Field>
            <Field label="Invoice link">
              <span className="font-mono text-xs">{shortId(invoice.invoice_link_id)}</span>
            </Field>
            <Field label="Line">{line?.line_no ?? "—"}</Field>
            <Field label="Documents">{documents.length}</Field>
            <Field label="Current E-Way">
              {currentDocument(documents, "eway_bill")?.file_name || "—"}
            </Field>
            <Field label="Stock deducted">{receipt ? "Yes" : "No"}</Field>
          </CardContent>
        </Card>
      </div>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel invoice {invoice.invoice_number}</DialogTitle>
            <DialogDescription>
              {locked
                ? "This invoice has a confirmed triplicate receipt and deducted stock. It cannot be cancelled here."
                : "This releases the invoiced quantity back to the Sales Order. Audit history is preserved."}
            </DialogDescription>
          </DialogHeader>
          {locked ? (
            <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs text-muted-foreground">
              <Lock className="mb-1 h-4 w-4 text-warning" />
              Cancelling would silently reverse a confirmed stock movement. Use the separately
              authorized stock adjustment workflow instead.
            </div>
          ) : (
            <Textarea
              placeholder="Cancellation reason"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              Back
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleCancel()}
              disabled={locked || cancelMutation.isPending || !cancelReason.trim()}
            >
              Cancel invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit invoice {invoice.invoice_number}</DialogTitle>
            <DialogDescription>
              Invoice editing is locked once the customer-sealed triplicate is confirmed.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>Invoice number</Label>
              <Input
                value={edit.invoiceNumber}
                onChange={(e) => setEdit({ ...edit, invoiceNumber: e.target.value })}
              />
            </div>
            <div>
              <Label>Invoice date</Label>
              <Input
                type="date"
                value={edit.invoiceDate}
                onChange={(e) => setEdit({ ...edit, invoiceDate: e.target.value })}
              />
            </div>
            <div>
              <Label>Quantity</Label>
              <Input
                type="number"
                value={edit.qty}
                onChange={(e) => setEdit({ ...edit, qty: e.target.value })}
              />
            </div>
            <div>
              <Label>Unit price</Label>
              <Input
                type="number"
                step="0.01"
                value={edit.unitPrice}
                onChange={(e) => setEdit({ ...edit, unitPrice: e.target.value })}
              />
            </div>
            <div>
              <Label>Tax rate %</Label>
              <Input
                type="number"
                step="0.01"
                value={edit.taxRate}
                onChange={(e) => setEdit({ ...edit, taxRate: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Notes</Label>
              <Textarea
                value={edit.notes}
                onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Back
            </Button>
            <Button onClick={() => void handleUpdate()} disabled={updateMutation.isPending}>
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
