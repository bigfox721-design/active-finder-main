import { useMemo } from "react";
import { useParams } from "@tanstack/react-router";
import { History, Loader2, UserRound } from "lucide-react";

import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { useBigfoxSalesOrder, useBigfoxSalesOrderAudit } from "@/hooks/useBigfoxSalesOrders";
import type { BigfoxSalesOrderAuditEvent } from "@/lib/bigfox-sales-order";
import { formatDateTime, shortId } from "@/lib/bigfox-format";

const ACTION_LABELS: Record<string, string> = {
  created: "Order created",
  updated: "Order updated",
  confirmed: "Order confirmed",
  cancelled: "Order cancelled",
  cancellation_requested: "Cancellation requested",
  cancellation_approved: "Cancellation approved",
  cancellation_rejected: "Cancellation rejected",
  revision_created: "Revision created",
  document_registered: "Order document uploaded",
  sales_order_created: "Sales order created",
  sales_order_updated: "Sales order updated",
  sales_order_confirmed: "Sales order confirmed",
  sales_order_cancelled: "Sales order cancelled",
  sales_order_cancellation_requested: "Cancellation requested",
  sales_order_cancellation_approved: "Cancellation approved",
  sales_order_cancellation_rejected: "Cancellation rejected",
  sales_order_revision_created: "Revision created",
  sales_order_document_registered: "Order document uploaded",
  invoice_created: "Invoice created",
  invoice_updated: "Invoice updated",
  invoice_cancelled: "Invoice cancelled",
  invoice_document_registered: "Invoice document uploaded",
  invoice_document_replaced: "Invoice document replaced",
  triplicate_receipt_confirmed: "Triplicate receipt confirmed",
  stock_deducted: "Stock deducted",
  delivery_confirmed: "Delivery confirmed",
  partial_delivery_confirmed: "Partial delivery confirmed",
  dispatch_recorded: "Dispatch recorded",
  partial_dispatch_recorded: "Partial dispatch recorded",
  eway_bill_recorded: "E-way bill recorded",
};

const actionLabel = (action: string) =>
  ACTION_LABELS[action] ??
  action.replace(/_/g, " ").replace(/^\w/, (character) => character.toUpperCase());

const payload = (event: BigfoxSalesOrderAuditEvent) => {
  const value = event.metadata ?? event.after_json ?? event.before_json;
  if (!value) return null;
  return JSON.stringify(value, null, 2);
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

export default function BigfoxAuditHistoryPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;

  const orderQuery = useBigfoxSalesOrder(orderId);
  const auditQuery = useBigfoxSalesOrderAudit(orderId);

  const events = useMemo(() => auditQuery.data ?? [], [auditQuery.data]);
  const invoiceEvents = events.filter((event) => event.entity_type === "invoice").length;
  const latest = events[0] ?? null;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<History className="h-7 w-7 text-primary" />}
      title="Audit History"
      description="An append-only record of everything that happened to this order — creation, confirmation, invoices, documents, triplicate receipts and stock deductions."
    >
      {(order) => (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Events" value={events.length.toLocaleString("en-IN")} />
            <Stat label="Invoice Events" value={invoiceEvents.toLocaleString("en-IN")} />
            <Stat
              label="Latest Activity"
              value={latest ? formatDateTime(latest.created_at) : "—"}
            />
            <Stat label="Order Status" value={order.status.replace(/_/g, " ")} />
          </div>

          <Card className="glass">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-primary" />
                Timeline
              </CardTitle>
              <Badge variant="outline" className="text-[10px]">
                {events.length} event{events.length === 1 ? "" : "s"}
              </Badge>
            </CardHeader>
            <CardContent>
              {auditQuery.isLoading ? (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : events.length === 0 ? (
                <p className="py-6 text-sm text-muted-foreground">
                  No audit events have been recorded for this order yet.
                </p>
              ) : (
                <ol className="relative space-y-4 border-l border-border/70 pl-5">
                  {events.map((event) => {
                    const detail = payload(event);
                    return (
                      <li key={event.id} className="relative">
                        <span className="absolute -left-[26px] top-1 flex h-3 w-3 items-center justify-center rounded-full border border-primary/40 bg-primary/20" />
                        <div className="rounded-lg border border-border/60 bg-card/40 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">
                              {actionLabel(event.action)}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {formatDateTime(event.created_at)}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                            <Badge variant="outline" className="text-[10px] capitalize">
                              {event.entity_type.replace(/_/g, " ")}
                            </Badge>
                            {event.entity_id ? <span>ID {shortId(event.entity_id)}</span> : null}
                            <span className="inline-flex items-center gap-1">
                              <UserRound className="h-3 w-3" />
                              {event.actor_id ? shortId(event.actor_id) : "System"}
                            </span>
                          </div>
                          {event.reason ? (
                            <p className="mt-2 text-xs text-muted-foreground">
                              Reason: <span className="text-foreground">{event.reason}</span>
                            </p>
                          ) : null}
                          {detail ? (
                            <details className="mt-2">
                              <summary className="cursor-pointer text-[11px] font-medium text-primary">
                                Details
                              </summary>
                              <pre className="mt-1 max-h-56 overflow-auto rounded-md bg-muted/50 p-2 text-[10px] leading-relaxed text-muted-foreground">
                                {detail}
                              </pre>
                            </details>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
