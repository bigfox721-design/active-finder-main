import { useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSearch,
  FileText,
  Filter,
  Loader2,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import {
  useCreateIncomingCustomer,
  useCreateIncomingOrder,
  useDeleteIncomingPoOrder,
  useIncomingCustomers,
  useIncomingDocumentsForOrders,
  useIncomingOrders,
  useUploadIncomingPoDocument,
} from "@/hooks/useIncomingProductionOrders";
import {
  formatCustomerName,
  isPdfFile,
  statusClass,
  type IncomingPoStatus,
} from "@/lib/incoming-po";
import { groupPrimaryIncomingPoDocumentsByOrder } from "@/lib/incoming-po-workflow";
import { Link, useNavigate } from "@/lib/router-shim";

const PAGE_SIZE = 10;

type PageToken = number | "ellipsis";

/** Page numbers for the numbered pager: 1 … n-1 n n+1 … last with ellipses. */
function buildPageTokens(current: number, total: number): PageToken[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const wanted = new Set<number>([1, total, current - 1, current, current + 1]);
  const sorted = [...wanted].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
  const tokens: PageToken[] = [];
  let previous = 0;
  for (const page of sorted) {
    if (page - previous > 1) tokens.push("ellipsis");
    tokens.push(page);
    previous = page;
  }
  return tokens;
}

const statusText: Record<IncomingPoStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  rejected: "Rejected",
};

const dateOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
};

const emptyForm = {
  customerId: "",
  poNumber: "",
  poDate: "",
  requiredDeliveryDate: "",
  notes: "",
};

export default function IncomingProductionOrdersPage() {
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading, branches } = useBranch();

  const canManage = role?.role === "manager" || role?.role === "user";
  const branchId = authoritativeBranchId;

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("");
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [createCustomerOpen, setCreateCustomerOpen] = useState(false);
  const [createCustomerName, setCreateCustomerName] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: orders = [], isLoading, error, refetch } = useIncomingOrders(branchId);
  const { data: customers = [] } = useIncomingCustomers(branchId);

  const orderIds = useMemo(() => orders.map((order) => order.id), [orders]);
  const { data: documents = [], isLoading: documentsLoading } =
    useIncomingDocumentsForOrders(orderIds);

  const createMutation = useCreateIncomingOrder();
  const uploadMutation = useUploadIncomingPoDocument();
  const deleteOrderMutation = useDeleteIncomingPoOrder();
  const createCustomerMutation = useCreateIncomingCustomer();

  // Only a primary document is an active PDF; non-primary legacy rows are
  // ignored entirely rather than shown as an attachment.
  const documentByOrder = useMemo(
    () => groupPrimaryIncomingPoDocumentsByOrder(documents),
    [documents],
  );

  const stats = useMemo(() => {
    const drafts = orders.filter((order) => order.status === "draft").length;
    const sent = orders.filter((order) => order.status === "sent").length;
    const withPdf = orders.filter((order) => documentByOrder.has(order.id)).length;
    return {
      total: orders.length,
      drafts,
      sent,
      withPdf,
      missing: Math.max(0, orders.length - withPdf),
    };
  }, [orders, documentByOrder]);

  const branchName = (id: string) =>
    branches.find((entry) => entry.id === id)?.name ?? id.slice(0, 8);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== "all" && order.status !== statusFilter) return false;
      if (dateFilter) {
        const poDate = (order.po_date ?? "").slice(0, 10);
        const createdDate = order.created_at.slice(0, 10);
        if (poDate !== dateFilter && createdDate !== dateFilter) return false;
      }
      if (!needle) return true;
      const customer = formatCustomerName(order, customers).toLowerCase();
      const branch = (
        branches.find((entry) => entry.id === order.branch_id)?.name ?? ""
      ).toLowerCase();
      return (
        customer.includes(needle) ||
        (order.po_number ?? "").toLowerCase().includes(needle) ||
        (order.customer_name_raw ?? "").toLowerCase().includes(needle) ||
        branch.includes(needle)
      );
    });
  }, [orders, customers, branches, search, statusFilter, dateFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageStart = filtered.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const pageEnd = Math.min(currentPage * PAGE_SIZE, filtered.length);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const resetForm = () => {
    setForm(emptyForm);
    setFile(null);
    setProgress("");
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleCreate = async () => {
    if (!branchId) {
      toast.error("No active branch selected. Choose one on the Main Dashboard.");
      return;
    }
    if (!form.customerId) {
      toast.error("Select a customer first.");
      return;
    }
    if (!file) {
      toast.error("Select the customer PDF first.");
      return;
    }
    if (!isPdfFile(file)) {
      toast.error("Only PDF files up to 25 MB are accepted.");
      return;
    }

    setBusy(true);
    let orderId: string | null = null;
    try {
      setProgress("Creating order…");
      orderId = await createMutation.mutateAsync({
        branchId,
        customerId: form.customerId,
        poNumber: form.poNumber.trim() || null,
        poDate: form.poDate || null,
        requiredDeliveryDate: form.requiredDeliveryDate || null,
        notes: form.notes.trim() || null,
      });

      try {
        setProgress("Uploading and verifying PDF…");
        await uploadMutation.mutateAsync({ orderId, file });
        toast.success("Production Order created with its PDF.");
      } catch (uploadError) {
        const message = uploadError instanceof Error ? uploadError.message : "unknown error";
        // Surface the precise server error message (e.g. naming the conflicting
        // order's PO number) instead of blindly appending a generic suffix.
        const isDuplicateConflict =
          /This PDF is already attached to production order /.test(message);
        if (isDuplicateConflict) {
          toast.warning(
            `Order created, but the PDF upload failed: ${message}`,
          );
        } else {
          toast.warning(
            `Order created, but the PDF upload failed: ${message}. Open the order to upload it again.`,
          );
        }
      }

      setCreateOpen(false);
      resetForm();
      navigate(`/incoming-production-orders/${orderId}`);
    } catch (createError) {
      toast.error(
        createError instanceof Error
          ? createError.message
          : "Could not create the incoming production order.",
      );
    } finally {
      setBusy(false);
      setProgress("");
    }
  };

  const handleDeleteOrder = async () => {
    const orderId = deleteTarget;
    if (!orderId) return;
    try {
      const result = await deleteOrderMutation.mutateAsync(orderId);
      if (!result.success) {
        toast.error(result.message);
        return;
      }
      setDeleteTarget(null);
      toast.success(result.message);
      await refetch();
    } catch (deleteError) {
      toast.error(
        deleteError instanceof Error
          ? deleteError.message
          : "Could not delete the incoming production order.",
      );
    }
  };

  const handleSaveCustomer = async () => {
    const name = createCustomerName.trim();
    if (!name) return;
    try {
      const result = await createCustomerMutation.mutateAsync(name);
      if (!result.success) {
        toast.error(result.message);
        return;
      }
      if (result.customer) {
        setForm((current) => ({
          ...current,
          customerId: result.customer?.id ?? current.customerId,
        }));
      }
      setCreateCustomerOpen(false);
      setCreateCustomerName("");
      toast.success("Customer created.");
    } catch (customerError) {
      toast.error(
        customerError instanceof Error ? customerError.message : "Could not create the customer.",
      );
    }
  };

  if (roleLoading || authoritativeLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
              <FileSearch className="h-5 w-5" />
            </div>
            <div>
              <PageTitle>
                Incoming <span className="text-gradient">Production Orders</span>
              </PageTitle>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                Each order keeps one customer PDF. Upload, view, delete and re-upload the PDF
                without changing the order or customer.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {canManage && (
              <Button onClick={() => setCreateOpen(true)} disabled={!branchId}>
                <Plus className="mr-2 h-4 w-4" />
                New Production Order
              </Button>
            )}
          </div>
        </div>

        {!branchId ? (
          <Card className="glass border-warning/40">
            <CardHeader>
              <CardTitle className="text-base">No active branch selected</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>
                Select a branch on the Main Dashboard. Incoming Production Orders will then show
                only that branch's records.
              </p>
              <p className="text-xs">
                {branches.length
                  ? "Available branches: " + branches.map((branch) => branch.name).join(", ")
                  : "No branches are visible for this account."}
              </p>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <FileText className="h-5 w-5 text-primary" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      Total orders
                    </p>
                    <p className="text-2xl font-semibold">{stats.total}</p>
                  </div>
                </CardContent>
              </Card>
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <Clock className="h-5 w-5 text-warning" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Draft</p>
                    <p className="text-2xl font-semibold">{stats.drafts}</p>
                  </div>
                </CardContent>
              </Card>
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <CheckCircle2 className="h-5 w-5 text-success" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Sent</p>
                    <p className="text-2xl font-semibold">{stats.sent}</p>
                  </div>
                </CardContent>
              </Card>
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <FileText className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      PDF attached
                    </p>
                    <p className="text-2xl font-semibold">{stats.withPdf}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {stats.missing} missing a PDF
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card className="glass">
              <CardHeader className="flex flex-col gap-3 space-y-0 md:flex-row md:items-center md:justify-between">
                <CardTitle className="text-base">Incoming documents</CardTitle>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      value={search}
                      onChange={(event) => {
                        setSearch(event.target.value);
                        setPage(1);
                      }}
                      placeholder="Search PO number, customer or branch"
                      className="w-full pl-8 sm:w-64"
                    />
                  </div>
                  <Select
                    value={statusFilter}
                    onValueChange={(value) => {
                      setStatusFilter(value);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger className="w-full sm:w-40">
                      <Filter className="mr-1 h-3.5 w-3.5" />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All statuses</SelectItem>
                      <SelectItem value="draft">Draft</SelectItem>
                      <SelectItem value="sent">Sent</SelectItem>
                      <SelectItem value="rejected">Rejected</SelectItem>
                    </SelectContent>
                  </Select>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        className="h-10 w-full justify-start gap-2 px-3 font-normal hover:bg-background hover:text-foreground data-[state=open]:border-primary/50 data-[state=open]:bg-background data-[state=open]:text-foreground sm:w-48"
                        aria-label="Filter by date"
                      >
                        <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className={dateFilter ? "" : "text-muted-foreground"}>
                          {dateFilter ? format(parseISO(dateFilter), "d MMM yyyy") : "All dates"}
                        </span>
                        {dateFilter && (
                          <span
                            role="button"
                            tabIndex={0}
                            aria-label="Clear date filter"
                            className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              setDateFilter("");
                              setPage(1);
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter" && event.key !== " ") return;
                              event.preventDefault();
                              event.stopPropagation();
                              setDateFilter("");
                              setPage(1);
                            }}
                          >
                            <X className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="end">
                      <Calendar
                        mode="single"
                        captionLayout="dropdown"
                        selected={dateFilter ? parseISO(dateFilter) : undefined}
                        defaultMonth={dateFilter ? parseISO(dateFilter) : new Date()}
                        onSelect={(day) => {
                          if (!day) return;
                          setDateFilter(format(day, "yyyy-MM-dd"));
                          setPage(1);
                        }}
                        autoFocus
                      />
                      <div className="flex items-center justify-between gap-2 border-t p-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setDateFilter("");
                            setPage(1);
                          }}
                          disabled={!dateFilter}
                        >
                          Clear
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setDateFilter(format(new Date(), "yyyy-MM-dd"));
                            setPage(1);
                          }}
                        >
                          Today
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
              </CardHeader>
              <CardContent>
                {error ? (
                  <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
                    Could not load incoming production orders. {(error as Error).message}
                  </p>
                ) : isLoading ? (
                  <div className="flex h-40 items-center justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border/70 p-10 text-center">
                    <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
                    <p className="mt-3 font-medium">
                      {orders.length ? "No orders match the filters" : "No incoming orders yet"}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {orders.length
                        ? "Adjust the search or filters to see more orders."
                        : canManage
                          ? "Create an order, select its customer and upload one PDF."
                          : "Orders for your branch will appear here."}
                    </p>
                    {canManage && orders.length === 0 && (
                      <Button className="mt-4" onClick={() => setCreateOpen(true)}>
                        <Plus className="mr-2 h-4 w-4" />
                        New Production Order
                      </Button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>PO number</TableHead>
                            <TableHead>Customer</TableHead>
                            <TableHead className="hidden lg:table-cell">Branch</TableHead>
                            <TableHead>PO date</TableHead>
                            <TableHead className="hidden md:table-cell">Sales order</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>PDF</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {paged.map((order) => {
                            const document = documentByOrder.get(order.id) ?? null;
                            return (
                              <TableRow
                                key={order.id}
                                className="cursor-pointer"
                                onClick={() => navigate(`/incoming-production-orders/${order.id}`)}
                              >
                                <TableCell>
                                  <div className="font-mono text-xs">{order.po_number || "—"}</div>
                                  <div className="text-[10px] text-muted-foreground">
                                    Created {dateOnly(order.created_at)}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="font-medium">
                                    {formatCustomerName(order, customers)}
                                  </div>
                                  <div className="text-[10px] text-muted-foreground">
                                    Uploaded {dateOnly(order.uploaded_at ?? order.created_at)}
                                  </div>
                                </TableCell>
                                <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                                  {branchName(order.branch_id)}
                                </TableCell>
                                <TableCell>{dateOnly(order.po_date)}</TableCell>
                                <TableCell className="hidden font-mono text-xs md:table-cell">
                                  {order.sales_order_number || "—"}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={statusClass(order.status)}>
                                    {statusText[order.status]}
                                  </Badge>
                                  {order.status === "sent" && order.sent_at && (
                                    <div className="mt-1 text-[10px] text-muted-foreground">
                                      {dateOnly(order.sent_at)}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell>
                                  {documentsLoading ? (
                                    <span className="text-xs text-muted-foreground">…</span>
                                  ) : document ? (
                                    <Badge
                                      variant="outline"
                                      className="gap-1 border-success/30 text-success"
                                    >
                                      <FileText className="h-3 w-3" />
                                      Attached
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline" className="text-muted-foreground">
                                      Missing
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="flex items-center justify-end gap-1">
                                    <Button variant="ghost" size="sm" asChild>
                                      <Link
                                        to={`/incoming-production-orders/${order.id}`}
                                        onClick={(event) => event.stopPropagation()}
                                      >
                                        Open
                                        <ArrowRight className="ml-1 h-3.5 w-3.5" />
                                      </Link>
                                    </Button>
                                    {document && (
                                      <Button variant="ghost" size="sm" asChild>
                                        <Link
                                          to={`/incoming-production-orders/${order.id}/pdf`}
                                          onClick={(event) => event.stopPropagation()}
                                        >
                                          <FileText className="h-4 w-4" />
                                          <span className="sr-only">View PDF</span>
                                        </Link>
                                      </Button>
                                    )}
                                    {canManage && (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          setDeleteTarget(order.id);
                                        }}
                                        disabled={deleteOrderMutation.isPending}
                                      >
                                        <Trash2 className="h-4 w-4" />
                                        <span className="sr-only">Delete order</span>
                                      </Button>
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>

                    <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
                      <span>
                        Showing {pageStart}–{pageEnd} of {filtered.length}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setPage((value) => Math.max(1, value - 1))}
                          disabled={currentPage <= 1}
                          aria-label="Previous page"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </Button>
                        {buildPageTokens(currentPage, totalPages).map((token, index) =>
                          token === "ellipsis" ? (
                            <span
                              key={`ellipsis-${index}`}
                              className="px-1 text-sm text-muted-foreground"
                              aria-hidden="true"
                            >
                              …
                            </span>
                          ) : (
                            <Button
                              key={token}
                              variant={token === currentPage ? "default" : "outline"}
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => setPage(token)}
                              disabled={token === currentPage}
                              aria-current={token === currentPage ? "page" : undefined}
                              aria-label={`Page ${token}`}
                            >
                              {token}
                            </Button>
                          ),
                        )}
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
                          disabled={currentPage >= totalPages}
                          aria-label="Next page"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!busy) {
            setCreateOpen(open);
            if (!open) resetForm();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Incoming Production Order</DialogTitle>
            <DialogDescription>
              Select the customer, add the PO details and upload the single customer PDF. The order
              is created for the active branch.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="incoming-po-customer">Customer</Label>
              <Select
                value={form.customerId || "none"}
                onValueChange={(value) => {
                  if (value === "create-customer") {
                    setCreateCustomerOpen(true);
                    return;
                  }
                  setForm((current) => ({
                    ...current,
                    customerId: value === "none" ? "" : value,
                  }));
                }}
                disabled={busy}
              >
                <SelectTrigger id="incoming-po-customer">
                  <SelectValue placeholder="Select a customer" />
                </SelectTrigger>
                <SelectContent className="z-50 bg-popover">
                  <SelectItem value="none">Select a customer</SelectItem>
                  {customers.map((customer) => (
                    <SelectItem key={customer.id} value={customer.id}>
                      {customer.name}
                    </SelectItem>
                  ))}
                  <SelectItem value="create-customer">+ Create New Customer</SelectItem>
                </SelectContent>
              </Select>
              {!customers.length && (
                <p className="text-xs text-warning">
                  No customers are available for this branch. Create the customer first.
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => setCreateCustomerOpen(true)}
                disabled={busy}
              >
                <Plus className="mr-2 h-4 w-4" />
                Create New Customer
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="incoming-po-number">Customer PO number</Label>
                <Input
                  id="incoming-po-number"
                  value={form.poNumber}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, poNumber: event.target.value }))
                  }
                  placeholder="PO-001"
                  disabled={busy}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="incoming-po-date">PO date</Label>
                <Input
                  id="incoming-po-date"
                  type="date"
                  value={form.poDate}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, poDate: event.target.value }))
                  }
                  disabled={busy}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="incoming-po-delivery">Required delivery</Label>
                <Input
                  id="incoming-po-delivery"
                  type="date"
                  value={form.requiredDeliveryDate}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      requiredDeliveryDate: event.target.value,
                    }))
                  }
                  disabled={busy}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="incoming-po-notes">Notes (optional)</Label>
              <Input
                id="incoming-po-notes"
                value={form.notes}
                onChange={(event) =>
                  setForm((current) => ({ ...current, notes: event.target.value }))
                }
                placeholder="Optional note about this order"
                disabled={busy}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="incoming-po-file">Customer PDF</Label>
              <Input
                id="incoming-po-file"
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                disabled={busy}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
              <p className="text-xs text-muted-foreground">
                PDF only, maximum 25 MB. The server verifies the bytes before attaching it.
              </p>
              {file && (
                <p className="text-xs text-muted-foreground">
                  {file.name} · {(file.size / 1024).toFixed(1)} KB
                </p>
              )}
            </div>

            {busy && (
              <div className="flex items-center gap-2 text-sm text-primary">
                <Loader2 className="h-4 w-4 animate-spin" />
                {progress || "Working…"}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleCreate()}
              disabled={busy || !form.customerId || !file}
            >
              {busy ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Upload className="mr-2 h-4 w-4" />
              )}
              Create & upload PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={createCustomerOpen}
        onOpenChange={(open) => {
          if (!open) setCreateCustomerOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Customer</DialogTitle>
            <DialogDescription>
              Add a customer master record for incoming production orders. The customer will be
              assigned to the active branch.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="incoming-po-customer-name">Customer Name</Label>
              <Input
                id="incoming-po-customer-name"
                value={createCustomerName}
                onChange={(event) => setCreateCustomerName(event.target.value)}
                placeholder="e.g. JOST INDIA AUTO COMPONENT PVT. LTD."
                disabled={createCustomerMutation.isPending}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCreateCustomerOpen(false)}
              disabled={createCustomerMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleSaveCustomer()}
              disabled={createCustomerMutation.isPending || !createCustomerName.trim()}
            >
              {createCustomerMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-2 h-4 w-4" />
              )}
              Save Customer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this Incoming PO permanently?</DialogTitle>
            <DialogDescription>
              This will delete the selected PO, its associated records and uploaded PDF files. The
              customer record and other POs will not be affected. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs text-warning">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              The incoming production order, its PDF records, line items and uploaded files will be
              permanently deleted. The customer master record and other POs are not affected.
            </span>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteOrderMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDeleteOrder()}
              disabled={deleteOrderMutation.isPending}
            >
              {deleteOrderMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="mr-2 h-4 w-4" />
              )}
              Delete Permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
