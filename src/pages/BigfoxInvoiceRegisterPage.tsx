import { useMemo, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import {
  ArrowRight,
  FileText,
  Info,
  Loader2,
  Plus,
  Receipt,
  ShieldAlert,
  Upload,
} from "lucide-react";

import { BigfoxOrderSubPage } from "@/components/BigfoxOrderSubPage";
import { Badge } from "@/components/ui/badge";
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

import { useRole } from "@/hooks/useRole";
import {
  useBigfoxSalesOrder,
  useBigfoxSalesOrderInvoiceLinks,
  useBigfoxSalesOrderLines,
} from "@/hooks/useBigfoxSalesOrders";
import {
  useBigfoxEwayThreshold,
  useBigfoxOrderInvoices,
  useBigfoxOrderReceipts,
  useCreateBigfoxInvoice,
  useRegisterBigfoxInvoiceDocument,
  uploadBigfoxInvoicePdf,
} from "@/hooks/useBigfoxInvoices";
import type { BigfoxSalesOrderLine } from "@/lib/bigfox-sales-order";
import {
  invoiceStatusClass,
  invoiceStatusLabel,
  triplicateClass,
  triplicateLabel,
} from "@/lib/bigfox-invoice";
import {
  errorText,
  formatDate,
  formatInr,
  formatQty,
  newIdempotencyKey,
  todayIso,
} from "@/lib/bigfox-format";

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

const lineLabel = (line: BigfoxSalesOrderLine) =>
  line.unmatched_name ||
  line.unmatched_code ||
  (line.product_id ? `Product ${line.product_id.slice(0, 8)}` : null) ||
  `Line ${line.line_no}`;

export default function BigfoxInvoiceRegisterPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();
  const { role } = useRole();
  // Managers have view-only access to Sales Orders.
  const canManage = role?.role === "accounts";

  const orderQuery = useBigfoxSalesOrder(orderId);
  const linesQuery = useBigfoxSalesOrderLines(orderId);
  const linksQuery = useBigfoxSalesOrderInvoiceLinks(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);
  const thresholdQuery = useBigfoxEwayThreshold();
  const createInvoice = useCreateBigfoxInvoice();
  const registerInvoiceDocument = useRegisterBigfoxInvoiceDocument();

  const lines = useMemo(() => linesQuery.data ?? [], [linesQuery.data]);
  const links = useMemo(() => linksQuery.data ?? [], [linksQuery.data]);
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);
  const threshold = Number(thresholdQuery.data ?? 50000);

  const activeLinks = useMemo(() => links.filter((link) => link.status === "active"), [links]);

  const invoicedByLine = useMemo(() => {
    const map = new Map<string, number>();
    for (const link of activeLinks) {
      map.set(
        link.sales_order_line_id,
        (map.get(link.sales_order_line_id) ?? 0) + Number(link.invoiced_qty || 0),
      );
    }
    return map;
  }, [activeLinks]);

  const remainingFor = (line: BigfoxSalesOrderLine) =>
    Math.max(Number(line.ordered_qty || 0) - (invoicedByLine.get(line.id) ?? 0), 0);

  const eligibleLines = useMemo(
    () => lines.filter((line) => Boolean(line.product_id) && remainingFor(line) > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, invoicedByLine],
  );

  const totalInvoicedQty = useMemo(
    () => activeLinks.reduce((sum, link) => sum + Number(link.invoiced_qty || 0), 0),
    [activeLinks],
  );
  const activeInvoices = useMemo(
    () => invoices.filter((invoice) => invoice.status === "active"),
    [invoices],
  );
  const activeInvoiceValue = useMemo(
    () => activeInvoices.reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0),
    [activeInvoices],
  );
  const awaitingTriplicate = activeInvoices.filter(
    (invoice) =>
      !receipts.some(
        (receipt) =>
          receipt.invoice_id === invoice.id && receipt.confirmed_qty >= invoice.invoiced_qty,
      ),
  ).length;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [lineId, setLineId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(todayIso());
  const [invoiceQty, setInvoiceQty] = useState("");
  const [unitPrice, setUnitPrice] = useState("");
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const invoiceFileRef = useRef<HTMLInputElement>(null);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const selectedLine = lines.find((line) => line.id === lineId) ?? null;
  const selectedRemaining = selectedLine ? remainingFor(selectedLine) : 0;

  const prefillFor = (line: BigfoxSalesOrderLine) => {
    setLineId(line.id);
    setInvoiceQty(String(remainingFor(line)));
    setUnitPrice(String(Number(line.unit_price || 0)));
  };

  const openDialog = () => {
    if (!canManage) return;
    const first = eligibleLines[0];
    setInvoiceNumber("");
    setInvoiceDate(todayIso());
    setInvoiceFile(null);
    if (invoiceFileRef.current) invoiceFileRef.current.value = "";
    setIdempotencyKey(newIdempotencyKey());
    if (first) {
      prefillFor(first);
    } else {
      setLineId("");
      setInvoiceQty("");
      setUnitPrice("");
    }
    setDialogOpen(true);
  };

  const handleLineChange = (nextId: string) => {
    const line = lines.find((item) => item.id === nextId);
    if (line) prefillFor(line);
  };

  const handleCreate = async () => {
    if (!orderQuery.data || !canManage) return;
    if (!selectedLine) {
      toast.error("Select the order line you are invoicing.");
      return;
    }
    if (!invoiceNumber.trim()) {
      toast.error("Enter the invoice number.");
      return;
    }
    const qty = Math.round(Number(invoiceQty));
    if (!Number.isFinite(qty) || qty <= 0) {
      toast.error("Quantity must be a whole number of at least 1.");
      return;
    }
    if (qty > selectedRemaining) {
      toast.error(`Quantity cannot exceed the remaining ${selectedRemaining} on this line.`);
      return;
    }
    const price = Number(unitPrice);
    if (!Number.isFinite(price) || price < 0) {
      toast.error("Unit price must be zero or more.");
      return;
    }

    setSubmitting(true);
    try {
      const order = orderQuery.data;
      const invoiceNumberValue = invoiceNumber.trim();
      const result = await createInvoice.mutateAsync({
        orderId: order.id,
        lineId: selectedLine.id,
        invoiceNumber: invoiceNumberValue,
        invoiceDate,
        qty,
        unitPrice: price,
        taxRate: 0,
        notes: null,
        idempotencyKey: idempotencyKey || newIdempotencyKey(),
      });
      let uploadError: string | null = null;
      if (invoiceFile && result?.invoice_id) {
        try {
          const uploaded = await uploadBigfoxInvoicePdf(
            order.branch_id,
            order.id,
            "original",
            invoiceFile,
          );
          await registerInvoiceDocument.mutateAsync({
            invoiceId: result.invoice_id,
            orderId: order.id,
            documentType: "original",
            path: uploaded.path,
            fileName: uploaded.fileName,
            sha256: uploaded.sha256,
            size: uploaded.size,
          });
        } catch (error) {
          uploadError = errorText(error);
        }
      }
      if (uploadError) {
        toast.warning(
          `Invoice ${invoiceNumberValue} created and stock deducted. PDF upload failed. ${uploadError}`,
        );
      } else {
        toast.success(
          `Invoice ${invoiceNumberValue} created${invoiceFile ? " with PDF" : ""} · Stock deducted`,
        );
      }
      setDialogOpen(false);
      if (result?.invoice_id) {
        navigate(`/bigfox-sales-orders/${order.id}/invoices/${result.invoice_id}`);
      }
    } catch (error) {
      toast.error(`Could not create the invoice: ${errorText(error)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const canCreate =
    canManage && orderQuery.data?.status !== "cancelled" && eligibleLines.length > 0;

  return (
    <BigfoxOrderSubPage
      orderId={orderId}
      query={orderQuery}
      icon={<Receipt className="h-7 w-7 text-primary" />}
      title="Invoice Register"
      description="Every invoice raised against this sales order, with the quantity still left to invoice on each line."
      actions={
        canManage ? (
          <Button size="sm" onClick={openDialog} disabled={!canCreate}>
            <Plus className="mr-1.5 h-4 w-4" />
            New invoice
          </Button>
        ) : undefined
      }
    >
      {(order) => (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Active Invoices" value={formatQty(activeInvoices.length)} />
            <Stat label="Invoiced Qty" value={formatQty(totalInvoicedQty)} />
            <Stat label="Invoiced Value" value={formatInr(activeInvoiceValue)} />
            <Stat label="Awaiting Triplicate" value={formatQty(awaitingTriplicate)} />
          </div>

          {null}

          {lines.length > 0 && eligibleLines.length === 0 ? (
            <Card className="glass border-warning/40">
              <CardContent className="flex items-start gap-3 p-4 text-sm text-muted-foreground">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div className="space-y-2">
                  <p className="font-medium text-foreground">No invoiceable lines</p>
                  <p>
                    The invoice workflow requires each line to be linked to a branch product before
                    it can be invoiced and deducted from stock. This order's lines are still
                    unmatched (imported from the customer PDF). Link them from the order page while
                    the order is still a draft.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate(`/bigfox-sales-orders/${order.id}`)}
                  >
                    Go to order lines
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}

          <Card className="glass overflow-hidden">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <FileText className="h-4 w-4 text-primary" />
                Invoices
              </CardTitle>
              <Badge variant="outline" className="text-[10px]">
                {invoices.length} invoice{invoices.length === 1 ? "" : "s"}
              </Badge>
            </CardHeader>
            <CardContent className="p-0">
              {invoicesQuery.isLoading ? (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : invoices.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                  <p className="text-sm text-muted-foreground">
                    No invoices have been raised against this order yet.
                  </p>
                  {canCreate ? (
                    <Button size="sm" variant="outline" onClick={openDialog}>
                      <Plus className="mr-1.5 h-4 w-4" />
                      Create the first invoice
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 text-left font-medium">Invoice</th>
                        <th className="px-4 py-2 text-left font-medium">Date</th>
                        <th className="px-4 py-2 text-right font-medium">Qty</th>
                        <th className="px-4 py-2 text-right font-medium">Total</th>
                        <th className="px-4 py-2 text-left font-medium">Triplicate</th>
                        <th className="px-4 py-2 text-left font-medium">E-Way Bill</th>
                        <th className="px-4 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.map((invoice) => {
                        const receipt =
                          receipts.find((item) => item.invoice_id === invoice.id) ?? null;
                        const ewayRequired =
                          invoice.status === "active" && Number(invoice.total_amount) >= threshold;
                        return (
                          <tr key={invoice.id} className="border-t border-border/50">
                            <td className="px-4 py-2">
                              <div className="flex flex-col gap-1">
                                <span className="font-medium text-foreground">
                                  {invoice.invoice_number}
                                </span>
                                <Badge
                                  variant="outline"
                                  className={`w-fit text-[10px] ${invoiceStatusClass(invoice)}`}
                                >
                                  {invoiceStatusLabel(invoice)}
                                </Badge>
                              </div>
                            </td>
                            <td className="px-4 py-2 text-muted-foreground">
                              {formatDate(invoice.invoice_date)}
                            </td>
                            <td className="px-4 py-2 text-right">
                              {formatQty(invoice.invoiced_qty)}
                            </td>
                            <td className="px-4 py-2 text-right font-medium">
                              {formatInr(invoice.total_amount)}
                            </td>
                            <td className="px-4 py-2">
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${triplicateClass(invoice, receipt)}`}
                              >
                                {triplicateLabel(invoice, receipt)}
                              </Badge>
                            </td>
                            <td className="px-4 py-2">
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${
                                  ewayRequired
                                    ? "bg-warning/10 text-warning border-warning/30"
                                    : "bg-muted/40 text-muted-foreground border-border"
                                }`}
                              >
                                {invoice.status === "cancelled"
                                  ? "—"
                                  : ewayRequired
                                    ? "Required"
                                    : "Not required"}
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
                                Open
                                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader>
              <CardTitle className="text-base">Line balances</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {lines.length === 0 ? (
                <p className="px-4 pb-4 text-sm text-muted-foreground">
                  This order has no line items to invoice.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 text-left font-medium">#</th>
                        <th className="px-4 py-2 text-left font-medium">Item</th>
                        <th className="px-4 py-2 text-right font-medium">Ordered</th>
                        <th className="px-4 py-2 text-right font-medium">Invoiced</th>
                        <th className="px-4 py-2 text-right font-medium">Remaining</th>
                        <th className="px-4 py-2 text-left font-medium">Product</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((line) => (
                        <tr key={line.id} className="border-t border-border/50">
                          <td className="px-4 py-2 text-muted-foreground">{line.line_no}</td>
                          <td className="px-4 py-2 font-medium text-foreground">
                            {lineLabel(line)}
                          </td>
                          <td className="px-4 py-2 text-right">{formatQty(line.ordered_qty)}</td>
                          <td className="px-4 py-2 text-right">
                            {formatQty(invoicedByLine.get(line.id) ?? 0)}
                          </td>
                          <td className="px-4 py-2 text-right font-medium">
                            {formatQty(remainingFor(line))}
                          </td>
                          <td className="px-4 py-2 text-muted-foreground">
                            {line.product_id ? (
                              <Badge
                                variant="outline"
                                className="bg-success/10 text-success border-success/30 text-[10px]"
                              >
                                Mapped
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="bg-warning/10 text-warning border-warning/30 text-[10px]"
                              >
                                Unmatched
                              </Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Dialog
            open={dialogOpen}
            onOpenChange={(next) => {
              if (!submitting) setDialogOpen(next);
            }}
          >
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>New invoice</DialogTitle>
                <DialogDescription>
                  Raise a partial or full invoice against one line of {order.so_number}. Saving
                  immediately deducts the invoiced quantity from branch stock. You can attach the
                  PDF later.
                </DialogDescription>
              </DialogHeader>

              {eligibleLines.length === 0 ? (
                <p className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm text-muted-foreground">
                  There are no invoiceable lines. A line must be linked to a product and still have
                  a quantity left to invoice.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <Label className="text-[11px]">Order line</Label>
                    <Select value={lineId || undefined} onValueChange={handleLineChange}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select a line" />
                      </SelectTrigger>
                      <SelectContent>
                        {eligibleLines.map((line) => (
                          <SelectItem key={line.id} value={line.id}>
                            {line.line_no}. {lineLabel(line)} · {remainingFor(line)} remaining
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-[11px]">Invoice number</Label>
                      <Input
                        value={invoiceNumber}
                        onChange={(event) => setInvoiceNumber(event.target.value)}
                        placeholder="e.g. INV-1042"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Invoice date</Label>
                      <Input
                        type="date"
                        value={invoiceDate}
                        onChange={(event) => setInvoiceDate(event.target.value)}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-[11px]">
                        Quantity{selectedLine ? ` (max ${selectedRemaining})` : ""}
                      </Label>
                      <Input
                        type="number"
                        min={1}
                        max={selectedRemaining || undefined}
                        value={invoiceQty}
                        onChange={(event) => setInvoiceQty(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Unit price</Label>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        value={unitPrice}
                        onChange={(event) => setUnitPrice(event.target.value)}
                      />
                    </div>
                  </div>

                  <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
                    Subtotal{" "}
                    <span className="font-medium text-foreground">
                      {formatInr(Number(invoiceQty || 0) * Number(unitPrice || 0))}
                    </span>
                    {" · "}Total{" "}
                    <span className="font-medium text-foreground">
                      {formatInr(Number(invoiceQty || 0) * Number(unitPrice || 0))}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-[11px]">Invoice PDF</Label>
                    <input
                      ref={invoiceFileRef}
                      type="file"
                      accept="application/pdf,.pdf"
                      className="hidden"
                      disabled={submitting}
                      onChange={(event) => setInvoiceFile(event.target.files?.[0] ?? null)}
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => invoiceFileRef.current?.click()}
                        disabled={submitting}
                      >
                        <Upload className="mr-1.5 h-3.5 w-3.5" />
                        Choose PDF
                      </Button>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                        {invoiceFile ? invoiceFile.name : "No file selected"}
                      </span>
                      {invoiceFile && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={submitting}
                          onClick={() => {
                            setInvoiceFile(null);
                            if (invoiceFileRef.current) invoiceFileRef.current.value = "";
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <DialogFooter>
                <Button variant="ghost" onClick={() => setDialogOpen(false)} disabled={submitting}>
                  Cancel
                </Button>
                <Button onClick={handleCreate} disabled={submitting || eligibleLines.length === 0}>
                  {submitting ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="mr-1.5 h-4 w-4" />
                  )}
                  Create invoice
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}
    </BigfoxOrderSubPage>
  );
}
