import { useMemo } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { ArrowRight, ClipboardCheck, FileCheck2, Loader2, PackageCheck, Truck } from "lucide-react";

import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import {
  useBigfoxSalesOrder,
  useBigfoxSalesOrderInvoiceLinks,
  useBigfoxSalesOrderLines,
} from "@/hooks/useBigfoxSalesOrders";
import { useBigfoxOrderInvoices, useBigfoxOrderReceipts } from "@/hooks/useBigfoxInvoices";
import {
  deliveryClass,
  deliveryLabel,
  invoiceStatusClass,
  invoiceStatusLabel,
} from "@/lib/bigfox-invoice";
import { formatDate, formatDateTime, formatInr, formatQty } from "@/lib/bigfox-format";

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

function Step({ number, title, detail }: { number: number; title: string; detail: string }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border/60 bg-card/40 p-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
        {number}
      </span>
      <div>
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

export default function BigfoxDeliveryManagementPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const linesQuery = useBigfoxSalesOrderLines(orderId);
  const linksQuery = useBigfoxSalesOrderInvoiceLinks(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);

  const lines = useMemo(() => linesQuery.data ?? [], [linesQuery.data]);
  const links = useMemo(() => linksQuery.data ?? [], [linksQuery.data]);
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);

  const totalOrdered = useMemo(
    () => lines.reduce((sum, line) => sum + Number(line.ordered_qty || 0), 0),
    [lines],
  );
  const totalInvoiced = useMemo(
    () =>
      links
        .filter((link) => link.status === "active")
        .reduce((sum, link) => sum + Number(link.invoiced_qty || 0), 0),
    [links],
  );
  const totalDelivered = useMemo(
    () => receipts.reduce((sum, receipt) => sum + Number(receipt.confirmed_qty || 0), 0),
    [receipts],
  );
  const totalPending = Math.max(totalInvoiced - totalDelivered, 0);

  const receiptByInvoice = useMemo(() => {
    const map = new Map<string, (typeof receipts)[number]>();
    for (const receipt of receipts) map.set(receipt.invoice_id, receipt);
    return map;
  }, [receipts]);

  const loading =
    linesQuery.isLoading ||
    linksQuery.isLoading ||
    invoicesQuery.isLoading ||
    receiptsQuery.isLoading;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<Truck className="h-7 w-7 text-primary" />}
      title="Delivery Management"
      description="Invoiced quantities versus the quantities the customer has confirmed receiving. Delivery is only confirmed when the sealed triplicate comes back and the receipt is recorded."
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => navigate(`/bigfox-sales-orders/${orderId}/triplicate-verification`)}
        >
          <ClipboardCheck className="mr-1.5 h-4 w-4" />
          Triplicate verification
        </Button>
      }
    >
      {(order) => (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Ordered Qty" value={formatQty(totalOrdered)} />
            <Stat label="Invoiced Qty" value={formatQty(totalInvoiced)} />
            <Stat label="Confirmed Delivered" value={formatQty(totalDelivered)} />
            <Stat label="Pending Delivery" value={formatQty(totalPending)} />
          </div>

          <Card className="glass">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Truck className="h-4 w-4 text-primary" />
                How delivery is confirmed
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 md:grid-cols-3">
              <Step
                number={1}
                title="Invoice the goods"
                detail="Raise an invoice for the dispatched quantity from the invoice register."
              />
              <Step
                number={2}
                title="Receive the sealed triplicate"
                detail="The customer returns the triplicate with their seal; upload it on the invoice."
              />
              <Step
                number={3}
                title="Confirm the receipt"
                detail="Record the confirmed quantity. Stock was deducted when the invoice was saved."
              />
            </CardContent>
          </Card>

          <Card className="glass overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <PackageCheck className="h-4 w-4 text-primary" />
                Delivery by invoice
              </CardTitle>
              <Badge variant="outline" className="text-[10px]">
                {invoices.length} invoice{invoices.length === 1 ? "" : "s"}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {loading ? (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : invoices.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                  <p className="text-sm text-muted-foreground">
                    Nothing is in delivery yet — no invoices have been raised on {order.so_number}.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate(`/bigfox-sales-orders/${order.id}/invoices`)}
                  >
                    Open invoice register
                    <ArrowRight className="ml-1.5 h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 text-left font-medium">Invoice</th>
                        <th className="px-4 py-2 text-right font-medium">Invoiced</th>
                        <th className="px-4 py-2 text-right font-medium">Confirmed</th>
                        <th className="px-4 py-2 text-right font-medium">Pending</th>
                        <th className="px-4 py-2 text-left font-medium">Receipt</th>
                        <th className="px-4 py-2 text-left font-medium">Status</th>
                        <th className="px-4 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.map((invoice) => {
                        const receipt = receiptByInvoice.get(invoice.id) ?? null;
                        const invoiced = Number(invoice.invoiced_qty || 0);
                        const confirmed = Number(receipt?.confirmed_qty ?? 0);
                        const pending =
                          invoice.status === "cancelled" ? 0 : Math.max(invoiced - confirmed, 0);
                        return (
                          <tr key={invoice.id} className="border-t border-border/50">
                            <td className="px-4 py-2">
                              <div className="flex flex-col gap-1">
                                <span className="font-medium text-foreground">
                                  {invoice.invoice_number}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                  {formatDate(invoice.invoice_date)} ·{" "}
                                  {formatInr(invoice.total_amount)}
                                </span>
                                <Badge
                                  variant="outline"
                                  className={`w-fit text-[10px] ${invoiceStatusClass(invoice)}`}
                                >
                                  {invoiceStatusLabel(invoice)}
                                </Badge>
                              </div>
                            </td>
                            <td className="px-4 py-2 text-right">{formatQty(invoiced)}</td>
                            <td className="px-4 py-2 text-right">{formatQty(confirmed)}</td>
                            <td className="px-4 py-2 text-right font-medium">
                              {formatQty(pending)}
                            </td>
                            <td className="px-4 py-2">
                              {receipt ? (
                                <div className="flex flex-col text-[11px] text-muted-foreground">
                                  <span className="font-medium text-foreground">
                                    {receipt.receipt_reference}
                                  </span>
                                  <span>{formatDateTime(receipt.confirmed_at)}</span>
                                  {receipt.received_by_name ? (
                                    <span>by {receipt.received_by_name}</span>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">Not received</span>
                              )}
                            </td>
                            <td className="px-4 py-2">
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${deliveryClass(invoice, receipt)}`}
                              >
                                {deliveryLabel(invoice, receipt)}
                              </Badge>
                            </td>
                            <td className="px-4 py-2 text-right">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  navigate(
                                    `/bigfox-sales-orders/${order.id}/invoices/${invoice.id}`,
                                  )
                                }
                              >
                                <FileCheck2 className="mr-1.5 h-3.5 w-3.5" />
                                Open
                              </Button>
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

          <p className="text-xs text-muted-foreground">
            Partial deliveries are confirmed per invoice from the invoice page; the summary view is
            available under{" "}
            <button
              type="button"
              className="font-medium text-primary underline underline-offset-4"
              onClick={() => navigate(`/bigfox-sales-orders/${order.id}/partial-delivery`)}
            >
              Partial Delivery
            </button>
            .
          </p>
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
