import { ExternalLink, Eye, FileText, Loader2, Plus, Receipt, Truck } from "lucide-react";

import { BigfoxDocumentButton } from "@/components/BigfoxDocumentButton";
import { DocPill, FullPageLink, QueryErrorNotice } from "@/components/BigfoxOrderWidgets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useBigfoxSignedUrl } from "@/hooks/useBigfoxSalesOrders";
import type {
  BigfoxInvoiceDocument,
  BigfoxInvoiceReceipt,
  BigfoxSalesOrderInvoice,
  BigfoxSalesOrderLine,
} from "@/lib/bigfox-sales-order";
import {
  currentDocument,
  ewayClass,
  ewayLabel,
  ewayState,
  INVOICE_DOCUMENT_LABELS,
  INVOICE_DOCUMENT_SHORT,
  invoiceStatusClass,
  invoiceStatusLabel,
} from "@/lib/bigfox-invoice";
import { formatBytes, formatDate, formatInr, formatQty } from "@/lib/bigfox-format";
import {
  dispatchStatusMeta,
  invoiceLineLabel,
  triplicateStatusMeta,
} from "@/lib/bigfox-order-view";
import type { Product } from "@/lib/types";
import { cn } from "@/lib/utils";

type BigfoxDispatchInvoicesTabProps = {
  orderId: string;
  invoices: BigfoxSalesOrderInvoice[];
  invoiceDocuments: BigfoxInvoiceDocument[];
  invoiceDocsByInvoiceId: Map<string, BigfoxInvoiceDocument[]>;
  receiptsByInvoiceId: Map<string, BigfoxInvoiceReceipt>;
  linesById: Map<string, BigfoxSalesOrderLine>;
  productsById: Map<string, Product>;
  dispatchNumberById: Map<string, string>;
  threshold: number;
  invoicesLoading: boolean;
  invoicesError: unknown;
  receiptsLoading: boolean;
  receiptsError: unknown;
  invoiceDocsLoading: boolean;
  invoiceDocsError: unknown;
  canManage: boolean;
  canCreateInvoice: boolean;
  onCreateInvoice: () => void;
  onOpenInvoice: (invoiceId: string) => void;
};

function InvoiceDocPreview({
  path,
  fileName,
  mimeType,
}: {
  path: string;
  fileName: string;
  mimeType: string;
}) {
  const signed = useBigfoxSignedUrl(path);

  if (signed.isLoading) {
    return (
      <div className="flex h-28 items-center justify-center rounded-lg border border-border/60 bg-background/30">
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
      </div>
    );
  }
  if (signed.error || !signed.data) {
    return (
      <div className="flex h-28 flex-col items-center justify-center gap-1 rounded-lg border border-border/60 bg-background/20 p-2 text-center text-[10px] text-muted-foreground">
        <FileText className="h-4 w-4 text-muted-foreground/70" />
        <span>Preview unavailable</span>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border/60 bg-background/30">
      <object
        data={signed.data}
        type={mimeType || "application/pdf"}
        title={fileName}
        className="h-28 w-full"
      >
        <div className="flex h-full items-center justify-center p-2 text-center text-[10px] text-muted-foreground">
          This browser could not display the file inline.
        </div>
      </object>
    </div>
  );
}

function InvoiceDocumentPanel({
  type,
  doc,
  eway,
  threshold,
  receipt,
}: {
  type: "original" | "triplicate" | "eway_bill";
  doc: BigfoxInvoiceDocument | null;
  eway: ReturnType<typeof ewayState>;
  threshold: number;
  receipt?: BigfoxInvoiceReceipt | null;
}) {
  const isEway = type === "eway_bill";
  const description =
    type === "triplicate"
      ? doc
        ? INVOICE_DOCUMENT_LABELS[doc.document_type]
        : INVOICE_DOCUMENT_LABELS.triplicate_sealed
      : INVOICE_DOCUMENT_LABELS[type];
  const missingMessage = isEway
    ? eway === "required"
      ? "Required before dispatch — upload on the invoice detail page."
      : `Not required for this invoice (below ${formatInr(threshold)}).`
    : "Not uploaded yet — upload on the invoice detail page.";

  return (
    <div className="flex flex-col rounded-xl border border-border/60 bg-background/25 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-foreground">{INVOICE_DOCUMENT_SHORT[type]}</p>
          <p className="mt-0.5 text-[10px] text-muted-foreground">{description}</p>
        </div>
        <div className="shrink-0">
          {doc ? (
            <DocPill doc={doc} />
          ) : isEway ? (
            <Badge
              variant="outline"
              className={cn("whitespace-nowrap text-[10px] font-semibold", ewayClass(eway))}
            >
              {ewayLabel(eway)}
            </Badge>
          ) : (
            <DocPill doc={null} missingLabel="Not Uploaded" />
          )}
        </div>
      </div>

      {doc ? (
        <>
          <div className="mt-3">
            <InvoiceDocPreview
              path={doc.storage_path}
              fileName={doc.file_name}
              mimeType={doc.mime_type}
            />
          </div>
          <div className="mt-2.5 min-w-0">
            <p className="truncate text-[11px] font-medium text-foreground" title={doc.file_name}>
              {doc.file_name}
            </p>
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              {formatBytes(doc.size_bytes)} · {formatDate(doc.uploaded_at)}
            </p>
            {type === "triplicate" && receipt ? (
              <p className="mt-1 break-words text-[10px] font-medium text-success">
                Manual approval confirmed · {receipt.receipt_reference}
              </p>
            ) : null}
          </div>
          <div className="mt-auto pt-3">
            <BigfoxDocumentButton path={doc.storage_path} label="Open file" />
          </div>
        </>
      ) : (
        <div className="mt-3 flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 bg-background/20 p-4 text-center">
          <p className="text-[11px] leading-snug text-muted-foreground">{missingMessage}</p>
        </div>
      )}
    </div>
  );
}

function InvoiceDocumentsBlock({
  invoice,
  docs,
  dispatchNo,
  productLabel,
  threshold,
  receipt,
  onOpenInvoice,
}: {
  invoice: BigfoxSalesOrderInvoice;
  docs: BigfoxInvoiceDocument[];
  dispatchNo: string;
  productLabel: string;
  threshold: number;
  receipt: BigfoxInvoiceReceipt | null;
  onOpenInvoice: (invoiceId: string) => void;
}) {
  const eway = ewayState(invoice, docs, threshold);
  const triplicateDoc =
    currentDocument(docs, "triplicate_sealed") ?? currentDocument(docs, "triplicate");

  return (
    <section className="rounded-xl border border-border/60 bg-background/25 p-3 sm:p-4">
      <div className="flex flex-col gap-3 border-b border-border/50 pb-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-foreground">
              {invoice.invoice_number}
            </span>
            <Badge
              variant="outline"
              className="border-border/70 bg-muted/20 font-mono text-[10px] text-muted-foreground"
            >
              Dispatch {dispatchNo}
            </Badge>
            <Badge
              variant="outline"
              className={cn("text-[10px] font-semibold", invoiceStatusClass(invoice))}
            >
              {invoiceStatusLabel(invoice)}
            </Badge>
            <Badge variant="outline" className={cn("text-[10px] font-semibold", ewayClass(eway))}>
              E-Way Bill: {ewayLabel(eway)}
            </Badge>
          </div>
          <p className="mt-1.5 break-words text-sm font-medium text-foreground">{productLabel}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span>
              Amount{" "}
              <span className="font-semibold tabular-nums text-foreground">
                {formatInr(invoice.total_amount)}
              </span>
            </span>
            <span>
              Invoice date{" "}
              <span className="text-foreground/90">{formatDate(invoice.invoice_date)}</span>
            </span>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => onOpenInvoice(invoice.id)}
        >
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
          Open invoice detail
        </Button>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <InvoiceDocumentPanel
          type="original"
          doc={currentDocument(docs, "original")}
          eway={eway}
          threshold={threshold}
        />
        <InvoiceDocumentPanel
          type="triplicate"
          doc={triplicateDoc}
          eway={eway}
          threshold={threshold}
          receipt={receipt}
        />
        <InvoiceDocumentPanel
          type="eway_bill"
          doc={currentDocument(docs, "eway_bill")}
          eway={eway}
          threshold={threshold}
        />
      </div>
    </section>
  );
}

export function BigfoxDispatchInvoicesTab({
  orderId,
  invoices,
  invoiceDocuments,
  invoiceDocsByInvoiceId,
  receiptsByInvoiceId,
  linesById,
  productsById,
  dispatchNumberById,
  threshold,
  invoicesLoading,
  invoicesError,
  receiptsLoading,
  receiptsError,
  invoiceDocsLoading,
  invoiceDocsError,
  canManage,
  canCreateInvoice,
  onCreateInvoice,
  onOpenInvoice,
}: BigfoxDispatchInvoicesTabProps) {
  const registerLoading = invoicesLoading || receiptsLoading || invoiceDocsLoading;
  const registerError = invoicesError
    ? { label: "Could not load invoices.", error: invoicesError }
    : receiptsError
      ? { label: "Could not load delivery confirmations.", error: receiptsError }
      : invoiceDocsError
        ? { label: "Could not load invoice documents.", error: invoiceDocsError }
        : null;
  const documentsLoading = invoicesLoading || invoiceDocsLoading;
  const documentsError = invoicesError
    ? { label: "Could not load invoices.", error: invoicesError }
    : invoiceDocsError
      ? { label: "Could not load invoice documents.", error: invoiceDocsError }
      : null;

  const records = invoices.map((invoice) => {
    const docs = invoiceDocsByInvoiceId.get(invoice.id) ?? [];
    const receipt = receiptsByInvoiceId.get(invoice.id) ?? null;
    const eway = ewayState(invoice, docs, threshold);
    const dispatchMeta = dispatchStatusMeta(invoice, receipt, eway);
    const sealedTriplicateDoc = currentDocument(docs, "triplicate_sealed");
    const initialTriplicateDoc = currentDocument(docs, "triplicate");
    const triplicateDoc = sealedTriplicateDoc ?? initialTriplicateDoc;
    const triplicateMeta = triplicateStatusMeta(invoice, receipt, sealedTriplicateDoc);
    const dispatchNo = dispatchNumberById.get(invoice.id) ?? "—";
    return {
      invoice,
      docs,
      dispatchNo,
      receipt,
      productLabel: invoiceLineLabel(invoice, linesById, productsById),
      originalDoc: currentDocument(docs, "original"),
      triplicateDoc,
      dispatchMeta,
      triplicateMeta,
    };
  });

  return (
    <div className="min-w-0 space-y-4">
      <Card className="glass overflow-hidden">
        <CardHeader className="flex flex-col gap-3 space-y-0 px-4 pb-3 pt-4 md:px-5 md:pt-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <Receipt className="h-4 w-4 text-primary" />
              Dispatch &amp; Invoice Register
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Every partial dispatch is shown separately and is never merged.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <FullPageLink
                to={`/bigfox-sales-orders/${orderId}/invoices`}
                label="Invoice register"
              />
              <FullPageLink to={`/bigfox-sales-orders/${orderId}/delivery`} label="Delivery" />
              <FullPageLink
                to={`/bigfox-sales-orders/${orderId}/partial-delivery`}
                label="Partial delivery"
              />
            </div>
          </div>
          <Badge
            variant="outline"
            className="self-start whitespace-nowrap border-border/70 bg-muted/20 text-[10px] text-muted-foreground"
          >
            {invoices.length} dispatch record{invoices.length === 1 ? "" : "s"}
          </Badge>
        </CardHeader>
        <CardContent className="p-0">
          {registerLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : registerError ? (
            <div className="p-4">
              <QueryErrorNotice label={registerError.label} error={registerError.error} />
            </div>
          ) : invoices.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
              <Truck className="h-8 w-8 text-muted-foreground/60" />
              <div>
                <p className="text-sm font-medium text-foreground">No dispatches yet</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Each invoice creates one invoice-backed dispatch record for this order.
                </p>
              </div>
              {canManage ? (
                <Button size="sm" onClick={onCreateInvoice} disabled={!canCreateInvoice}>
                  <Plus className="mr-1.5 h-4 w-4" />
                  Create Invoice
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[1120px] text-sm">
                  <thead className="bg-muted/25 text-[10px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        Dispatch / Date
                      </th>
                      <th className="px-3 py-2.5 text-left font-medium">Product</th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">
                        Quantity
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        Invoice
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        Original
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        Triplicate
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        Dispatch Status
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-left font-medium">
                        Triplicate Status
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">
                        Details
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((record) => {
                      const { invoice } = record;
                      return (
                        <tr
                          key={invoice.id}
                          className="border-t border-border/40 align-top transition-colors hover:bg-muted/[0.12]"
                        >
                          <td className="whitespace-nowrap px-3 py-3">
                            <div className="font-mono text-xs font-semibold text-primary">
                              {record.dispatchNo}
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {formatDate(invoice.invoice_date)}
                            </div>
                          </td>
                          <td className="max-w-[220px] px-3 py-3">
                            <span
                              className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground"
                              title={record.productLabel}
                            >
                              {record.productLabel}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-right font-medium tabular-nums text-foreground">
                            {formatQty(invoice.invoiced_qty)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3">
                            <button
                              type="button"
                              onClick={() => onOpenInvoice(invoice.id)}
                              title="Open invoice detail"
                              className="text-left font-mono text-xs font-semibold text-foreground transition hover:text-primary"
                            >
                              {invoice.invoice_number}
                            </button>
                            <div className="mt-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                              {formatInr(invoice.total_amount)}
                            </div>
                            <Badge
                              variant="outline"
                              className={cn(
                                "mt-1 text-[10px] font-semibold",
                                invoiceStatusClass(invoice),
                              )}
                            >
                              {invoiceStatusLabel(invoice)}
                            </Badge>
                          </td>
                          <td className="px-3 py-3">
                            <span title="Original invoice document">
                              <DocPill doc={record.originalDoc} missingLabel="Not Uploaded" />
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <span title="Triplicate invoice document">
                              <DocPill doc={record.triplicateDoc} missingLabel="Not Uploaded" />
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <Badge
                              variant="outline"
                              className={cn(
                                "whitespace-nowrap text-[10px] font-semibold",
                                record.dispatchMeta.className,
                              )}
                            >
                              {record.dispatchMeta.label}
                            </Badge>
                          </td>
                          <td className="px-3 py-3">
                            <Badge
                              variant="outline"
                              title={record.triplicateMeta.title}
                              className={cn(
                                "whitespace-nowrap text-[10px] font-semibold",
                                record.triplicateMeta.className,
                              )}
                            >
                              {record.triplicateMeta.label}
                            </Badge>
                          </td>
                          <td className="px-3 py-3 text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onOpenInvoice(invoice.id)}
                              title="Open invoice and dispatch details"
                            >
                              <Eye className="mr-1.5 h-3.5 w-3.5" />
                              Open
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2.5 p-3 md:hidden">
                {records.map((record) => {
                  const { invoice } = record;
                  return (
                    <article
                      key={invoice.id}
                      className="rounded-xl border border-border/60 bg-background/25 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
                              <Truck className="h-3 w-3" />
                              {record.dispatchNo}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {formatDate(invoice.invoice_date)}
                            </span>
                          </div>
                          <p className="mt-1.5 break-words text-sm font-semibold leading-snug text-foreground">
                            {record.productLabel}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="text-[9px] uppercase tracking-wide text-muted-foreground">
                            Dispatch status
                          </span>
                          <Badge
                            variant="outline"
                            className={cn(
                              "whitespace-nowrap text-[10px] font-semibold",
                              record.dispatchMeta.className,
                            )}
                          >
                            {record.dispatchMeta.label}
                          </Badge>
                        </div>
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px]">
                        <div className="rounded-lg border border-border/50 bg-background/20 p-2">
                          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Quantity
                          </p>
                          <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                            {formatQty(invoice.invoiced_qty)}
                          </p>
                        </div>
                        <div className="rounded-lg border border-border/50 bg-background/20 p-2">
                          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Invoice
                          </p>
                          <button
                            type="button"
                            onClick={() => onOpenInvoice(invoice.id)}
                            className="mt-0.5 block text-left font-mono text-xs font-semibold text-foreground transition hover:text-primary"
                          >
                            {invoice.invoice_number}
                          </button>
                          <p className="mt-0.5 tabular-nums text-muted-foreground">
                            {formatInr(invoice.total_amount)}
                          </p>
                          <Badge
                            variant="outline"
                            className={cn(
                              "mt-1 text-[10px] font-semibold",
                              invoiceStatusClass(invoice),
                            )}
                          >
                            {invoiceStatusLabel(invoice)}
                          </Badge>
                        </div>
                        <div>
                          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Original
                          </p>
                          <div className="mt-1">
                            <span title="Original invoice document">
                              <DocPill doc={record.originalDoc} missingLabel="Not Uploaded" />
                            </span>
                          </div>
                        </div>
                        <div>
                          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Triplicate
                          </p>
                          <div className="mt-1">
                            <span title="Triplicate invoice document">
                              <DocPill doc={record.triplicateDoc} missingLabel="Not Uploaded" />
                            </span>
                          </div>
                        </div>
                        <div className="col-span-2 flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/20 p-2">
                          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Triplicate status
                          </span>
                          <Badge
                            variant="outline"
                            title={record.triplicateMeta.title}
                            className={cn(
                              "whitespace-nowrap text-[10px] font-semibold",
                              record.triplicateMeta.className,
                            )}
                          >
                            {record.triplicateMeta.label}
                          </Badge>
                        </div>
                      </div>

                      <div className="mt-3 flex justify-end border-t border-border/40 pt-2.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onOpenInvoice(invoice.id)}
                          title="Open invoice and dispatch details"
                        >
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                          Open
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>

              <p className="border-t border-border/50 px-4 py-2.5 text-[11px] text-muted-foreground">
                Each partial dispatch is tracked independently as its own invoice-backed record and
                is never merged with another dispatch.
              </p>
            </>
          )}
        </CardContent>
      </Card>

      <Card className="glass overflow-hidden">
        <CardHeader className="flex flex-col gap-2 space-y-0 px-4 pb-3 pt-4 sm:flex-row sm:items-start sm:justify-between md:px-5 md:pt-5">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-primary" />
              Invoice Documents
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Original and Triplicate documents stay associated with their invoice. E-Way Bill is
              required only at or above {formatInr(threshold)}.
            </p>
          </div>
          <Badge
            variant="outline"
            className="self-start whitespace-nowrap border-border/70 bg-muted/20 text-[10px] text-muted-foreground"
          >
            {invoiceDocuments.length} document{invoiceDocuments.length === 1 ? "" : "s"}
          </Badge>
        </CardHeader>
        <CardContent className="p-0">
          {documentsLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : documentsError ? (
            <div className="p-4">
              <QueryErrorNotice label={documentsError.label} error={documentsError.error} />
            </div>
          ) : invoices.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">
              No invoices have been raised, so there are no invoice documents yet.
            </p>
          ) : (
            <div className="space-y-4 p-3 sm:p-4 md:p-5">
              {records.map((record) => (
                <InvoiceDocumentsBlock
                  key={record.invoice.id}
                  invoice={record.invoice}
                  docs={record.docs}
                  dispatchNo={record.dispatchNo}
                  productLabel={record.productLabel}
                  threshold={threshold}
                  receipt={record.receipt}
                  onOpenInvoice={onOpenInvoice}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
