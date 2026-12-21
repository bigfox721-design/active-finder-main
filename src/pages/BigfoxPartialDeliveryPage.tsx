import { useMemo } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { ArrowRight, ClipboardList, Loader2, PackageOpen, Truck } from "lucide-react";

import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { useBigfoxSalesOrder, useBigfoxSalesOrderInvoiceLinks } from "@/hooks/useBigfoxSalesOrders";
import { useBigfoxOrderInvoices, useBigfoxOrderReceipts } from "@/hooks/useBigfoxInvoices";
import { deliveryClass, deliveryLabel } from "@/lib/bigfox-invoice";
import { formatDate, formatQty } from "@/lib/bigfox-format";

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

export default function BigfoxPartialDeliveryPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const linksQuery = useBigfoxSalesOrderInvoiceLinks(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);

  const links = useMemo(() => linksQuery.data ?? [], [linksQuery.data]);
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);

  const receiptByInvoice = useMemo(() => {
    const map = new Map<string, (typeof receipts)[number]>();
    for (const receipt of receipts) map.set(receipt.invoice_id, receipt);
    return map;
  }, [receipts]);

  const activeInvoices = invoices.filter((invoice) => invoice.status === "active");

  const totalInvoiced = activeInvoices.reduce(
    (sum, invoice) => sum + Number(invoice.invoiced_qty || 0),
    0,
  );
  const totalConfirmed = activeInvoices.reduce(
    (sum, invoice) => sum + Number(receiptByInvoice.get(invoice.id)?.confirmed_qty ?? 0),
    0,
  );
  const totalPending = Math.max(totalInvoiced - totalConfirmed, 0);
  const partialCount = activeInvoices.filter((invoice) => {
    const confirmed = Number(receiptByInvoice.get(invoice.id)?.confirmed_qty ?? 0);
    const invoiced = Number(invoice.invoiced_qty || 0);
    return confirmed > 0 && confirmed < invoiced;
  }).length;

  const totalOrdered = links
    .filter((link) => link.status === "active")
    .reduce((sum, link) => sum + Number(link.invoiced_qty || 0), 0);

  const loading = linksQuery.isLoading || invoicesQuery.isLoading || receiptsQuery.isLoading;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<PackageOpen className="h-7 w-7 text-primary" />}
      title="Partial Delivery"
      description="Where each invoice stands between invoiced and confirmed-received. When the customer confirms fewer units than were invoiced, the delivery is recorded as partial and only the confirmed quantity leaves stock."
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => navigate(`/bigfox-sales-orders/${orderId}/delivery`)}
        >
          <Truck className="mr-1.5 h-4 w-4" />
          Delivery overview
        </Button>
      }
    >
      {(order) => (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Invoiced Qty" value={formatQty(totalOrdered)} />
            <Stat label="Confirmed Qty" value={formatQty(totalConfirmed)} />
            <Stat label="Outstanding Qty" value={formatQty(totalPending)} />
            <Stat label="Partially Delivered" value={formatQty(partialCount)} />
          </div>

          <Card className="glass overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <ClipboardList className="h-4 w-4 text-primary" />
                Invoice delivery status
              </CardTitle>
              <Badge variant="outline" className="text-[10px]">
                {activeInvoices.length} active invoice{activeInvoices.length === 1 ? "" : "s"}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {loading ? (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : activeInvoices.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                  <p className="text-sm text-muted-foreground">
                    No active invoices on {order.so_number}, so there is no delivery to track.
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
                        <th className="px-4 py-2 text-right font-medium">Outstanding</th>
                        <th className="px-4 py-2 text-left font-medium">Last Receipt</th>
                        <th className="px-4 py-2 text-left font-medium">Status</th>
                        <th className="px-4 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeInvoices.map((invoice) => {
                        const receipt = receiptByInvoice.get(invoice.id) ?? null;
                        const invoiced = Number(invoice.invoiced_qty || 0);
                        const confirmed = Number(receipt?.confirmed_qty ?? 0);
                        const outstanding = Math.max(invoiced - confirmed, 0);
                        return (
                          <tr key={invoice.id} className="border-t border-border/50">
                            <td className="px-4 py-2">
                              <span className="font-medium text-foreground">
                                {invoice.invoice_number}
                              </span>
                              <p className="text-[11px] text-muted-foreground">
                                {formatDate(invoice.invoice_date)}
                              </p>
                            </td>
                            <td className="px-4 py-2 text-right">{formatQty(invoiced)}</td>
                            <td className="px-4 py-2 text-right">{formatQty(confirmed)}</td>
                            <td className="px-4 py-2 text-right font-medium">
                              {formatQty(outstanding)}
                            </td>
                            <td className="px-4 py-2 text-xs text-muted-foreground">
                              {receipt ? (
                                <>
                                  <span className="font-medium text-foreground">
                                    {receipt.receipt_reference}
                                  </span>
                                  <br />
                                  {formatDate(receipt.received_date)}
                                </>
                              ) : (
                                "Not received"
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
                                {outstanding > 0 ? "Confirm" : "View"}
                                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-muted/30">
                      <tr className="border-t border-border/60">
                        <td className="px-4 py-2 text-sm font-semibold">Total</td>
                        <td className="px-4 py-2 text-right text-sm font-semibold">
                          {formatQty(totalInvoiced)}
                        </td>
                        <td className="px-4 py-2 text-right text-sm font-semibold">
                          {formatQty(totalConfirmed)}
                        </td>
                        <td className="px-4 py-2 text-right text-sm font-semibold">
                          {formatQty(totalPending)}
                        </td>
                        <td className="px-4 py-2" colSpan={3} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <p className="text-xs text-muted-foreground">
            Each invoice records one receipt. If the customer returns the sealed triplicate for
            fewer units than were invoiced, confirm the quantity actually received: stock is
            deducted only for that quantity and the invoice stays marked Partially Delivered, with
            the outstanding quantity shown above.
          </p>
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
