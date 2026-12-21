import type { ReactNode } from "react";
import { AlertCircle, ArrowLeft, Loader2 } from "lucide-react";

import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useNavigate } from "@/lib/router-shim";
import { statusClass, type BigfoxSalesOrder } from "@/lib/bigfox-sales-order";
import { BIGFOX_STATUS_TEXT, errorText, formatDate } from "@/lib/bigfox-format";

type OrderQueryLike = {
  isLoading: boolean;
  error: unknown;
  data?: BigfoxSalesOrder | null;
  refetch: () => unknown;
};

type Props = {
  orderId: string | null;
  query: OrderQueryLike;
  icon: ReactNode;
  title: string;
  description?: string;
  actions?: ReactNode | ((order: BigfoxSalesOrder) => ReactNode);
  children: (order: BigfoxSalesOrder) => ReactNode;
};

/**
 * Shared chrome + loading/error/not-found states for every
 * `/bigfox-sales-orders/$orderId/*` sub-page.
 */
export function BigfoxOrderSubPage({
  orderId,
  query,
  icon,
  title,
  description,
  actions,
  children,
}: Props) {
  const navigate = useNavigate();
  const back = () => navigate(orderId ? `/bigfox-sales-orders/${orderId}` : "/bigfox-sales-orders");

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
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>No sales order id was provided in the URL.</p>
            <Button variant="outline" onClick={() => navigate("/bigfox-sales-orders")}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Sales Orders
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (query.isLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (query.error) {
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
            <p>{errorText(query.error)}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => query.refetch()}>
                Retry
              </Button>
              <Button variant="ghost" onClick={back}>
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back
              </Button>
            </div>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const order = query.data ?? null;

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

  const resolvedActions = typeof actions === "function" ? actions(order) : actions;

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={back}>
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            Back to {order.so_number}
          </Button>
        </div>

        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <PageTitle icon={icon}>{title}</PageTitle>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{order.so_number}</span>
              <span className="text-border">•</span>
              <span>{order.customer_name ?? "Unnamed customer"}</span>
              <span className="text-border">•</span>
              <span>Order date {formatDate(order.order_date)}</span>
            </p>
            {description ? (
              <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{description}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={statusClass(order.status)}>
              {BIGFOX_STATUS_TEXT[order.status] ?? order.status}
            </Badge>
            {resolvedActions}
          </div>
        </div>

        {children(order)}
      </div>
    </AppShell>
  );
}
