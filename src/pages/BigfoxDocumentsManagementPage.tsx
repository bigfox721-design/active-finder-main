import { useMemo } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { ArrowRight, FileText, FolderOpen, Loader2, Receipt } from "lucide-react";

import { BigfoxDocumentButton } from "@/components/BigfoxDocumentButton";
import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { useBigfoxSalesOrder, useBigfoxSalesOrderDocuments } from "@/hooks/useBigfoxSalesOrders";
import { useBigfoxOrderInvoiceDocuments, useBigfoxOrderInvoices } from "@/hooks/useBigfoxInvoices";
import type { BigfoxInvoiceDocument, BigfoxSalesOrderDocument } from "@/lib/bigfox-sales-order";
import { INVOICE_DOCUMENT_LABELS } from "@/lib/bigfox-invoice";
import { formatBytes, formatDateTime } from "@/lib/bigfox-format";

function OrderDocumentRow({ document }: { document: BigfoxSalesOrderDocument }) {
  return (
    <div className="flex flex-col gap-2 border-t border-border/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate text-sm font-medium text-foreground">{document.file_name}</span>
          {document.is_primary ? (
            <Badge
              variant="outline"
              className="bg-primary/10 text-primary border-primary/30 text-[10px]"
            >
              Primary
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {formatBytes(document.size_bytes)} · uploaded {formatDateTime(document.uploaded_at)}
        </p>
      </div>
      <BigfoxDocumentButton path={document.storage_path} />
    </div>
  );
}

function InvoiceDocumentRow({ document }: { document: BigfoxInvoiceDocument }) {
  return (
    <div className="flex flex-col gap-2 border-t border-border/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-foreground">
            {INVOICE_DOCUMENT_LABELS[document.document_type] ?? document.document_type}
          </span>
          <Badge variant="outline" className="text-[10px]">
            v{document.version}
          </Badge>
          {document.is_current ? (
            <Badge
              variant="outline"
              className="bg-success/10 text-success border-success/30 text-[10px]"
            >
              Current
            </Badge>
          ) : (
            <Badge variant="outline" className="text-[10px] text-muted-foreground">
              Superseded
            </Badge>
          )}
        </div>
        <p className="mt-1 truncate text-[11px] text-muted-foreground">
          {document.file_name} · {formatBytes(document.size_bytes)} · uploaded{" "}
          {formatDateTime(document.uploaded_at)}
        </p>
      </div>
      <BigfoxDocumentButton path={document.storage_path} />
    </div>
  );
}

export default function BigfoxDocumentsManagementPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const orderDocsQuery = useBigfoxSalesOrderDocuments(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const invoiceDocsQuery = useBigfoxOrderInvoiceDocuments(orderId);

  const orderDocuments = useMemo(() => orderDocsQuery.data ?? [], [orderDocsQuery.data]);
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const invoiceDocuments = useMemo(() => invoiceDocsQuery.data ?? [], [invoiceDocsQuery.data]);

  const documentsByInvoice = useMemo(() => {
    const map = new Map<string, BigfoxInvoiceDocument[]>();
    for (const document of invoiceDocuments) {
      const list = map.get(document.invoice_id) ?? [];
      list.push(document);
      map.set(document.invoice_id, list);
    }
    return map;
  }, [invoiceDocuments]);

  const loading = orderDocsQuery.isLoading || invoicesQuery.isLoading || invoiceDocsQuery.isLoading;
  const documentsWithFiles =
    orderDocuments.length + invoiceDocuments.filter((document) => document.is_current).length;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<FolderOpen className="h-7 w-7 text-primary" />}
      title="Documents"
      description="The customer's original sales order PDF and the invoice copies stored against this order (original, duplicate, triplicate, sealed triplicate and e-way bill)."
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
            <Card className="glass">
              <CardContent className="space-y-1 p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Order PDFs</p>
                <p className="text-lg font-semibold text-foreground">{orderDocuments.length}</p>
              </CardContent>
            </Card>
            <Card className="glass">
              <CardContent className="space-y-1 p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Invoices</p>
                <p className="text-lg font-semibold text-foreground">{invoices.length}</p>
              </CardContent>
            </Card>
            <Card className="glass">
              <CardContent className="space-y-1 p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  Invoice Documents
                </p>
                <p className="text-lg font-semibold text-foreground">{invoiceDocuments.length}</p>
              </CardContent>
            </Card>
            <Card className="glass">
              <CardContent className="space-y-1 p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  Files Available
                </p>
                <p className="text-lg font-semibold text-foreground">{documentsWithFiles}</p>
              </CardContent>
            </Card>
          </div>

          <Card className="glass overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <FileText className="h-4 w-4 text-primary" />
                Sales order documents
              </CardTitle>
              <Badge variant="outline" className="text-[10px]">
                {orderDocuments.length} file{orderDocuments.length === 1 ? "" : "s"}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {orderDocsQuery.isLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : orderDocuments.length === 0 ? (
                <p className="px-4 py-6 text-sm text-muted-foreground">
                  No order PDF has been stored for {order.so_number}.
                </p>
              ) : (
                orderDocuments.map((document) => (
                  <OrderDocumentRow key={document.id} document={document} />
                ))
              )}
            </CardContent>
          </Card>

          <Card className="glass overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <Receipt className="h-4 w-4 text-primary" />
                Invoice documents
              </CardTitle>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => navigate(`/bigfox-sales-orders/${order.id}/invoices`)}
              >
                Manage invoices
                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {loading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : invoices.length === 0 ? (
                <p className="px-4 py-6 text-sm text-muted-foreground">
                  No invoices exist yet, so there are no invoice documents to show.
                </p>
              ) : (
                <div className="divide-y divide-border/60">
                  {invoices.map((invoice) => {
                    const documents = documentsByInvoice.get(invoice.id) ?? [];
                    return (
                      <div key={invoice.id}>
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/30 px-4 py-2">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-foreground">
                              {invoice.invoice_number}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {documents.length} document{documents.length === 1 ? "" : "s"}
                            </Badge>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7"
                            onClick={() =>
                              navigate(`/bigfox-sales-orders/${order.id}/invoices/${invoice.id}`)
                            }
                          >
                            Upload / manage
                            <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                          </Button>
                        </div>
                        {documents.length === 0 ? (
                          <p className="px-4 py-3 text-xs text-muted-foreground">
                            No invoice copies uploaded yet. Open the invoice to upload the original,
                            duplicate, triplicate and e-way bill.
                          </p>
                        ) : (
                          documents
                            .slice()
                            .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at))
                            .map((document) => (
                              <InvoiceDocumentRow key={document.id} document={document} />
                            ))
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
