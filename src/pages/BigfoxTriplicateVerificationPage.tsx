import { useMemo } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  Loader2,
  Receipt,
  ShieldCheck,
} from "lucide-react";

import { BigfoxDocumentButton } from "@/components/BigfoxDocumentButton";
import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { useBigfoxSalesOrder } from "@/hooks/useBigfoxSalesOrders";
import {
  useBigfoxOrderInvoiceDocuments,
  useBigfoxOrderInvoices,
  useBigfoxOrderReceipts,
} from "@/hooks/useBigfoxInvoices";
import type { BigfoxInvoiceDocument, BigfoxInvoiceDocumentType } from "@/lib/bigfox-sales-order";
import {
  currentDocument,
  INVOICE_DOCUMENT_SHORT,
  invoiceStatusClass,
  invoiceStatusLabel,
  triplicateClass,
  triplicateLabel,
} from "@/lib/bigfox-invoice";
import { formatDate, formatDateTime, formatQty } from "@/lib/bigfox-format";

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

function DocPill({
  documents,
  type,
}: {
  documents: BigfoxInvoiceDocument[];
  type: BigfoxInvoiceDocumentType;
}) {
  const document = currentDocument(documents, type);
  return (
    <Badge
      variant="outline"
      className={`text-[10px] ${
        document
          ? "bg-success/10 text-success border-success/30"
          : "bg-muted/40 text-muted-foreground border-border"
      }`}
    >
      {INVOICE_DOCUMENT_SHORT[type]}
      {document ? "" : " missing"}
    </Badge>
  );
}

export default function BigfoxTriplicateVerificationPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);
  const documentsQuery = useBigfoxOrderInvoiceDocuments(orderId);

  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);
  const documents = useMemo(() => documentsQuery.data ?? [], [documentsQuery.data]);

  const documentsByInvoice = useMemo(() => {
    const map = new Map<string, BigfoxInvoiceDocument[]>();
    for (const document of documents) {
      const list = map.get(document.invoice_id) ?? [];
      list.push(document);
      map.set(document.invoice_id, list);
    }
    return map;
  }, [documents]);

  const receiptByInvoice = useMemo(() => {
    const map = new Map<string, (typeof receipts)[number]>();
    for (const receipt of receipts) map.set(receipt.invoice_id, receipt);
    return map;
  }, [receipts]);

  const activeInvoices = invoices.filter((invoice) => invoice.status === "active");

  const awaitingSealed = activeInvoices.filter((invoice) => {
    const sealed = currentDocument(documentsByInvoice.get(invoice.id) ?? [], "triplicate_sealed");
    const r = receiptByInvoice.get(invoice.id);
    return (
      (r?.confirmed_qty ?? 0) < invoice.invoiced_qty && (!sealed || sealed.id === r?.document_id)
    );
  }).length;

  const awaitingConfirmation = activeInvoices.filter((invoice) => {
    const sealed = currentDocument(documentsByInvoice.get(invoice.id) ?? [], "triplicate_sealed");
    const r = receiptByInvoice.get(invoice.id);
    return (r?.confirmed_qty ?? 0) < invoice.invoiced_qty && sealed && sealed.id !== r?.document_id;
  }).length;

  const confirmed = activeInvoices.filter(
    (invoice) => (receiptByInvoice.get(invoice.id)?.confirmed_qty ?? 0) >= invoice.invoiced_qty,
  ).length;

  const loading = invoicesQuery.isLoading || receiptsQuery.isLoading || documentsQuery.isLoading;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<ClipboardCheck className="h-7 w-7 text-primary" />}
      title="Triplicate Verification"
      description="The customer keeps the original and duplicate; the triplicate comes back with their company seal. Confirm each sealed copy to record the quantity delivered."
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => navigate(`/bigfox-sales-orders/${orderId}/invoices`)}
        >
          <Receipt className="mr-1.5 h-4 w-4" />
          Invoice register
        </Button>
      }
    >
      {(order) => (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Active Invoices" value={formatQty(activeInvoices.length)} />
            <Stat label="Awaiting Sealed Copy" value={formatQty(awaitingSealed)} />
            <Stat label="Awaiting Confirmation" value={formatQty(awaitingConfirmation)} />
            <Stat label="Delivery Confirmed" value={formatQty(confirmed)} />
          </div>

          <Card className="glass">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="h-4 w-4 text-primary" />
                Verification workflow
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm text-muted-foreground md:grid-cols-3">
              <div className="rounded-lg border border-border/60 bg-card/40 p-3">
                <p className="font-medium text-foreground">1. Upload the sealed copy</p>
                <p className="text-xs">
                  Upload the triplicate returned by the customer with their company seal.
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-card/40 p-3">
                <p className="font-medium text-foreground">2. Confirm the receipt</p>
                <p className="text-xs">
                  Record the received date, quantity and receiver against that sealed copy.
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-card/40 p-3">
                <p className="font-medium text-foreground">3. Delivery & stock</p>
                <p className="text-xs">
                  Stock was deducted at invoicing. Any unconfirmed balance stays pending.
                </p>
              </div>
            </CardContent>
          </Card>

          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
          ) : invoices.length === 0 ? (
            <Card className="glass">
              <CardContent className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  There are no invoices on {order.so_number}, so there is nothing to verify yet.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => navigate(`/bigfox-sales-orders/${order.id}/invoices`)}
                >
                  Open invoice register
                  <ArrowRight className="ml-1.5 h-4 w-4" />
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {invoices.map((invoice) => {
                const invoiceDocuments = documentsByInvoice.get(invoice.id) ?? [];
                const sealed = currentDocument(invoiceDocuments, "triplicate_sealed");
                const receipt = receiptByInvoice.get(invoice.id) ?? null;
                const isCancelled = invoice.status === "cancelled";
                return (
                  <Card key={invoice.id} className="glass">
                    <CardContent className="space-y-3 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-semibold text-foreground">
                              {invoice.invoice_number}
                            </span>
                            <Badge
                              variant="outline"
                              className={`text-[10px] ${invoiceStatusClass(invoice)}`}
                            >
                              {invoiceStatusLabel(invoice)}
                            </Badge>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {formatDate(invoice.invoice_date)} · Qty{" "}
                            {formatQty(invoice.invoiced_qty)} · Due copies: Original, Duplicate,
                            Triplicate
                          </p>
                        </div>
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${triplicateClass(invoice, receipt)}`}
                        >
                          {triplicateLabel(invoice, receipt)}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <DocPill documents={invoiceDocuments} type="original" />
                        <DocPill documents={invoiceDocuments} type="duplicate" />
                        <DocPill documents={invoiceDocuments} type="triplicate" />
                        <DocPill documents={invoiceDocuments} type="triplicate_sealed" />
                        <DocPill documents={invoiceDocuments} type="eway_bill" />
                      </div>

                      {receipt ? (
                        <div className="rounded-lg border border-success/30 bg-success/5 p-3 text-xs">
                          <p className="flex items-center gap-1.5 font-medium text-foreground">
                            <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                            Receipt {receipt.receipt_reference} · total confirmed{" "}
                            {formatQty(receipt.confirmed_qty)}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            Received {formatDate(receipt.received_date)} · recorded{" "}
                            {formatDateTime(receipt.confirmed_at)}
                            {receipt.received_by_name ? ` · by ${receipt.received_by_name}` : ""}
                          </p>
                          {receipt.notes ? (
                            <p className="mt-1 text-muted-foreground">{receipt.notes}</p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {sealed
                            ? "The sealed triplicate is uploaded. Confirm the receipt from the invoice page to record delivery."
                            : "Waiting for the customer to return the sealed triplicate. Upload it from the invoice page once it arrives."}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <BigfoxDocumentButton
                          path={sealed?.storage_path ?? null}
                          label="Open sealed copy"
                        />
                        {!isCancelled ? (
                          <Button
                            size="sm"
                            onClick={() =>
                              navigate(`/bigfox-sales-orders/${order.id}/invoices/${invoice.id}`)
                            }
                          >
                            <FileCheck2 className="mr-1.5 h-3.5 w-3.5" />
                            {receipt && receipt.confirmed_qty >= invoice.invoiced_qty
                              ? "View invoice"
                              : sealed && sealed.id !== receipt?.document_id
                                ? "Confirm receipt"
                                : "Upload sealed copy"}
                          </Button>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
