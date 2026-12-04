import { useMemo, useRef, useState, type ReactNode } from "react";
import { useParams } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  GitBranch,
  Layers,
  Loader2,
  Pencil,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { IncomingPoPdfPanel } from "@/components/IncomingPoPdfPanel";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import {
  useDeleteIncomingOrder,
  useIncomingCustomers,
  useIncomingOrder,
  useIncomingOrderDocuments,
  useIncomingSignedUrl,
} from "@/hooks/useIncomingProductionOrders";
import { formatCustomerName, formatFileSize, statusClass } from "@/lib/incoming-po";
import { useQueryClient } from "@tanstack/react-query";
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

const statusLabel: Record<string, string> = {
  draft: "Draft",
  confirmed: "Confirmed",
  rejected: "Rejected",
};

function withDownloadParam(url: string, fileName: string) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}download=${encodeURIComponent(fileName || "production-order.pdf")}`;
}

function MetaChip({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-secondary/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground/80" />
      {children}
    </span>
  );
}

export default function IncomingProductionOrderPdfPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params.orderId ?? null;
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();
  const isAccounts = role?.role === "accounts";
  const canManage = role?.role === "manager" || role?.role === "user";

  const orderQuery = useIncomingOrder(orderId);
  const order = orderQuery.data ?? null;
  const { data: customers = [] } = useIncomingCustomers(order?.branch_id ?? authoritativeBranchId);
  const docsQuery = useIncomingOrderDocuments(orderId);
  const ownDocs = docsQuery.data ?? [];
  const rootDocsQuery = useIncomingOrderDocuments(order?.revision_of ?? null);
  const rootDocs = rootDocsQuery.data ?? [];
  const displayDocs = ownDocs.length ? ownDocs : rootDocs;
  const displayDocsAreRoot = !ownDocs.length && rootDocs.length > 0;
  const documentsLoading = docsQuery.isLoading || (!!order?.revision_of && rootDocsQuery.isLoading);
  const documentsError =
    (docsQuery.error as Error | null)?.message ??
    (order?.revision_of ? ((rootDocsQuery.error as Error | null)?.message ?? null) : null);

  const primaryDoc = useMemo(
    () => displayDocs.find((d) => d.is_primary) ?? displayDocs[0] ?? null,
    [displayDocs],
  );

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const selectedDoc = useMemo(() => {
    if (!displayDocs.length) return null;
    return displayDocs.find((d) => d.id === selectedDocId) ?? primaryDoc ?? displayDocs[0] ?? null;
  }, [displayDocs, selectedDocId, primaryDoc]);

  const signedUrlQuery = useIncomingSignedUrl(selectedDoc?.storage_path ?? null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const deleteMutation = useDeleteIncomingOrder();
  const queryClient = useQueryClient();
  const previewRef = useRef<HTMLDivElement>(null);

  const accountsBlocked = isAccounts && !!order && order.status !== "confirmed";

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

  if (!authoritativeBranchId) {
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

  if (order && order.branch_id !== authoritativeBranchId) {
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

  if (!order || accountsBlocked) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass">
            <CardContent className="p-10 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">
                {isAccounts
                  ? "This production order is not available to your account."
                  : "Order not found or not available to your role"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {isAccounts
                  ? "Accounts can only open confirmed production orders in their branch."
                  : "Drafts and rejected documents are hidden unless you are authorised for the branch."}
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  const handleView = async () => {
    if (!selectedDoc) {
      toast.error("No PDF is attached to this order.");
      return;
    }
    await queryClient.invalidateQueries({
      queryKey: ["incoming-po-signed-url", selectedDoc.storage_path],
    });
    previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    previewRef.current?.focus();
  };

  const handleDownload = async () => {
    if (!selectedDoc) {
      toast.error("No PDF is attached to this order.");
      return;
    }
    setDownloadBusy(true);
    try {
      const result = await signedUrlQuery.refetch();
      if (result.error) throw result.error;
      const signedUrl = result.data;
      if (!signedUrl) throw new Error("The signed download link could not be created.");
      const anchor = document.createElement("a");
      anchor.href = withDownloadParam(signedUrl, selectedDoc.file_name);
      anchor.rel = "noreferrer";
      anchor.target = "_blank";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (e) {
      toast.error((e as Error)?.message ?? "Could not download the PDF");
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!order) return;
    setDeleteBusy(true);
    try {
      await deleteMutation.mutateAsync(order.id);
      setDeleteOpen(false);
      toast.success("Production Order deleted");
      navigate("/incoming-production-orders");
    } catch (e) {
      toast.error((e as Error)?.message ?? "Could not delete this production order");
    } finally {
      setDeleteBusy(false);
    }
  };

  const customerName = formatCustomerName(order, customers);
  const hasDocuments = displayDocs.length > 0;
  const openEdit = () => navigate(`/incoming-production-orders/${order.id}`);

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0 space-y-3">
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 text-muted-foreground hover:text-foreground"
              onClick={() => navigate("/incoming-production-orders")}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Incoming Orders
            </Button>

            <div className="flex min-w-0 items-start gap-3">
              <span className="hidden h-12 w-12 shrink-0 place-items-center rounded-2xl border border-primary/25 bg-primary/10 text-primary shadow-glow-primary sm:grid">
                <FileText className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <PageTitle>
                    {order.po_number ? `PO ${order.po_number}` : "Production Order"}
                  </PageTitle>
                  <Badge
                    variant="outline"
                    className={`gap-1.5 px-2.5 py-1 ${statusClass(order.status)}`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    {statusLabel[order.status]}
                  </Badge>
                </div>
                <p className="mt-1 truncate text-sm text-muted-foreground" title={customerName}>
                  {customerName}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <MetaChip icon={Layers}>Version {order.revision_no}</MetaChip>
              <MetaChip icon={CalendarClock}>
                Uploaded {dateOnly(order.uploaded_at ?? order.created_at)}
              </MetaChip>
              {order.revision_of && (
                <MetaChip icon={GitBranch}>Revision of an earlier order</MetaChip>
              )}
              {selectedDoc && (
                <MetaChip icon={FileText}>{formatFileSize(selectedDoc.size_bytes)}</MetaChip>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 xl:justify-end">
            <Button
              variant="secondary"
              onClick={() => void handleView()}
              disabled={!selectedDoc}
              title={selectedDoc ? "Display the registered PDF" : "No PDF is registered"}
            >
              <Eye className="mr-1.5 h-4 w-4" />
              View
            </Button>
            {canManage && (
              <Button variant="outline" onClick={openEdit}>
                <Pencil className="mr-1.5 h-4 w-4" />
                Edit
              </Button>
            )}
            {canManage && (
              <Button
                variant="destructive"
                onClick={() => setDeleteOpen(true)}
                disabled={deleteMutation.isPending}
              >
                <Trash2 className="mr-1.5 h-4 w-4" />
                Delete
              </Button>
            )}
            <Button
              onClick={() => void handleDownload()}
              disabled={!selectedDoc || downloadBusy}
              title={selectedDoc ? "Download the registered PDF" : "No PDF is registered"}
            >
              {downloadBusy ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Download className="mr-1.5 h-4 w-4" />
              )}
              Download
            </Button>
          </div>
        </div>

        {documentsError ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/[0.07] p-4"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-destructive/15 text-destructive">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-destructive">
                The registered PDF could not be checked.
              </p>
              <p className="mt-0.5 break-words text-xs text-muted-foreground">{documentsError}</p>
            </div>
          </div>
        ) : hasDocuments ? (
          <div
            role="status"
            className="flex items-start gap-3 rounded-2xl border border-success/30 bg-success/[0.07] p-4"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-success/15 text-success">
              <CheckCircle2 className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-success">
                PDF is registered for this order.
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                The attached document can be viewed or downloaded below. Access is private and
                served through a short-lived signed link.
                {displayDocs.length > 1 ? ` ${displayDocs.length} documents are registered.` : ""}
              </p>
            </div>
          </div>
        ) : documentsLoading ? (
          <div className="flex items-center gap-3 rounded-2xl border border-border/60 bg-secondary/20 p-4">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">
              Checking the registered PDF for this order…
            </p>
          </div>
        ) : (
          <div
            role="status"
            className="flex flex-col gap-3 rounded-2xl border border-warning/40 bg-warning/[0.07] p-4 sm:flex-row sm:items-start"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-warning/15 text-warning">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-warning">
                {isAccounts
                  ? "No PDF is available for this confirmed order."
                  : "No PDF is registered for this order yet."}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {isAccounts
                  ? "Accounts can only view and download the original PDF; no document is currently attached."
                  : "Use Edit to attach the original customer PDF before confirming. No attachment is available to display or download."}
              </p>
            </div>
            {canManage && (
              <Button variant="outline" size="sm" className="shrink-0" onClick={openEdit}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" />
                Attach PDF
              </Button>
            )}
          </div>
        )}

        <IncomingPoPdfPanel
          documents={displayDocs}
          selectedDocument={selectedDoc}
          onSelectDocument={setSelectedDocId}
          signedUrl={signedUrlQuery.data ?? null}
          signedUrlLoading={signedUrlQuery.isLoading}
          signedUrlError={(signedUrlQuery.error as Error | null)?.message ?? null}
          documentsLoading={documentsLoading}
          documentsError={documentsError}
          onView={() => void handleView()}
          onDownload={() => void handleDownload()}
          downloadBusy={downloadBusy}
          onEdit={canManage ? openEdit : undefined}
          isAccounts={isAccounts}
          rootFallback={displayDocsAreRoot}
          emptyMessage={
            isAccounts
              ? "No PDF is available for this confirmed order."
              : "No PDF is registered for this order yet."
          }
          previewRef={previewRef}
        />
      </div>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this Production Order</DialogTitle>
            <DialogDescription>
              This permanently deletes the order
              {order.po_number ? ` ${order.po_number}` : ""}
              {order.customer_name_raw ? ` (${order.customer_name_raw})` : ""} together with its PDF
              and extracted line items. All existing audit events are preserved and a deletion
              tombstone is appended. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={deleteMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deleteMutation.isPending || deleteBusy}
            >
              {deleteMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
