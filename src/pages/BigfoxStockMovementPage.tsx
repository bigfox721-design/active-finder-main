import { useMemo } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { ArrowRight, Boxes, ClipboardCheck, Loader2, Package, TrendingDown } from "lucide-react";

import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { useBigfoxSalesOrder } from "@/hooks/useBigfoxSalesOrders";
import {
  useBigfoxOrderInvoices,
  useBigfoxOrderReceipts,
  useBigfoxOrderStockMovements,
} from "@/hooks/useBigfoxInvoices";
import { formatDate, formatQty, shortId } from "@/lib/bigfox-format";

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

export default function BigfoxStockMovementPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const movementsQuery = useBigfoxOrderStockMovements(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);

  const movements = useMemo(() => movementsQuery.data ?? [], [movementsQuery.data]);
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);

  const totalDeducted = useMemo(
    () => movements.reduce((sum, movement) => sum + Number(movement.deducted_qty || 0), 0),
    [movements],
  );

  const latest = movements[0] ?? null;
  const currentStock = latest ? Number(latest.new_stock || 0) : null;

  const invoiceById = useMemo(() => {
    const map = new Map<string, (typeof invoices)[number]>();
    for (const invoice of invoices) map.set(invoice.id, invoice);
    return map;
  }, [invoices]);

  const loading = movementsQuery.isLoading || invoicesQuery.isLoading || receiptsQuery.isLoading;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<Package className="h-7 w-7 text-primary" />}
      title="Stock Movement"
      description="Inventory is deducted only after the customer's sealed triplicate is received and the receipt is confirmed — never at invoicing or dispatch."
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
            <Stat label="Movements" value={formatQty(movements.length)} />
            <Stat label="Total Deducted" value={formatQty(totalDeducted)} />
            <Stat
              label="Latest Stock"
              value={currentStock === null ? "—" : formatQty(currentStock)}
            />
            <Stat label="Confirmed Receipts" value={formatQty(receipts.length)} />
          </div>

          <Card className="glass overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <TrendingDown className="h-4 w-4 text-primary" />
                Stock ledger
              </CardTitle>
              <Badge variant="outline" className="text-[10px]">
                {movements.length} entr{movements.length === 1 ? "y" : "ies"}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {loading ? (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : movements.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                  <Boxes className="h-8 w-8 text-muted-foreground" />
                  <p className="max-w-md text-sm text-muted-foreground">
                    No stock has been deducted for {order.so_number} yet. Deductions appear here
                    once a sealed triplicate receipt is confirmed against an invoice.
                  </p>
                  {invoices.length > 0 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        navigate(`/bigfox-sales-orders/${order.id}/triplicate-verification`)
                      }
                    >
                      Check triplicate status
                      <ArrowRight className="ml-1.5 h-4 w-4" />
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => navigate(`/bigfox-sales-orders/${order.id}/invoices`)}
                    >
                      Open invoice register
                      <ArrowRight className="ml-1.5 h-4 w-4" />
                    </Button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 text-left font-medium">Date</th>
                        <th className="px-4 py-2 text-left font-medium">Invoice</th>
                        <th className="px-4 py-2 text-left font-medium">Product</th>
                        <th className="px-4 py-2 text-right font-medium">Previous</th>
                        <th className="px-4 py-2 text-right font-medium">Deducted</th>
                        <th className="px-4 py-2 text-right font-medium">New Stock</th>
                        <th className="px-4 py-2 text-left font-medium">Triplicate Ref</th>
                        <th className="px-4 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movements.map((movement) => {
                        const invoice = invoiceById.get(movement.invoice_id) ?? null;
                        return (
                          <tr key={movement.id} className="border-t border-border/50">
                            <td className="px-4 py-2 text-muted-foreground">
                              {formatDate(movement.transaction_date)}
                            </td>
                            <td className="px-4 py-2 font-medium text-foreground">
                              {invoice?.invoice_number ?? movement.invoice_number}
                            </td>
                            <td className="px-4 py-2">
                              {movement.product_name ?? (
                                <span className="text-muted-foreground">
                                  Product {shortId(movement.product_id)}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2 text-right">
                              {formatQty(movement.previous_stock)}
                            </td>
                            <td className="px-4 py-2 text-right font-medium text-destructive">
                              −{formatQty(movement.deducted_qty)}
                            </td>
                            <td className="px-4 py-2 text-right font-medium">
                              {formatQty(movement.new_stock)}
                            </td>
                            <td className="px-4 py-2 font-mono text-[11px] text-muted-foreground">
                              {movement.triplicate_receipt_reference}
                            </td>
                            <td className="px-4 py-2 text-right">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  navigate(
                                    `/bigfox-sales-orders/${order.id}/invoices/${movement.invoice_id}`,
                                  )
                                }
                              >
                                Open
                                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-muted/30">
                      <tr className="border-t border-border/60">
                        <td className="px-4 py-2 text-sm font-semibold" colSpan={4}>
                          Total deducted
                        </td>
                        <td className="px-4 py-2 text-right text-sm font-semibold">
                          −{formatQty(totalDeducted)}
                        </td>
                        <td className="px-4 py-2" colSpan={3} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
