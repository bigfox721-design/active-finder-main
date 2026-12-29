import { useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "@/lib/router-shim";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  PackageCheck,
  ShieldCheck,
  Upload,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import {
  uploadBigfoxInvoicePdf,
  useConfirmBigfoxTriplicateReceipt,
  useRegisterBigfoxInvoiceDocument,
} from "@/hooks/useBigfoxInvoices";
import { useBigfoxSignedUrl } from "@/hooks/useBigfoxSalesOrders";
import type {
  BigfoxInvoiceDocument,
  BigfoxInvoiceReceipt,
  BigfoxSalesOrder,
  BigfoxSalesOrderDocument,
  BigfoxSalesOrderInvoice,
} from "@/lib/bigfox-sales-order";
import { currentDocument, triplicateClass, triplicateLabel } from "@/lib/bigfox-invoice";
import { errorText, formatBytes, formatDateTime, formatQty, todayIso } from "@/lib/bigfox-format";
import type {
  OrderProgressTracker,
  ProgressMilestone,
  ProgressStatusTone,
  WorkflowStep,
  WorkflowStepState,
} from "@/lib/bigfox-order-view";
import { triplicateStatusMeta } from "@/lib/bigfox-order-view";
import { cn } from "@/lib/utils";

export function QueryErrorNotice({ label, error }: { label: string; error: unknown }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <span className="font-medium">{label}</span> {errorText(error)}
      </span>
    </div>
  );
}

export function FullPageLink({ to, label = "Open full page" }: { to: string; label?: string }) {
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition hover:border-primary/50 hover:text-primary"
    >
      {label}
      <ArrowRight className="h-3.5 w-3.5" />
    </Link>
  );
}

export function DocPill({
  doc,
  required = false,
  missingLabel = "Not uploaded",
}: {
  doc: BigfoxInvoiceDocument | null;
  required?: boolean;
  missingLabel?: string;
}) {
  if (doc) {
    return (
      <Badge
        variant="outline"
        title={doc.file_name}
        className="whitespace-nowrap border-success/30 bg-success/10 text-[10px] text-success"
      >
        Uploaded
      </Badge>
    );
  }
  if (required) {
    return (
      <Badge
        variant="outline"
        className="whitespace-nowrap border-warning/30 bg-warning/10 text-[10px] text-warning"
      >
        Required
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="whitespace-nowrap border-border/70 bg-muted/30 text-[10px] text-muted-foreground"
    >
      {missingLabel}
    </Badge>
  );
}

const KPI_TONES: Record<string, string> = {
  primary: "border-primary/25 bg-primary/10 text-primary",
  sky: "border-sky-500/30 bg-sky-500/10 text-sky-400",
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
};

const KPI_META_TONES: Record<string, string> = {
  default: "text-foreground",
  sky: "text-sky-400",
  success: "text-success",
  warning: "text-warning",
};

export function KpiCard({
  label,
  value,
  hint,
  icon,
  tone,
  meta,
}: {
  label: string;
  value: string;
  hint?: string;
  icon: ReactNode;
  tone: "primary" | "sky" | "success" | "warning";
  meta?: Array<{
    label: string;
    value: string;
    tone?: "default" | "sky" | "success" | "warning";
  }>;
}) {
  return (
    <Card className="glass h-full">
      <CardContent className="flex h-full flex-col p-3.5 sm:p-4">
        <div className="flex items-start justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {label}
          </p>
          <span
            className={cn(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
              KPI_TONES[tone],
            )}
          >
            {icon}
          </span>
        </div>
        <p className="mt-1.5 font-display text-2xl font-bold tabular-nums text-foreground sm:text-3xl">
          {value}
        </p>
        {hint ? <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p> : null}
        {meta && meta.length > 0 ? (
          <div className="mt-2.5 space-y-1 border-t border-border/40 pt-2">
            {meta.map((item) => (
              <div key={item.label} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-muted-foreground">{item.label}</span>
                <span
                  className={cn(
                    "shrink-0 font-medium tabular-nums",
                    KPI_META_TONES[item.tone ?? "default"],
                  )}
                >
                  {item.value}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const STEP_STYLES: Record<WorkflowStepState, { dot: string; title: string; line: string }> = {
  done: {
    dot: "border-success/40 bg-success/15 text-success",
    title: "text-success",
    line: "bg-success/30",
  },
  current: {
    dot: "border-sky-500/50 bg-sky-500/15 text-sky-400",
    title: "text-sky-400",
    line: "bg-border/60",
  },
  pending: {
    dot: "border-warning/40 bg-warning/15 text-warning",
    title: "text-warning",
    line: "bg-border/60",
  },
  failed: {
    dot: "border-destructive/40 bg-destructive/15 text-destructive",
    title: "text-destructive",
    line: "bg-border/60",
  },
  idle: {
    dot: "border-border/70 bg-muted/40 text-muted-foreground",
    title: "text-muted-foreground",
    line: "bg-border/60",
  },
};

export function WorkflowTimeline({ steps }: { steps: WorkflowStep[] }) {
  return (
    <div className="overflow-x-auto pb-1">
      <ol className="flex min-w-[1040px] items-start">
        {steps.map((step, index) => {
          const style = STEP_STYLES[step.state];
          return (
            <li
              key={step.title}
              className="relative flex min-w-0 flex-1 flex-col items-center px-2 text-center"
            >
              {index < steps.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={cn("absolute left-1/2 top-4 h-[2px] w-full", style.line)}
                />
              ) : null}
              <span
                className={cn(
                  "relative z-10 flex h-8 w-8 items-center justify-center rounded-full border text-[11px] font-bold",
                  style.dot,
                )}
              >
                {step.state === "done" ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : step.state === "failed" ? (
                  <AlertCircle className="h-4 w-4" />
                ) : step.state === "pending" ? (
                  <Clock className="h-4 w-4" />
                ) : (
                  index + 1
                )}
              </span>
              <span
                className={cn(
                  "mt-2 text-[11px] font-semibold leading-tight md:text-xs",
                  style.title,
                )}
              >
                {step.title}
              </span>
              <span className="mt-1 min-h-[2.25rem] text-[10px] leading-snug text-muted-foreground">
                {step.detail}
              </span>
              {step.timestamp ? (
                <span className="mt-0.5 text-[10px] text-muted-foreground/80">
                  {formatDateTime(step.timestamp)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const PROGRESS_BADGE_TONES: Record<ProgressStatusTone, string> = {
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  active: "border-sky-500/30 bg-sky-500/10 text-sky-400",
  idle: "border-border/70 bg-muted/30 text-muted-foreground",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
};

export function ProgressMilestones({ stages }: { stages: ProgressMilestone[] }) {
  return (
    <div className="flex w-full items-start">
      {stages.map((stage, index) => {
        const style = STEP_STYLES[stage.state];
        return (
          <div
            key={stage.key}
            className="relative flex min-w-0 flex-1 flex-col items-center px-1 text-center"
          >
            {index < stages.length - 1 ? (
              <span
                aria-hidden="true"
                className={cn("absolute left-1/2 top-4 h-[2px] w-full", style.line)}
              />
            ) : null}
            <span
              className={cn(
                "relative z-10 flex h-8 w-8 items-center justify-center rounded-full border text-[11px] font-bold",
                style.dot,
              )}
            >
              {stage.state === "done" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : stage.state === "failed" ? (
                <AlertCircle className="h-4 w-4" />
              ) : stage.state === "pending" ? (
                <Clock className="h-4 w-4" />
              ) : (
                index + 1
              )}
            </span>
            <span
              className={cn(
                "mt-2 text-[10px] font-semibold uppercase leading-tight tracking-wide md:text-[11px]",
                style.title,
              )}
            >
              {stage.name}
            </span>
            <span className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
              {stage.caption}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function SalesOrderStatusTracker({
  orderNumber,
  tracker,
}: {
  orderNumber: string;
  tracker: OrderProgressTracker;
}) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  return (
    <Card className="glass overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="group block w-full cursor-pointer p-4 text-left transition-colors hover:bg-primary/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60 md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-display text-base font-semibold tracking-tight text-foreground md:text-lg">
              Order Fulfilment Progress
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground md:text-xs">
              Live progress across order, dispatch and confirmed delivery.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md border border-border/60 bg-background/30 px-2 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
              {orderNumber}
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Status
            </span>
            <Badge
              variant="outline"
              className={cn(
                "px-3 py-1 text-xs font-semibold",
                PROGRESS_BADGE_TONES[tracker.statusTone],
              )}
            >
              {tracker.statusLabel}
            </Badge>
          </div>
        </div>

        <div className="mt-4">
          <ProgressMilestones stages={tracker.stages} />
        </div>

        <div className="mt-3 flex items-center justify-center gap-1.5 text-[11px] font-medium text-muted-foreground transition-colors group-hover:text-primary">
          <span>Click to view partial delivery progress</span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 transition-transform duration-300",
              expanded && "rotate-180",
            )}
          />
        </div>
      </button>

      <div
        id={panelId}
        aria-hidden={!expanded}
        className={cn(
          "grid transition-all duration-300 ease-out",
          expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="border-t border-border/50 px-4 pb-4 pt-4 md:px-5 md:pb-5">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Partial Delivery Breakdown</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {orderNumber} · {formatQty(tracker.orderedQty)} total ordered units
              </p>
            </div>

            <div className="mt-3 space-y-3">
              {tracker.dispatches.map((dispatch) => (
                <div
                  key={dispatch.invoiceId}
                  title={`Invoice ${dispatch.invoiceNumber}`}
                  className="rounded-xl border border-border/60 bg-background/30 p-3 sm:p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-baseline gap-1.5 font-mono text-xs font-semibold text-primary">
                        <span>Dispatch {dispatch.dispatchNo}</span>
                        <span className="font-medium text-muted-foreground">
                          {dispatch.invoiceNumber}
                        </span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {dispatch.subtitle}
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn("text-[10px]", PROGRESS_BADGE_TONES[dispatch.statusTone])}
                    >
                      {dispatch.statusLabel}
                    </Badge>
                  </div>
                  <div className="mt-3">
                    <ProgressMilestones stages={dispatch.stages} />
                  </div>
                </div>
              ))}

              {tracker.dispatches.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/70 bg-background/20 px-3 py-4 text-center text-[11px] text-muted-foreground">
                  No dispatches have been created yet.
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

export function ViewPdfButton({
  documents,
  onOpenDocuments,
}: {
  documents: BigfoxSalesOrderDocument[];
  onOpenDocuments: () => void;
}) {
  const primary = documents.find((doc) => doc.is_primary) ?? documents[0] ?? null;
  const signed = useBigfoxSignedUrl(primary?.storage_path ?? null);

  const handleClick = () => {
    if (!primary) {
      onOpenDocuments();
      return;
    }
    if (signed.isLoading) {
      toast.message("Preparing the secure PDF link…");
      return;
    }
    if (signed.data) {
      window.open(signed.data, "_blank", "noopener,noreferrer");
      return;
    }
    toast.error(
      signed.error
        ? errorText(signed.error, "Could not create a PDF link")
        : "Preparing PDF link, try again in a moment",
    );
  };

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleClick}
      disabled={!!primary && signed.isLoading}
      title={primary ? "Open the primary sales order PDF" : "Open the Documents tab"}
    >
      {!!primary && signed.isLoading ? (
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
      ) : (
        <FileText className="mr-1.5 h-3.5 w-3.5" />
      )}
      View PDF
    </Button>
  );
}

function SealedDocPreview({ path, fileName }: { path: string; fileName: string }) {
  const signed = useBigfoxSignedUrl(path);
  if (signed.isLoading) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border/60 bg-background/30">
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      </div>
    );
  }
  if (signed.error || !signed.data) {
    return (
      <div className="flex h-48 flex-col items-center justify-center gap-1 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-center text-xs text-destructive">
        <AlertCircle className="h-4 w-4" />
        <span>
          Preview unavailable. {errorText(signed.error, "The secure link could not be created.")}
        </span>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <object
        data={signed.data}
        type="application/pdf"
        title={fileName}
        className="h-52 w-full rounded-lg border border-border/60 bg-background"
      >
        <div className="flex h-full items-center justify-center p-4 text-center text-xs text-muted-foreground">
          This browser could not display the PDF inline.
        </div>
      </object>
      <Button size="sm" variant="outline" asChild>
        <a href={signed.data} target="_blank" rel="noreferrer">
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
          Open in new tab
        </a>
      </Button>
    </div>
  );
}

function InfoField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 break-words text-sm text-foreground">{children}</div>
    </div>
  );
}

function TriplicateInvoiceForm({
  order,
  invoice,
  documents,
  receipt,
  canManage,
  roleName,
  onOpenInvoice,
}: {
  order: BigfoxSalesOrder;
  invoice: BigfoxSalesOrderInvoice;
  documents: BigfoxInvoiceDocument[];
  receipt: BigfoxInvoiceReceipt | null;
  canManage: boolean;
  roleName: string | null;
  onOpenInvoice: () => void;
}) {
  const registerMutation = useRegisterBigfoxInvoiceDocument();
  const confirmMutation = useConfirmBigfoxTriplicateReceipt();
  const fileRef = useRef<HTMLInputElement>(null);
  const [sealedFile, setSealedFile] = useState<File | null>(null);
  const [sealedBusy, setSealedBusy] = useState(false);
  const [receivedDate, setReceivedDate] = useState(todayIso());
  const [receivedBy, setReceivedBy] = useState("");
  const [confirmedQty, setConfirmedQty] = useState("");
  const [verifiedDocument, setVerifiedDocument] = useState<string | null>(null);
  const [receiptNotes, setReceiptNotes] = useState("");

  const sealedDoc = currentDocument(documents, "triplicate_sealed");
  const initialTriplicate = currentDocument(documents, "triplicate");
  const status = triplicateStatusMeta(invoice, receipt, sealedDoc);
  const effectiveReceivedBy = receivedBy || roleName || "";
  const remaining = invoice.invoiced_qty - (receipt?.confirmed_qty ?? 0);
  const sealVerified = !!sealedDoc && verifiedDocument === sealedDoc.id;
  const needsUpload = !sealedDoc || sealedDoc.id === receipt?.document_id;

  const canConfirm =
    canManage &&
    invoice.status === "active" &&
    remaining > 0 &&
    !needsUpload &&
    !!sealedDoc &&
    sealVerified &&
    effectiveReceivedBy.trim().length > 0;

  const handleUploadSealed = async () => {
    if (!sealedFile || sealedBusy) return;
    setSealedBusy(true);
    try {
      const uploaded = await uploadBigfoxInvoicePdf(
        order.branch_id,
        order.id,
        "triplicate_sealed",
        sealedFile,
      );
      await registerMutation.mutateAsync({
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
      if (fileRef.current) fileRef.current.value = "";
    } catch (e) {
      toast.error(errorText(e, "Upload failed"));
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
    if (!effectiveReceivedBy.trim()) {
      toast.error("Enter who received the returned triplicate");
      return;
    }
    const qtyValue = Number(confirmedQty || remaining);
    if (!Number.isInteger(qtyValue) || qtyValue <= 0 || qtyValue > remaining || needsUpload) {
      toast.error("Check the sealed PDF and remaining quantity");
      return;
    }
    try {
      const result = await confirmMutation.mutateAsync({
        invoiceId: invoice.id,
        orderId: order.id,
        documentId: sealedDoc.id,
        receivedDate,
        receivedBy: effectiveReceivedBy.trim(),
        confirmedQty: qtyValue,
        notes: receiptNotes.trim() || null,
        idempotencyKey: sealedDoc.id,
      });
      if (result?.idempotent) {
        toast.message("Delivery already recorded");
      } else {
        toast.success("Delivery recorded · Stock unchanged");
      }
      setVerifiedDocument(null);
      setConfirmedQty("");
      setReceiptNotes("");
    } catch (e) {
      toast.error(errorText(e, "Could not confirm triplicate receipt"));
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-border/60 bg-background/30 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">Triplicate status</span>
          <Badge variant="outline" className={status.className} title={status.title}>
            {status.label}
          </Badge>
        </div>
        {initialTriplicate ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Initial triplicate is preserved as the original upload.
          </p>
        ) : (
          <p className="mt-2 text-[11px] text-warning">
            Upload the initial Triplicate Invoice before recording the returned sealed copy.
          </p>
        )}
      </div>

      {receipt && remaining <= 0 ? (
        <div className="space-y-3 rounded-lg border border-success/30 bg-success/5 p-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-success">
            <CheckCircle2 className="h-4 w-4" />
            Triplicate Received – Delivery Confirmed
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <InfoField label="Receipt reference">{receipt.receipt_reference}</InfoField>
            <InfoField label="Received date">{formatDateDisplay(receipt.received_date)}</InfoField>
            <InfoField label="Received by">{receipt.received_by_name || "—"}</InfoField>
            <InfoField label="Confirmed quantity">{formatQty(receipt.confirmed_qty)}</InfoField>
            <InfoField label="Confirmed at">{formatDateTime(receipt.confirmed_at)}</InfoField>
            <InfoField label="Invoice">{invoice.invoice_number}</InfoField>
          </div>
          {receipt.notes ? <p className="text-muted-foreground">Notes: {receipt.notes}</p> : null}
          {sealedDoc ? (
            <div className="space-y-2 border-t border-success/20 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">Sealed triplicate document</span>
                <Badge
                  variant="outline"
                  className="border-success/30 bg-success/10 text-[10px] text-success"
                >
                  {formatBytes(sealedDoc.size_bytes)}
                </Badge>
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {sealedDoc.file_name} · {formatDateTime(sealedDoc.uploaded_at)}
              </p>
              <SealedDocPreview path={sealedDoc.storage_path} fileName={sealedDoc.file_name} />
            </div>
          ) : null}
          <p className="text-[11px] text-muted-foreground">
            Delivery complete. Stock was accounted for at invoicing.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-2 rounded-lg border border-border/60 bg-background/30 p-3">
            <Label htmlFor={`sealed-file-${invoice.id}`} className="text-xs">
              {remaining} pending ·{" "}
              {needsUpload ? "Upload a new sealed triplicate PDF" : "Sealed triplicate PDF"}
            </Label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                id={`sealed-file-${invoice.id}`}
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                disabled={!canManage || sealedBusy || invoice.status !== "active"}
                onChange={(event) => setSealedFile(event.target.files?.[0] ?? null)}
                className="min-w-0 flex-1 text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleUploadSealed()}
                disabled={!sealedFile || sealedBusy || !canManage || invoice.status !== "active"}
              >
                {sealedBusy ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="mr-1.5 h-3.5 w-3.5" />
                )}
                {sealedDoc ? "Upload new sealed version" : "Upload sealed triplicate"}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Versioned upload; previous sealed copies are never overwritten.
            </p>
          </div>

          <div className="space-y-2 rounded-lg border border-border/60 bg-background/30 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Uploaded sealed triplicate preview
              </span>
              {sealedDoc ? (
                <Badge
                  variant="outline"
                  className="border-success/30 bg-success/10 text-[10px] text-success"
                >
                  {formatBytes(sealedDoc.size_bytes)}
                </Badge>
              ) : null}
            </div>
            {sealedDoc ? (
              <>
                <p className="truncate text-[11px] text-muted-foreground">
                  {sealedDoc.file_name} · {formatDateTime(sealedDoc.uploaded_at)}
                </p>
                <SealedDocPreview path={sealedDoc.storage_path} fileName={sealedDoc.file_name} />
              </>
            ) : (
              <div className="flex min-h-[110px] items-center justify-center rounded-lg border border-dashed border-border/70 bg-background/20 p-4 text-center text-xs text-muted-foreground">
                No sealed triplicate uploaded yet.
              </div>
            )}
          </div>

          {invoice.status !== "active" ? (
            <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
              This invoice is cancelled; triplicate verification is disabled.
            </p>
          ) : (
            <div className="space-y-3 rounded-lg border border-border/60 bg-background/30 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  Accounts verification
                </div>
                <Badge
                  variant="outline"
                  className={
                    sealedDoc
                      ? "border-sky-500/30 bg-sky-500/10 text-sky-400"
                      : "border-warning/30 bg-warning/10 text-warning"
                  }
                >
                  {needsUpload ? "Awaiting sealed copy" : "Awaiting confirmation"}
                </Badge>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor={`received-date-${invoice.id}`} className="text-[11px]">
                    Received date
                  </Label>
                  <Input
                    id={`received-date-${invoice.id}`}
                    type="date"
                    value={receivedDate}
                    max={todayIso()}
                    onChange={(event) => setReceivedDate(event.target.value)}
                    disabled={!canManage}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`received-by-${invoice.id}`} className="text-[11px]">
                    Received by
                  </Label>
                  <Input
                    id={`received-by-${invoice.id}`}
                    value={effectiveReceivedBy}
                    placeholder="Accounts team member"
                    onChange={(event) => setReceivedBy(event.target.value)}
                    disabled={!canManage}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`confirmed-qty-${invoice.id}`} className="text-[11px]">
                    Confirmed qty (max {formatQty(remaining)})
                  </Label>
                  <Input
                    id={`confirmed-qty-${invoice.id}`}
                    type="number"
                    min="1"
                    max={remaining}
                    placeholder={String(remaining)}
                    value={confirmedQty}
                    onChange={(event) => setConfirmedQty(event.target.value)}
                    disabled={!canManage}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor={`receipt-notes-${invoice.id}`} className="text-[11px]">
                  Notes (optional)
                </Label>
                <Textarea
                  id={`receipt-notes-${invoice.id}`}
                  value={receiptNotes}
                  onChange={(event) => setReceiptNotes(event.target.value)}
                  disabled={!canManage}
                  rows={2}
                />
              </div>

              <label className="flex items-start gap-2 rounded-lg border border-border/60 bg-background/40 p-3 text-xs">
                <Checkbox
                  disabled={needsUpload || !canManage}
                  checked={sealVerified}
                  onCheckedChange={(value) =>
                    setVerifiedDocument(value === true ? (sealedDoc?.id ?? null) : null)
                  }
                />
                <span>
                  I have manually verified the customer&apos;s company seal on the returned
                  triplicate. This confirms only the quantity received. Stock stays unchanged.
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => void handleConfirmReceipt()}
                  disabled={!canConfirm || confirmMutation.isPending}
                >
                  {confirmMutation.isPending ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <PackageCheck className="mr-1.5 h-4 w-4" />
                  )}
                  Confirm Triplicate Receipt
                </Button>
                <Button size="sm" variant="outline" onClick={onOpenInvoice}>
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  Open invoice detail
                </Button>
              </div>

              {!canManage ? (
                <p className="text-[11px] text-muted-foreground">
                  Only an Accounts Team member can upload the sealed triplicate or confirm receipt.
                </p>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function formatDateDisplay(value: string | null | undefined) {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
}

export function TriplicateVerificationCard({
  order,
  activeInvoices,
  receipts,
  invoiceDocuments,
  canManage,
  roleName,
  dispatchNumberById,
  canCreateInvoice,
  onCreateInvoice,
  onOpenInvoice,
  invoicesError,
  receiptsError,
  invoiceDocumentsError,
}: {
  order: BigfoxSalesOrder;
  activeInvoices: BigfoxSalesOrderInvoice[];
  receipts: BigfoxInvoiceReceipt[];
  invoiceDocuments: BigfoxInvoiceDocument[];
  canManage: boolean;
  roleName: string | null;
  dispatchNumberById: Map<string, string>;
  canCreateInvoice: boolean;
  onCreateInvoice: () => void;
  onOpenInvoice: (invoiceId: string) => void;
  invoicesError?: unknown;
  receiptsError?: unknown;
  invoiceDocumentsError?: unknown;
}) {
  const [selectedInvoiceId, setSelectedInvoiceId] = useState("");
  const docsByInvoice = useMemo(() => {
    const map = new Map<string, BigfoxInvoiceDocument[]>();
    for (const doc of invoiceDocuments) {
      const list = map.get(doc.invoice_id) ?? [];
      list.push(doc);
      map.set(doc.invoice_id, list);
    }
    return map;
  }, [invoiceDocuments]);

  const pendingInvoices = activeInvoices.filter(
    (invoice) =>
      !receipts.some(
        (receipt) =>
          receipt.invoice_id === invoice.id && receipt.confirmed_qty >= invoice.invoiced_qty,
      ),
  );
  const defaultInvoice =
    pendingInvoices.find((invoice) =>
      currentDocument(docsByInvoice.get(invoice.id) ?? [], "triplicate_sealed"),
    ) ??
    pendingInvoices[0] ??
    activeInvoices[0] ??
    null;
  const selectedInvoice =
    activeInvoices.find((invoice) => invoice.id === selectedInvoiceId) ?? defaultInvoice;
  const selectedReceipt = selectedInvoice
    ? (receipts.find((receipt) => receipt.invoice_id === selectedInvoice.id) ?? null)
    : null;
  const selectedDocs = selectedInvoice ? (docsByInvoice.get(selectedInvoice.id) ?? []) : [];
  const verifiedCount = activeInvoices.length - pendingInvoices.length;
  const fullPagePath = `/bigfox-sales-orders/${order.id}/triplicate-verification`;

  return (
    <Card className="glass h-full">
      <CardHeader className="space-y-2 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-primary" />
              Accounts Triplicate Verification
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Sealed triplicate receipt and accounts confirmation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={
                activeInvoices.length > 0 && verifiedCount === activeInvoices.length
                  ? "border-success/30 bg-success/10 text-[10px] text-success"
                  : "border-border/70 bg-muted/30 text-[10px] text-muted-foreground"
              }
            >
              {verifiedCount} / {activeInvoices.length} verified
            </Badge>
            <Link
              to={fullPagePath}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition hover:border-primary/50 hover:text-primary"
            >
              Full page
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <QueryErrorNotice label="Could not load invoices." error={invoicesError} />
        <QueryErrorNotice label="Could not load receipts." error={receiptsError} />
        <QueryErrorNotice label="Could not load invoice documents." error={invoiceDocumentsError} />

        {activeInvoices.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border/70 bg-background/20 px-4 py-8 text-center">
            <FileText className="h-8 w-8 text-muted-foreground/60" />
            <div>
              <p className="text-sm font-medium text-foreground">No invoices to verify yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Raise an invoice against an order line to begin triplicate verification.
              </p>
            </div>
            {canManage ? (
              <Button size="sm" onClick={onCreateInvoice} disabled={!canCreateInvoice}>
                Create invoice
              </Button>
            ) : null}
          </div>
        ) : selectedInvoice ? (
          <>
            {activeInvoices.length > 1 ? (
              <div className="space-y-1">
                <Label htmlFor="triplicate-invoice-select" className="text-[11px]">
                  Invoice / dispatch
                </Label>
                <Select value={selectedInvoice.id} onValueChange={setSelectedInvoiceId}>
                  <SelectTrigger id="triplicate-invoice-select">
                    <SelectValue placeholder="Select an invoice" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeInvoices.map((invoice) => {
                      const receipt = receipts.find((item) => item.invoice_id === invoice.id);
                      const dispatchNo = dispatchNumberById.get(invoice.id) ?? "—";
                      return (
                        <SelectItem key={invoice.id} value={invoice.id}>
                          {invoice.invoice_number} · {dispatchNo} ·{" "}
                          {receipt
                            ? receipt.confirmed_qty < invoice.invoiced_qty
                              ? "Partial"
                              : "Received"
                            : "Pending"}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div className="grid gap-3 rounded-lg border border-border/60 bg-background/30 p-3 sm:grid-cols-3">
              <InfoField label="Invoice no.">
                <span className="font-mono text-xs font-semibold">
                  {selectedInvoice.invoice_number}
                </span>
              </InfoField>
              <InfoField label="Dispatch no.">
                <span className="font-mono text-xs font-semibold">
                  {dispatchNumberById.get(selectedInvoice.id) ?? "—"}
                </span>
              </InfoField>
              <InfoField label="Triplicate status">
                <Badge
                  variant="outline"
                  className={triplicateClass(selectedInvoice, selectedReceipt)}
                >
                  {triplicateLabel(selectedInvoice, selectedReceipt)}
                </Badge>
              </InfoField>
            </div>

            <TriplicateInvoiceForm
              key={`${selectedInvoice.id}-${selectedReceipt?.id}`}
              order={order}
              invoice={selectedInvoice}
              documents={selectedDocs}
              receipt={selectedReceipt}
              canManage={canManage}
              roleName={roleName}
              onOpenInvoice={() => onOpenInvoice(selectedInvoice.id)}
            />
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
