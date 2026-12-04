import { useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  FileSearch,
  FileText,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Upload,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Button } from "@/components/ui/button";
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
  uploadIncomingPoPdf,
  useCreateIncomingOrder,
  useIncomingCustomers,
  useIncomingItemSummary,
  useIncomingOrders,
  useIncomingProducts,
  useIncomingSubProducts,
  useRegisterIncomingDocument,
  useVerifyIncomingPoDocument,
} from "@/hooks/useIncomingProductionOrders";
import { extractAndParsePdf } from "@/lib/pdf-text";
import { formatCustomerName, isPdfFile, type IncomingOrder } from "@/lib/incoming-po";
import { fmtNum } from "@/lib/format";
import { Link, useNavigate } from "@/lib/router-shim";

const dateOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
};

export default function IncomingProductionOrdersPage() {
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading, branches } = useBranch();

  const isAccounts = role?.role === "accounts";
  const canEdit = role?.role === "manager" || role?.role === "user";
  const branchId = authoritativeBranchId;

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const {
    data: orders = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useIncomingOrders(branchId, isAccounts);
  const { data: customers = [] } = useIncomingCustomers(branchId);
  const { data: products = [] } = useIncomingProducts(branchId);
  const { data: subProducts = [] } = useIncomingSubProducts();
  const { data: itemSummary = [] } = useIncomingItemSummary(branchId);

  const createMutation = useCreateIncomingOrder();
  const registerMutation = useRegisterIncomingDocument();
  const verifyMutation = useVerifyIncomingPoDocument();

  const summaryByOrder = useMemo(() => {
    const map = new Map<string, { lines: number; qty: number }>();
    for (const row of itemSummary) {
      const existing = map.get(row.order_id) ?? { lines: 0, qty: 0 };
      existing.lines += 1;
      existing.qty += Number(row.quantity ?? 0);
      map.set(row.order_id, existing);
    }
    return map;
  }, [itemSummary]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== "all" && order.status !== statusFilter) return false;
      if (!needle) return true;
      const customer = formatCustomerName(order, customers).toLowerCase();
      return (
        customer.includes(needle) ||
        (order.po_number ?? "").toLowerCase().includes(needle) ||
        (order.customer_name_raw ?? "").toLowerCase().includes(needle)
      );
    });
  }, [orders, customers, search, statusFilter]);

  const stats = useMemo(() => {
    const confirmed = orders.filter((o) => o.status === "confirmed").length;
    const drafts = orders.filter((o) => o.status === "draft").length;
    const rejected = orders.filter((o) => o.status === "rejected").length;
    const qty = orders.reduce((sum, o) => sum + (summaryByOrder.get(o.id)?.qty ?? 0), 0);
    return { confirmed, drafts, rejected, qty };
  }, [orders, summaryByOrder]);

  const resetUpload = () => {
    setFile(null);
    setProgress("");
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleUpload = async () => {
    if (!branchId) {
      toast.error("No active branch selected. Choose one on the Main Dashboard.");
      return;
    }
    if (!file) {
      toast.error("Select a PDF first");
      return;
    }
    if (!isPdfFile(file)) {
      toast.error("Only PDF files up to 25 MB are accepted");
      return;
    }

    setBusy(true);
    let orderId: string | null = null;
    let uploadFailed = false;
    try {
      setProgress("Reading PDF…");
      const extracted = await extractAndParsePdf(file, products, subProducts, customers);
      const parsed = extracted.parsed;

      const items = parsed.lines.map((line) => ({
        raw_code: line.raw_code,
        raw_description: line.raw_description,
        raw_quantity: line.raw_quantity,
        raw_unit: line.raw_unit,
        raw_rate: line.raw_rate,
        raw_payload: line.raw_payload,
        product_id: line.product_id,
        sub_product_id: line.sub_product_id,
        match_status: line.match_status,
        match_confidence: line.match_confidence,
        quantity: line.quantity,
        unit: line.unit,
        unit_price: line.unit_price,
        notes: line.notes,
      }));

      setProgress("Creating draft…");
      orderId = await createMutation.mutateAsync({
        branchId,
        customerId: parsed.customerId,
        customerNameRaw: parsed.customerName,
        poNumber: parsed.poNumber,
        poDate: parsed.poDate,
        requiredDeliveryDate: parsed.requiredDeliveryDate,
        notes: null,
        extractionStatus: extracted.extractionStatus,
        extractionSource: extracted.extractionSource,
        extractionPayload: {
          parser: "local-pdf-text-v1",
          extracted_at: new Date().toISOString(),
          text: extracted.extraction.text.slice(0, 500000),
          page_count: extracted.extraction.pageCount,
          scanned_likely: extracted.extraction.scannedLikely,
          warnings: parsed.warnings,
          raw_lines: parsed.lines.map((line) => line.raw_payload),
        },
        items,
      });

      try {
        setProgress("Uploading PDF…");
        const uploaded = await uploadIncomingPoPdf(branchId, orderId, file);
        await registerMutation.mutateAsync({
          orderId,
          path: uploaded.path,
          fileName: uploaded.fileName,
          sha256: uploaded.sha256,
        });
        try {
          sessionStorage.removeItem(`incoming-po-upload-error-${orderId}`);
        } catch {
          // Ignore storage failures; the PDF is registered.
        }
        try {
          setProgress("Verifying PDF…");
          await verifyMutation.mutateAsync({
            orderId,
            documentId: null,
            storagePath: uploaded.path,
            expectedSha256: uploaded.sha256,
          });
        } catch (verifyError: any) {
          toast.error(
            `PDF uploaded and registered, but server-side verification failed: ${
              verifyError?.message ?? "unknown error"
            }`,
          );
        }
      } catch (uploadError: any) {
        uploadFailed = true;
        const uploadMessage = uploadError?.message ?? "unknown error";
        try {
          sessionStorage.setItem(
            `incoming-po-upload-error-${orderId}`,
            String(uploadMessage).slice(0, 500),
          );
        } catch {
          // Ignore storage failures; the toast below still reports the problem.
        }
        toast.warning(
          `Draft saved, but the PDF upload failed: ${uploadMessage}. Attach it from the order screen.`,
        );
      }

      toast.success(
        uploadFailed
          ? "Draft created, but its PDF was not attached. Open the draft to see the reason and attach it."
          : parsed.lines.length
            ? `Draft created with ${parsed.lines.length} extracted line(s). Review before confirming.`
            : "Draft created. Add the product lines manually.",
      );
      setUploadOpen(false);
      resetUpload();
      navigate(`/incoming-production-orders/${orderId}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not create the incoming production order");
    } finally {
      setBusy(false);
      setProgress("");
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
            <PageTitle icon={<FileSearch className="h-7 w-7 text-primary" />}>
              Incoming Production Orders
            </PageTitle>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              Customer Production Order PDFs are reference documents only. Confirming one never
              creates production, QC, sales, invoice, dispatch or stock records.
            </p>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {canEdit && (
              <Button onClick={() => setUploadOpen(true)} disabled={!branchId} className="shrink-0">
                <Plus className="mr-2 h-4 w-4" />
                Upload Production Order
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
                  ? "Available branches: " + branches.map((b) => b.name).join(", ")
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
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Orders</p>
                    <p className="text-2xl font-semibold">{fmtNum(orders.length)}</p>
                  </div>
                </CardContent>
              </Card>
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <CheckCircle2 className="h-5 w-5 text-success" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      Confirmed
                    </p>
                    <p className="text-2xl font-semibold">{fmtNum(stats.confirmed)}</p>
                  </div>
                </CardContent>
              </Card>
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <FileText className="h-5 w-5 text-warning" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      Awaiting review
                    </p>
                    <p className="text-2xl font-semibold">{fmtNum(stats.drafts)}</p>
                  </div>
                </CardContent>
              </Card>
              <Card className="glass">
                <CardContent className="flex items-center gap-3 p-4">
                  <XCircle className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      Total ordered qty
                    </p>
                    <p className="text-2xl font-semibold">{fmtNum(stats.qty)}</p>
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card className="glass">
              <CardHeader className="flex flex-col gap-3 space-y-0 md:flex-row md:items-center md:justify-between">
                <CardTitle className="text-base">
                  {isAccounts ? "Confirmed documents" : "All incoming documents"}
                </CardTitle>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search customer or PO number"
                      className="w-full pl-8 sm:w-64"
                    />
                  </div>
                  {!isAccounts && (
                    <Select value={statusFilter} onValueChange={setStatusFilter}>
                      <SelectTrigger className="w-full sm:w-40">
                        <Filter className="mr-1 h-3.5 w-3.5" />
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        <SelectItem value="draft">Draft</SelectItem>
                        <SelectItem value="confirmed">Confirmed</SelectItem>
                        <SelectItem value="rejected">Rejected</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  <Button
                    variant="outline"
                    onClick={async () => {
                      if (!branchId) {
                        toast.error("No active branch selected. Choose one on the Main Dashboard.");
                        return;
                      }
                      const result = await refetch();
                      if (result.error) {
                        toast.error(
                          `Could not refresh: ${(result.error as Error).message ?? "unknown error"}`,
                        );
                      } else {
                        toast.success("Orders refreshed");
                      }
                    }}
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
                      {isAccounts
                        ? "Confirmed Production Orders for your branch will appear here."
                        : "Upload a customer Production Order PDF to start a review."}
                    </p>
                    {canEdit && orders.length === 0 && (
                      <Button className="mt-4" onClick={() => setUploadOpen(true)}>
                        <Upload className="mr-2 h-4 w-4" />
                        Upload Production Order
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Customer</TableHead>
                          <TableHead>PO number</TableHead>
                          <TableHead>PO date</TableHead>
                          <TableHead>Uploaded</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filtered.map((order) => {
                          return (
                            <TableRow
                              key={order.id}
                              className="cursor-pointer"
                              onClick={() =>
                                navigate(`/incoming-production-orders/${order.id}/pdf`)
                              }
                            >
                              <TableCell>
                                <div className="font-medium">
                                  {formatCustomerName(order, customers)}
                                </div>
                                {order.revision_of && (
                                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                                    Revision {order.revision_no}
                                  </span>
                                )}
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {order.po_number || "—"}
                              </TableCell>
                              <TableCell>{dateOnly(order.po_date)}</TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {dateOnly(order.uploaded_at ?? order.created_at)}
                              </TableCell>
                              <TableCell className="text-right">
                                <Button variant="ghost" size="sm" asChild>
                                  <Link
                                    to={`/incoming-production-orders/${order.id}/pdf`}
                                    onClick={(event) => {
                                      // Do not let the row-level navigation fire a second time.
                                      event.stopPropagation();
                                    }}
                                  >
                                    Open
                                    <ArrowRight className="ml-1 h-3.5 w-3.5" />
                                  </Link>
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>

      <Dialog
        open={uploadOpen}
        onOpenChange={(open) => {
          if (!busy) {
            setUploadOpen(open);
            if (!open) resetUpload();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Upload Production Order PDF</DialogTitle>
            <DialogDescription>
              The original PDF is preserved. Text-based PDFs are read automatically; scanned PDFs
              are kept and can be entered manually. Nothing is confirmed until a Manager or User
              reviews it.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="rounded-xl border border-dashed border-border/70 p-5">
              <Label htmlFor="incoming-po-file">Customer PDF (PDF only, max 25 MB)</Label>
              <Input
                id="incoming-po-file"
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                className="mt-2"
                disabled={busy}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              {file && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {file.name} · {(file.size / 1024).toFixed(1)} KB
                </p>
              )}
            </div>
            <div className="rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
              Automatic extraction is advisory. You will review and correct every field. If no text
              is found (scanned PDF), the draft opens with manual entry and the PDF attached.
            </div>
            {busy && (
              <div className="flex items-center gap-2 text-sm text-primary">
                <Loader2 className="h-4 w-4 animate-spin" />
                {progress || "Working…"}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={handleUpload} disabled={busy || !file}>
              {busy ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Upload className="mr-2 h-4 w-4" />
              )}
              Upload & review
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
