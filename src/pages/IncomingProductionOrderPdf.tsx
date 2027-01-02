import { useParams } from "@tanstack/react-router";
import { ArrowLeft, FileSearch, FileText, Loader2, RefreshCw } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { IncomingPoPdfManager } from "@/components/IncomingPoPdfManager";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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

const statusLabel: Record<IncomingPoStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  rejected: "Rejected",
  confirmed: "Confirmed",
};

export default function IncomingProductionOrderPdfPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params.orderId ?? null;
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();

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
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Loading production order…</p>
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

  if (!branchId || order.branch_id !== branchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">
                {!branchId
                  ? "No active branch selected"
                  : "This order belongs to a different branch"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {!branchId
                  ? "Select a branch on the Main Dashboard to open its Production Orders."
                  : "Switch to that branch on the Main Dashboard to open it."}
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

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
              onClick={() => navigate(`/incoming-production-orders/${order.id}`)}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to order
            </Button>
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>
              {order.po_number ? `PO ${order.po_number}` : "Production Order"}
            </PageTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="outline" className={statusClass(order.status)}>
                {statusLabel[order.status]}
              </Badge>
              <span>{customerName}</span>
            </div>
          </div>

          <Button
            variant="outline"
            onClick={() => {
              void orderQuery.refetch();
              void documentsQuery.refetch();
            }}
            disabled={orderQuery.isFetching || documentsQuery.isFetching}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Refresh
          </Button>
        </div>

        {isAccounts && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-primary">
            Read-only view. Accounts can view and download PDFs for all order statuses in their
            assigned branch.
          </div>
        )}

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
          onChanged={() => {
            void orderQuery.refetch();
            void documentsQuery.refetch();
          }}
        />
      </div>
    </AppShell>
  );
}
