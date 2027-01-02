import { useParams } from "@tanstack/react-router";
import { Link } from "@/lib/router-shim";
import { ArrowLeft, ArrowRight, FileSearch, FileText, Loader2 } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { IncomingPoPdfManager } from "@/components/IncomingPoPdfManager";
import { IncomingPoLifecycle } from "@/components/IncomingPoLifecycle";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import {
  useIncomingCustomers,
  useIncomingOrder,
  useIncomingOrderDocuments,
} from "@/hooks/useIncomingProductionOrders";
import { formatCustomerName, statusClass, type IncomingPoStatus } from "@/lib/incoming-po";
import { selectPrimaryIncomingPoDocument } from "@/lib/incoming-po-workflow";
import { useNavigate } from "@/lib/router-shim";

const dateOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
};

const statusLabel: Record<IncomingPoStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  rejected: "Rejected",
  confirmed: "Confirmed",
};

function SummaryField({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-0.5">
      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="break-words text-sm text-foreground">{value}</p>
    </div>
  );
}

export default function IncomingProductionOrderDetailPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params.orderId ?? null;
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading, branches } = useBranch();

  const isAccounts = role?.role === "accounts";
  const canManage = role?.role === "manager" || role?.role === "user";
  const branchId = authoritativeBranchId;

  const orderQuery = useIncomingOrder(orderId);
  const order = orderQuery.data ?? null;
  const { data: customers = [] } = useIncomingCustomers(order?.branch_id ?? branchId);
  const documentsQuery = useIncomingOrderDocuments(orderId);
  const document = selectPrimaryIncomingPoDocument(documentsQuery.data ?? []);

  if (roleLoading || authoritativeLoading || orderQuery.isLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (orderQuery.error) {
    return (
      <AppShell>
        <Card className="glass border-destructive/40">
          <CardContent className="p-6 text-sm text-destructive">
            Could not load this order. {(orderQuery.error as Error).message}
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (!order) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass">
            <CardContent className="p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">Order not found or not available to your role</p>
              <p className="mt-1 text-sm text-muted-foreground">
                The order must belong to your assigned or selected branch.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (!branchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">No active branch selected</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Select a branch on the Main Dashboard to open its Production Orders.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (order.branch_id !== branchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">This order belongs to a different branch</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Switch to that branch on the Main Dashboard to open it. Branch pages never show
                records from all branches.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  const branchName =
    branches.find((entry) => entry.id === order.branch_id)?.name ?? order.branch_id.slice(0, 8);
  const customerName = formatCustomerName(order, customers);

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 mb-1"
              onClick={() => navigate("/incoming-production-orders")}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Incoming orders
            </Button>
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>
              {order.po_number ? `PO ${order.po_number}` : "Production Order"}
            </PageTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="outline" className={statusClass(order.status)}>
                {statusLabel[order.status]}
              </Badge>
              <span>{customerName}</span>
              {order.sales_order_id && (
                <Link
                  to={`/bigfox-sales-orders/${order.sales_order_id}`}
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  Sales order {order.sales_order_number ?? ""}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>
          </div>
        </div>

        {isAccounts && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-primary">
            Read-only view. You can open and download the PDF, but you cannot upload, replace or
            delete it.
          </div>
        )}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
          <Card className="glass h-fit">
            <CardHeader>
              <CardTitle className="text-base">Order summary</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-1">
                <SummaryField label="Customer" value={customerName} />
                <SummaryField label="Customer PO" value={order.po_number ?? "—"} />
                <SummaryField label="Branch" value={branchName} />
                <SummaryField label="PO date" value={dateOnly(order.po_date)} />
                <SummaryField
                  label="Required delivery"
                  value={dateOnly(order.required_delivery_date)}
                />
                <SummaryField label="Status" value={statusLabel[order.status]} />
                <SummaryField
                  label="Sales order"
                  value={order.sales_order_number ?? "Not linked yet"}
                />
                <SummaryField
                  label="Sent"
                  value={order.sent_at ? dateOnly(order.sent_at) : "Not sent"}
                />
                <SummaryField label="Created" value={dateOnly(order.created_at)} />
                <SummaryField
                  label="PDF uploaded"
                  value={document ? dateOnly(document.uploaded_at) : "Not attached"}
                />
              </div>
              {order.notes && (
                <div className="mt-4 rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
                  {order.notes}
                </div>
              )}
              <IncomingPoLifecycle key={order.id} order={order} customers={customers} canManage={canManage} />
            </CardContent>
          </Card>

          <div className="space-y-3">
            <IncomingPoPdfManager
              orderId={order.id}
              orderStatus={order.status}
              document={document}
              documentsLoading={documentsQuery.isLoading}
              documentsError={(documentsQuery.error as Error | null)?.message ?? null}
              canManage={canManage}
              readOnlyMessage={
                isAccounts
                  ? "Accounts can view and download PDFs for all order statuses in their branch."
                  : "This order's PDF is view-only for your role."
              }
              fullViewHref={`/incoming-production-orders/${order.id}/pdf`}
              onChanged={() => {
                void orderQuery.refetch();
                void documentsQuery.refetch();
              }}
            />
            <p className="text-xs text-muted-foreground">
              One PDF is active per order. Use Replace PDF to keep the previous version in history.
              Deleting the PDF never deletes the order or customer.
            </p>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
