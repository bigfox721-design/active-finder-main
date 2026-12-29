import { useMemo, useRef, useState } from "react";
import { useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { useIncomingCustomers } from "@/hooks/useIncomingProductionOrders";
import {
  useBigfoxSalesOrders,
  useCreateBigfoxSalesOrder,
  useUpdateBigfoxSalesOrder,
  useRegisterBigfoxSoDocument,
  useSetBigfoxSalesOrderPoReference,
  uploadBigfoxSoPdf,
} from "@/hooks/useBigfoxSalesOrders";
import {
  extractAndParseBigfoxSalesOrder,
  parsedLinesToRpcLines,
  totalsFromRpcLines,
} from "@/lib/bigfox-sales-order-pdf";
import {
  BIGFOX_SO_BUCKET,
  statusClass,
  type BigfoxSalesOrderStatus,
} from "@/lib/bigfox-sales-order";
import {
  ArrowRight,
  FileText,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// Normalization consistent with database normalize_po_number():
//   NULLIF(upper(regexp_replace(coalesce(p_value, ''), '[^a-zA-Z0-9]', '', 'g')), '')
// Returns: null for NULL/empty/punctuation-only/whitespace-only input;
//          uppercase alphanumeric string otherwise.
const normalizePoNumber = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const cleaned = String(value)
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
  return cleaned ? cleaned : null;
};

// Validation: reject non-empty references that normalize to NULL.
const validateCustomerPoNumber = (
  raw: string | null | undefined,
): { valid: boolean; normalized: string | null; message: string | null } => {
  if (!raw) return { valid: true, normalized: null, message: null };
  const trimmed = String(raw).trim();
  if (!trimmed)
    return { valid: false, normalized: null, message: "Customer PO reference cannot be blank." };
  const normalized = normalizePoNumber(trimmed);
  if (!normalized) {
    return {
      valid: false,
      normalized: null,
      message:
        "PO reference must contain at least one alphanumeric character. " +
        "Punctuation-only or whitespace-only references are not valid.",
    };
  }
  return { valid: true, normalized, message: null };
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

const PAGE_SIZE = 10;

const statusText: Record<BigfoxSalesOrderStatus, string> = {
  draft: "Draft",
  confirmed: "Confirmed",
  sent: "Sent",
  partially_dispatched: "Partially Dispatched",
  dispatched: "Dispatched",
  triplicate_pending: "Triplicate Pending",
  triplicate_received: "Triplicate Received",
  partially_delivered: "Partially Delivered",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const statusOrder: BigfoxSalesOrderStatus[] = [
  "draft",
  "confirmed",
  "sent",
  "partially_dispatched",
  "dispatched",
  "triplicate_pending",
  "triplicate_received",
  "partially_delivered",
  "delivered",
  "cancelled",
];

const formatInr = (value: number | string | null | undefined) => {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return "—";
  return amount.toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const parseOrderValue = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100) / 100;
};

const timeOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date
    .toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: true })
    .toUpperCase();
};

export default function BigfoxSalesOrdersPage() {
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();
  const branchId = authoritativeBranchId;
  // Managers have view-only access to Sales Orders.
  const canManage = role?.role === "accounts";

  const { data: orders = [], isLoading, refetch, isFetching } = useBigfoxSalesOrders(branchId);
  const { data: customers = [] } = useIncomingCustomers(branchId);
  const createMutation = useCreateBigfoxSalesOrder();
  const updateMutation = useUpdateBigfoxSalesOrder();
  const registerMutation = useRegisterBigfoxSoDocument();

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerGstin, setCustomerGstin] = useState("");
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [soNumber, setSoNumber] = useState("");
  const [customerPoNumber, setCustomerPoNumber] = useState("");
  const [customerPoNumberError, setCustomerPoNumberError] = useState<string | null>(null);
  const [customerPoNumberValid, setCustomerPoNumberValid] = useState(true);
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [orderValue, setOrderValue] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<BigfoxSalesOrderStatus | "all">("all");
  const [page, setPage] = useState(1);

  const reset = () => {
    setCustomerName("");
    setCustomerGstin("");
    setCustomerId(null);
    setSoNumber("");
    setCustomerPoNumber("");
    setCustomerPoNumberError(null);
    setCustomerPoNumberValid(true);
    setOrderDate(new Date().toISOString().slice(0, 10));
    setOrderValue("");
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleCreate = async () => {
    if (!branchId) {
      toast.error("No branch selected");
      return;
    }
    // Validate customer PO number
    const poValidation = validateCustomerPoNumber(customerPoNumber);
    if (!poValidation.valid) {
      setCustomerPoNumberError(poValidation.message ?? "Invalid customer PO reference");
      setCustomerPoNumberValid(false);
      return;
    }
    setCustomerPoNumberError(null);
    setCustomerPoNumberValid(true);
    if (!soNumber.trim()) {
      toast.error("Sales Order number is required");
      setCustomerPoNumberValid(false);
      return;
    }
    const manualOrderValue = parseOrderValue(orderValue);
    if (orderValue.trim() && manualOrderValue === null) {
      toast.error("Order Value must be a valid non-negative amount");
      return;
    }
    setBusy(true);
    try {
      let extracted: Record<string, unknown> | null = null;
      let rpcLines: ReturnType<typeof parsedLinesToRpcLines> = [];
      let pdfOrderValue: number | null = null;
      if (file) {
        try {
          const result = await extractAndParseBigfoxSalesOrder(file);
          extracted = {
            text: result.extraction.text.slice(0, 200000),
            page_count: result.extraction.pageCount,
            scanned_likely: result.extraction.scannedLikely,
            warnings: result.extraction.warnings,
            parsed: result.parsed,
          };
          // The create/update RPCs persist lines from this payload. Without
          // this mapping the draft was always saved with zero lines and ₹0
          // totals even though the PDF had been parsed.
          rpcLines = parsedLinesToRpcLines(result.parsed.lines);
          const parsedGrandTotal =
            result.parsed.grand_total != null && Number.isFinite(Number(result.parsed.grand_total))
              ? Math.round(Math.max(Number(result.parsed.grand_total), 0) * 100) / 100
              : null;
          pdfOrderValue =
            parsedGrandTotal ??
            (rpcLines.length > 0 ? totalsFromRpcLines(rpcLines).grand_total : null);
          // Prefill header fields from extracted data when available (editable).
          if (!customerName && result.parsed.customer_name)
            setCustomerName(result.parsed.customer_name);
          if (!customerGstin && result.parsed.customer_gstin)
            setCustomerGstin(result.parsed.customer_gstin);
          if (!soNumber && result.parsed.so_number) setSoNumber(result.parsed.so_number);
          if (result.parsed.order_date) setOrderDate(result.parsed.order_date);
          if (!orderValue.trim() && pdfOrderValue != null) setOrderValue(String(pdfOrderValue));
        } catch (e) {
          extracted = { extraction_error: e instanceof Error ? e.message : "unknown" };
        }
      }
      const result = await createMutation.mutateAsync({
        branchId,
        customerId,
        customerName: customerName.trim() || null,
        customerGstin: customerGstin.trim() || null,
        soNumber: soNumber.trim(),
        customerPoNumber: customerPoNumber.trim() || null,
        orderDate,
        notes: null,
        extractedPayload: extracted,
        lines: rpcLines,
      });
      if (result?.po_reference_error) {
        toast.warning(
          `Sales Order created, but the customer PO reference was not saved: ${result.po_reference_error}`,
        );
      }
      const orderId = result?.sales_order_id;
      const lineTotals = rpcLines.length > 0 ? totalsFromRpcLines(rpcLines) : null;
      const effectiveOrderValue = manualOrderValue ?? pdfOrderValue;
      const headerTotals =
        manualOrderValue != null
          ? { subtotal: manualOrderValue, tax_total: 0, grand_total: manualOrderValue }
          : (lineTotals ??
            (effectiveOrderValue != null
              ? { subtotal: effectiveOrderValue, tax_total: 0, grand_total: effectiveOrderValue }
              : null));
      if (orderId && headerTotals) {
        // create_bigfox_sales_order() does not write header totals, so apply
        // them through the update RPC (draft-only, accounts/manager).
        try {
          await updateMutation.mutateAsync({
            orderId,
            header: headerTotals,
            lines: rpcLines,
          });
        } catch (e) {
          toast.warning(
            `Draft saved, but order totals were not applied: ${
              e instanceof Error ? e.message : "unknown"
            }`,
          );
        }
      }
      if (file && orderId) {
        try {
          const uploaded = await uploadBigfoxSoPdf(branchId, orderId, file);
          await registerMutation.mutateAsync({
            orderId,
            branchId,
            path: uploaded.path,
            fileName: uploaded.fileName,
            sha256: uploaded.sha256,
            size: uploaded.size,
          });
        } catch (e) {
          toast.warning(
            `Draft saved, but PDF upload failed: ${e instanceof Error ? e.message : "unknown"}`,
          );
        }
      }
      toast.success(
        rpcLines.length > 0
          ? `Sales Order draft created with ${rpcLines.length} line${rpcLines.length === 1 ? "" : "s"}`
          : "Sales Order draft created",
      );
      setOpen(false);
      reset();
      if (orderId) navigate(`/bigfox-sales-orders/${orderId}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create Sales Order");
    } finally {
      setBusy(false);
    }
  };

  const customerOptions = useMemo(() => {
    const q = customerName.trim().toLowerCase();
    if (!q) return [];
    return customers
      .filter((c) => {
        const gstin = (c as { gst_number?: string | null }).gst_number ?? "";
        return (c.name ?? "").toLowerCase().includes(q) || gstin.toLowerCase().includes(q);
      })
      .slice(0, 8);
  }, [customers, customerName]);

  const currentOrders = useMemo(
    () => orders.filter((order) => order.is_current !== false),
    [orders],
  );

  const filteredOrders = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return currentOrders.filter((order) => {
      if (statusFilter !== "all" && order.status !== statusFilter) return false;
      if (!needle) return true;
      return (
        order.so_number.toLowerCase().includes(needle) ||
        (order.customer_name ?? "").toLowerCase().includes(needle) ||
        (order.customer_gstin ?? "").toLowerCase().includes(needle)
      );
    });
  }, [currentOrders, search, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageStart = filteredOrders.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const pageEnd = Math.min(currentPage * PAGE_SIZE, filteredOrders.length);
  const pagedOrders = filteredOrders.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const pageNumbers = useMemo(() => {
    const count = Math.min(5, totalPages);
    let start = Math.max(1, currentPage - 2);
    if (start + count - 1 > totalPages) start = Math.max(1, totalPages - count + 1);
    return Array.from({ length: count }, (_, index) => start + index);
  }, [currentPage, totalPages]);

  const handleRefresh = async () => {
    try {
      const result = await refetch();
      if (result.error) throw result.error;
      toast.success("Sales Orders refreshed");
    } catch (e: unknown) {
      toast.error(`Could not refresh: ${e instanceof Error ? e.message : "unknown error"}`);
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
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>Sales Orders</PageTitle>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              Sales Order master with live remaining customer requirement. Original uploaded PDFs
              are preserved; quantities are derived from invoice links.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <Button onClick={() => setOpen(true)} disabled={!branchId}>
                <Plus className="mr-1.5 h-4 w-4" />
                New Sales Order
              </Button>
            )}
          </div>
        </div>

        {!branchId ? (
          <Card className="glass border-warning/40">
            <CardHeader>
              <CardTitle className="text-base">No active branch selected</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              Select a branch on the Main Dashboard to view its Sales Orders.
            </CardContent>
          </Card>
        ) : (
          <Card className="glass overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-border/60 p-4 sm:flex-row sm:items-center sm:gap-3 sm:p-5">
              <div className="relative w-full sm:max-w-[360px]">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
                  placeholder="Search by SO No., Customer, PO No..."
                  className="h-9 bg-background/40 pl-9"
                />
              </div>
              <Select
                value={statusFilter}
                onValueChange={(value) => {
                  setStatusFilter(value as BigfoxSalesOrderStatus | "all");
                  setPage(1);
                }}
              >
                <SelectTrigger
                  aria-label="Filter by status"
                  className="h-9 w-full bg-background/40 sm:w-[160px]"
                >
                  <Filter className="h-3.5 w-3.5" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  {statusOrder.map((status) => (
                    <SelectItem key={status} value={status}>
                      {statusText[status]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                className="h-9 bg-background/40 sm:ml-auto"
                onClick={handleRefresh}
                disabled={isFetching}
              >
                {isFetching ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span className="ml-1.5">Refresh</span>
              </Button>
            </div>

            {isLoading ? (
              <div className="flex items-center justify-center p-10">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : currentOrders.length === 0 ? (
              <p className="p-10 text-center text-sm text-muted-foreground">No Sales Orders yet.</p>
            ) : filteredOrders.length === 0 ? (
              <div className="p-8 text-center">
                <p className="font-medium">No Sales Orders match your search or filters</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Adjust the search or status filter to see more orders.
                </p>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border/60 text-[11px] uppercase tracking-wide text-muted-foreground">
                        <th className="whitespace-nowrap px-4 py-3 text-left font-medium">
                          SO No.
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-left font-medium">
                          Customer
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-left font-medium">
                          PO ref#
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-left font-medium">
                          ORDER DATE
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-right font-medium">
                          Order Value (₹)
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-left font-medium">
                          Status
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-left font-medium">
                          Last Updated
                        </th>
                        <th className="whitespace-nowrap px-4 py-3 text-center font-medium">
                          Action
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedOrders.map((order) => (
                        <tr
                          key={order.id}
                          className="border-b border-border/40 transition-colors last:border-b-0 hover:bg-muted/30"
                        >
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-primary">
                            {order.so_number}
                          </td>
                          <td className="px-4 py-3">{order.customer_name || "—"}</td>
                          <td className="px-4 py-3">
                            {order.customer_po_number ? (
                              <span className="font-mono text-xs text-foreground">
                                {order.customer_po_number}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs">
                            {dateOnly(order.order_date)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
                            {formatInr(order.grand_total)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <Badge variant="outline" className={statusClass(order.status)}>
                              {statusText[order.status] ?? order.status}
                            </Badge>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-xs">
                            <div>{dateOnly(order.updated_at)}</div>
                            <div className="text-muted-foreground">
                              {timeOnly(order.updated_at)}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-primary hover:bg-primary/10 hover:text-primary"
                              onClick={() => navigate(`/bigfox-sales-orders/${order.id}`)}
                              aria-label={`Open ${order.so_number}`}
                            >
                              <ArrowRight className="h-4 w-4" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 p-4 text-xs text-muted-foreground">
                  <span>
                    Showing {pageStart} to {pageEnd} of {filteredOrders.length} entries
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Previous page"
                      disabled={currentPage <= 1}
                      onClick={() => setPage(currentPage - 1)}
                      className="grid h-6 w-6 place-items-center rounded border border-border/60 hover:bg-muted/50 disabled:opacity-40"
                    >
                      ‹
                    </button>
                    {pageNumbers.map((pageNumber) => (
                      <button
                        key={pageNumber}
                        type="button"
                        aria-label={`Page ${pageNumber}`}
                        aria-current={pageNumber === currentPage ? "page" : undefined}
                        onClick={() => setPage(pageNumber)}
                        className={
                          pageNumber === currentPage
                            ? "grid h-6 min-w-6 place-items-center rounded border border-primary/50 bg-primary/15 px-1.5 font-semibold tabular-nums text-primary transition-colors"
                            : "grid h-6 min-w-6 place-items-center rounded border border-border/60 px-1.5 tabular-nums text-muted-foreground transition-colors hover:bg-muted/50"
                        }
                      >
                        {pageNumber}
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-label="Next page"
                      disabled={currentPage >= totalPages}
                      onClick={() => setPage(currentPage + 1)}
                      className="grid h-6 w-6 place-items-center rounded border border-border/60 hover:bg-muted/50 disabled:opacity-40"
                    >
                      ›
                    </button>
                  </div>
                </div>
              </>
            )}
          </Card>
        )}

        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (busy) return;
            setOpen(next);
            if (!next) reset();
          }}
        >
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>New Sales Order</DialogTitle>
              <DialogDescription>
                Create a draft Sales Order. Attach the customer's original PDF and its details will
                be read automatically where possible.
              </DialogDescription>
            </DialogHeader>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="bfso-customer">Customer name</Label>
                <div className="relative">
                  <Input
                    id="bfso-customer"
                    value={customerName}
                    onChange={(e) => {
                      setCustomerName(e.target.value);
                      setCustomerId(null);
                    }}
                    placeholder="Search or type customer name"
                    autoComplete="off"
                  />
                  {!customerId && customerOptions.length > 0 && (
                    <div className="absolute z-50 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-lg">
                      {customerOptions.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                          onClick={() => {
                            setCustomerName(c.name ?? "");
                            setCustomerId(c.id);
                          }}
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="bfso-gstin">Customer GSTIN</Label>
                  <Input
                    id="bfso-gstin"
                    value={customerGstin}
                    onChange={(e) => setCustomerGstin(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="bfso-date">Order date</Label>
                  <Input
                    id="bfso-date"
                    type="date"
                    value={orderDate}
                    onChange={(e) => setOrderDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-number">Sales Order number *</Label>
                <Input
                  id="bfso-number"
                  value={soNumber}
                  onChange={(e) => setSoNumber(e.target.value)}
                  placeholder="e.g. SO/2026/0001"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-po-number">PO REF#</Label>
                <Input
                  id="bfso-po-number"
                  value={customerPoNumber}
                  onChange={(e) => {
                    const value = e.target.value;
                    setCustomerPoNumber(value);
                    // Re-validate on every keystroke so the Create button
                    // recovers once the reference becomes valid again after a
                    // failed submit (handleCreate only re-runs on click).
                    const validation = validateCustomerPoNumber(value);
                    setCustomerPoNumberValid(validation.valid);
                    if (validation.valid) setCustomerPoNumberError(null);
                  }}
                  placeholder="Customer's PO number, e.g. PO/2026/014"
                  autoComplete="off"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-order-value">Order Value (₹)</Label>
                <Input
                  id="bfso-order-value"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={orderValue}
                  onChange={(e) => setOrderValue(e.target.value)}
                  placeholder="e.g. 125000"
                />
                <p className="text-xs text-muted-foreground">
                  Optional. Auto-filled from the PDF when available.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label>Original PDF</Label>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
                    <Upload className="mr-1.5 h-4 w-4" />
                    Choose PDF
                  </Button>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {file ? file.name : "No file selected"}
                  </span>
                  {file && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setFile(null);
                        if (fileRef.current) fileRef.current.value = "";
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {customerPoNumberError && (
              <p className="text-xs text-danger mt-2">{customerPoNumberError}</p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                  reset();
                }}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleCreate}
                disabled={busy || !soNumber.trim() || !customerPoNumberValid}
                className={
                  busy || !soNumber.trim() || !customerPoNumberValid
                    ? "opacity-50 cursor-not-allowed"
                    : undefined
                }
              >
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                Create Draft
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AppShell>
  );
}
