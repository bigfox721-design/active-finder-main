import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { todayISO } from "@/lib/format";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProducts } from "@/hooks/useProduction";
import { useAccessories } from "@/hooks/useInventory";
import {
  useSales,
  useRecordSaleApproved,
  useConfirmInvoice,
  useCancelInvoice,
  useBillingQueue,
  useBillingBlocked,
} from "@/hooks/useSales";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useZohoPushInvoice, useZohoRetrySync } from "@/hooks/useZoho";
import { supabase } from "@/integrations/supabase/client";
import { PageTitle } from "@/components/PageTitle";
import {
  ShoppingCart,
  Loader2,
  CheckCircle2,
  XCircle,
  FileText,
  ShieldCheck,
  RefreshCw,
  CloudUpload,
  CloudOff,
  Package,
  AlertTriangle,
  Search,
  BadgeIndianRupee,
  Hash,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";

type SubProductRow = {
  id: string;
  product_id: string;
  name: string;
  code: string | null;
};

export default function SalesPage() {
  const { branchId, branches } = useBranch();
  const { data: products = [] } = useProducts();
  const { data: accessories = [] } = useAccessories();
  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as SubProductRow[];
    },
  });

  const [filterCategory, setFilterCategory] = useState<"products" | "accessories">("products");
  const [filterDate, setFilterDate] = useState("");
  const [filterProductId, setFilterProductId] = useState("");
  const [filterSubProductId, setFilterSubProductId] = useState("");
  const [filterAccessoryId, setFilterAccessoryId] = useState("");
  const [filterStatus, setFilterStatus] = useState<string>("all");

  const filterTargetId = useMemo(() => {
    if (filterCategory === "products") return filterSubProductId || filterProductId;
    return filterAccessoryId;
  }, [filterCategory, filterProductId, filterSubProductId, filterAccessoryId]);

  const filteredSubs = useMemo(
    () => (filterProductId ? subProducts.filter((s) => s.product_id === filterProductId) : []),
    [filterProductId, subProducts],
  );

  const { data: sales = [] } = useSales({
    date: filterDate || undefined,
    productId: filterTargetId || undefined,
    limit: 200,
  });

  const filteredSales = useMemo(() => {
    if (filterStatus === "all") return sales;
    return sales.filter((s) => (s.status ?? "confirmed") === filterStatus);
  }, [sales, filterStatus]);

  const createDraft = useRecordSaleApproved();
  const confirmInvoice = useConfirmInvoice();
  const cancelInvoice = useCancelInvoice();
  const zohoPush = useZohoPushInvoice();
  const zohoRetry = useZohoRetrySync();
  const { role } = useRole();

  const [category, setCategory] = useState<"products" | "accessories">("products");
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [unitPrice, setUnitPrice] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);

  const branchName = branches.find((b) => b.id === branchId)?.name ?? "Current Branch";
  const isAccounts = role?.role === "accounts";
  const isManager = role?.role === "manager";
  const canRecordSale = isAccounts;

  // Billing queue — billable finished goods
  const { data: billingQueue = [], isLoading: queueLoading } = useBillingQueue();

  // Billing blocked — non-billable finished goods
  const { data: billingBlocked = [], isLoading: blockedLoading } = useBillingBlocked();

  // Approved stock per product (for accessories)
  const { data: allApprovedStock = [] } = useQuery({
    queryKey: ["approved_stock_all", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("approved_stock")
        .select("product_id, quantity, products!inner(name)")
        .eq("branch_id", branchId);
      const rows = (data ?? []) as {
        product_id: string;
        quantity: number;
        products: { name: string };
      }[];
      const grouped = new Map<string, { name: string; qty: number }>();
      for (const r of rows) {
        const existing = grouped.get(r.product_id);
        if (existing) existing.qty += r.quantity;
        else grouped.set(r.product_id, { name: r.products.name, qty: r.quantity });
      }
      return Array.from(grouped.entries()).map(([product_id, v]) => ({
        product_id,
        name: v.name,
        approved_qty: v.qty,
      }));
    },
  });

  // Selected batch details
  const selectedBatch = useMemo(
    () => billingQueue.find((b) => b.finished_goods_id === selectedBatchId),
    [billingQueue, selectedBatchId],
  );

  // Calculate totals
  const calcSubtotal = useMemo(() => {
    const qty = Number(quantity) || 0;
    const price = Number(unitPrice) || 0;
    return qty * price;
  }, [quantity, unitPrice]);

  const calcTax = useMemo(() => {
    return (calcSubtotal * (Number(taxRate) || 0)) / 100;
  }, [calcSubtotal, taxRate]);

  const calcTotal = useMemo(() => calcSubtotal + calcTax, [calcSubtotal, calcTax]);

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (category === "accessories") {
      return toast.error("Accessories billing not yet supported — use products billing queue.");
    }
    if (!selectedBatchId) return toast.error("Select a batch from the billing queue");
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) return toast.error("Enter a valid quantity");

    if (selectedBatch && qty > selectedBatch.available_qty) {
      return toast.error(
        `Insufficient approved stock: ${selectedBatch.available_qty} available, need ${qty}.`,
      );
    }

    try {
      const result = await createDraft.mutateAsync({
        product_id: selectedBatch!.product_id,
        quantity: qty,
        finished_goods_id: selectedBatchId,
        unit_price: Number(unitPrice) || 0,
        tax_rate: Number(taxRate) || 0,
        customer_name: customerName || undefined,
        reference_no: referenceNo || undefined,
      });
      toast.success("Draft invoice created — confirm to deduct approved stock");
      setSelectedBatchId("");
      setQuantity("");
      setUnitPrice("");
      setTaxRate("");
      setCustomerName("");
      setReferenceNo("");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to create draft invoice");
    }
  };

  const handleConfirm = async (saleId: string) => {
    try {
      await (confirmInvoice as any).mutateAsync({ sale_id: saleId });
      const sale = (sales ?? []).find((s: any) => s.id === saleId);
      if (sale?.workflow_type === "delivery_based") {
        toast.success(
          "Invoice confirmed — approved stock allocated (physical deduction deferred to verified delivery)",
        );
      } else {
        toast.success("Invoice confirmed — approved stock deducted");
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to confirm invoice");
    }
  };

  const handleCancel = async (saleId: string) => {
    try {
      await (cancelInvoice as any).mutateAsync({
        sale_id: saleId,
        cancel_reason: cancelReason || undefined,
      });
      toast.success("Invoice cancelled");
      setCancelTarget(null);
      setCancelReason("");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to cancel invoice");
    }
  };

  const handleZohoPush = async (sale: any) => {
    try {
      const result = await zohoPush.mutateAsync({
        sale_id: sale.id,
        product_name: sale.products?.name ?? "Product",
        quantity: sale.quantity,
        sale_date: sale.sale_date,
        reference_no: sale.reference_no,
        branch_id: sale.branch_id,
        branch_name: branchName,
        sku: sale.products?.sku,
        zoho_item_id: sale.products?.zoho_item_id,
      });
      if (result.success) {
        toast.success(
          `Synced to Zoho Books — Invoice #${result.zoho_invoice_number ?? result.zoho_invoice_id}`,
        );
      } else {
        toast.error(result.error ?? "Failed to sync to Zoho");
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to push to Zoho");
    }
  };

  const handleZohoRetry = async (saleId: string) => {
    try {
      const result = await (zohoRetry as any).mutateAsync({ sale_id: saleId });
      if (result.success) {
        toast.success(
          `Retry succeeded — Invoice #${result.zoho_invoice_number ?? result.zoho_invoice_id}`,
        );
      } else {
        toast.error(result.error ?? "Retry failed");
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Retry failed");
    }
  };

  const handleFilterCategoryChange = (value: "products" | "accessories") => {
    setFilterCategory(value);
    setFilterProductId("");
    setFilterSubProductId("");
    setFilterAccessoryId("");
  };

  const statusBadge = (status: string | null) => {
    const s = status ?? "confirmed";
    if (s === "draft")
      return (
        <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 font-medium">
          Draft
        </span>
      );
    if (s === "cancelled")
      return (
        <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 font-medium">
          Cancelled
        </span>
      );
    return (
      <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/10 text-green-600 font-medium">
        Confirmed
      </span>
    );
  };

  const draftCount = sales.filter((s) => (s.status ?? "confirmed") === "draft").length;
  const totalBillable = billingQueue.reduce((sum, b) => sum + b.available_qty, 0);

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <ShoppingCart className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            Sales <span className="text-gradient">Record</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">
            {canRecordSale ? `Create invoices for ${branchName}` : `Sales status for ${branchName}`}
          </p>
        </div>
      </div>

      {/* KPI Summary Bar */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
        <Card className="p-3 border-green-500/20">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-green-600" />
            <span className="text-xs text-muted-foreground">Ready for Billing</span>
          </div>
          <p className="text-xl font-bold text-green-700 tabular-nums mt-1">{totalBillable}</p>
        </Card>
        <Card className="p-3 border-amber-500/20">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-amber-600" />
            <span className="text-xs text-muted-foreground">Draft Invoices</span>
          </div>
          <p className="text-xl font-bold text-amber-600 tabular-nums mt-1">{draftCount}</p>
        </Card>
        <Card className="p-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-600" />
            <span className="text-xs text-muted-foreground">Confirmed</span>
          </div>
          <p className="text-xl font-bold tabular-nums mt-1">
            {sales.filter((s) => s.status === "confirmed").length}
          </p>
        </Card>
        <Card className="p-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-red-500" />
            <span className="text-xs text-muted-foreground">Cancelled</span>
          </div>
          <p className="text-xl font-bold tabular-nums mt-1">
            {sales.filter((s) => s.status === "cancelled").length}
          </p>
        </Card>
      </div>

      {/* Billing Queue — Billable Finished Goods */}
      {billingQueue.length > 0 && (
        <Card className="p-5 mb-6 border-green-500/20">
          <div className="flex items-center gap-2 mb-3">
            <Package className="h-5 w-5 text-green-600" />
            <h2 className="text-base font-semibold text-green-700">
              Billing Queue — Available Approved Stock
            </h2>
            <Badge variant="outline" className="bg-green-500/10 text-green-600 border-green-200">
              {billingQueue.length} batch{billingQueue.length !== 1 ? "es" : ""}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            Select a batch below to create an invoice. Only QA-approved, billable finished goods
            appear here.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left py-2 px-3">Product</th>
                  <th className="text-left py-2 px-3">Batch</th>
                  <th className="text-right py-2 px-3">Produced</th>
                  <th className="text-right py-2 px-3">Approved</th>
                  <th className="text-right py-2 px-3">Billed</th>
                  <th className="text-right py-2 px-3 font-semibold">Available</th>
                  <th className="text-left py-2 px-3">Production Date</th>
                  {canRecordSale && <th className="text-right py-2 px-3">Action</th>}
                </tr>
              </thead>
              <tbody>
                {billingQueue.map((item) => (
                  <tr
                    key={item.finished_goods_id}
                    className={`border-b last:border-0 hover:bg-green-500/5 ${
                      selectedBatchId === item.finished_goods_id ? "bg-green-500/10" : ""
                    }`}
                  >
                    <td className="py-2.5 px-3">
                      <span className="font-medium">{item.product_name}</span>
                      {item.product_code && (
                        <span className="ml-1 text-xs text-muted-foreground">
                          ({item.product_code})
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="text-xs font-mono bg-secondary px-1.5 py-0.5 rounded">
                        {item.batch_number ?? "—"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-xs">
                      {item.produced_qty}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-xs text-green-600">
                      {item.approved_qty}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-xs text-amber-600">
                      {item.billed_qty}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-green-700">
                      {item.available_qty}
                    </td>
                    <td className="py-2.5 px-3 text-xs text-muted-foreground">
                      {new Date(item.produced_at).toLocaleDateString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                      })}
                    </td>
                    {canRecordSale && (
                      <td className="py-2.5 px-3 text-right">
                        <Button
                          size="sm"
                          variant={
                            selectedBatchId === item.finished_goods_id ? "default" : "outline"
                          }
                          className="h-7 text-xs gap-1"
                          onClick={() => {
                            setSelectedBatchId(
                              selectedBatchId === item.finished_goods_id
                                ? ""
                                : item.finished_goods_id,
                            );
                            setQuantity("");
                          }}
                        >
                          {selectedBatchId === item.finished_goods_id ? "Selected" : "Select"}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Billing Blocked — Non-Billable Finished Goods */}
      {billingBlocked.length > 0 && (
        <Card className="p-5 mb-6 border-red-500/20">
          <div className="flex items-center gap-2 mb-3">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            <h2 className="text-base font-semibold text-red-600">Billing Blocked</h2>
            <Badge variant="outline" className="bg-red-500/10 text-red-600 border-red-200">
              {billingBlocked.length} item{billingBlocked.length !== 1 ? "s" : ""}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            These finished goods cannot be invoiced. Resolve the issue to make them billable.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left py-2 px-3">Product</th>
                  <th className="text-left py-2 px-3">Batch</th>
                  <th className="text-right py-2 px-3">Quantity</th>
                  <th className="text-center py-2 px-3">QA Status</th>
                  <th className="text-left py-2 px-3">Block Reason</th>
                </tr>
              </thead>
              <tbody>
                {billingBlocked.map((item) => (
                  <tr
                    key={item.finished_goods_id}
                    className="border-b last:border-0 hover:bg-red-500/5"
                  >
                    <td className="py-2.5 px-3 font-medium">{item.product_name}</td>
                    <td className="py-2.5 px-3">
                      <span className="text-xs font-mono bg-secondary px-1.5 py-0.5 rounded">
                        {item.batch_number ?? "—"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{item.quantity}</td>
                    <td className="py-2.5 px-3 text-center">
                      <Badge
                        variant="outline"
                        className={`text-xs ${
                          item.qa_status === "pending"
                            ? "bg-amber-500/10 text-amber-600 border-amber-200"
                            : item.qa_status === "rejected"
                              ? "bg-red-500/10 text-red-600 border-red-200"
                              : "bg-blue-500/10 text-blue-600 border-blue-200"
                        }`}
                      >
                        {item.qa_status}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 text-xs text-red-600">{item.block_reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Create Invoice Form */}
      {canRecordSale && (
        <Card className="p-5 mb-6">
          <div className="flex items-center gap-2 mb-4">
            <FileText className="h-4 w-4 text-primary" />
            <h2 className="text-base font-semibold">Create Invoice</h2>
            {draftCount > 0 && (
              <span className="text-xs bg-amber-500/10 text-amber-600 px-2 py-0.5 rounded-full font-medium">
                {draftCount} draft{draftCount !== 1 ? "s" : ""} pending confirmation
              </span>
            )}
          </div>

          {!selectedBatchId && billingQueue.length > 0 && (
            <p className="text-xs text-muted-foreground bg-secondary/50 rounded-lg px-4 py-3 text-center">
              Select a batch from the Billing Queue above to create an invoice.
            </p>
          )}

          {selectedBatch && (
            <form onSubmit={handleCreateDraft} className="space-y-4">
              {/* Selected batch info */}
              <div className="bg-green-500/5 border border-green-500/20 rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1">
                  <Package className="h-4 w-4 text-green-600" />
                  <span className="text-sm font-semibold text-green-700">
                    {selectedBatch.product_name}
                  </span>
                  <span className="text-xs font-mono bg-green-500/10 px-1.5 py-0.5 rounded text-green-700">
                    {selectedBatch.batch_number}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Available:{" "}
                  <span className="font-semibold text-green-700">
                    {selectedBatch.available_qty}
                  </span>{" "}
                  units
                  {" · "}Produced: {selectedBatch.produced_qty} · Billed: {selectedBatch.billed_qty}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <Label>Quantity *</Label>
                  <Input
                    type="number"
                    min={1}
                    max={selectedBatch.available_qty}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    placeholder={`Max: ${selectedBatch.available_qty}`}
                  />
                  {Number(quantity) > selectedBatch.available_qty && (
                    <p className="text-xs text-destructive mt-1">
                      Exceeds available stock ({selectedBatch.available_qty})
                    </p>
                  )}
                </div>
                <div>
                  <Label>Unit Price (₹)</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={unitPrice}
                    onChange={(e) => setUnitPrice(e.target.value)}
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <Label>Tax Rate (%)</Label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    value={taxRate}
                    onChange={(e) => setTaxRate(e.target.value)}
                    placeholder="0"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label>Customer Name</Label>
                  <Input
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Customer name (optional)"
                  />
                </div>
                <div>
                  <Label>Reference / Invoice Number</Label>
                  <Input
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                    placeholder="Auto-generated if blank"
                  />
                </div>
              </div>

              {/* Amount summary */}
              {(Number(unitPrice) > 0 || Number(taxRate) > 0) && (
                <div className="bg-secondary/50 rounded-lg p-3">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Subtotal</span>
                    <span className="tabular-nums">
                      ₹{calcSubtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                  {Number(taxRate) > 0 && (
                    <div className="flex justify-between text-sm">
                      <span className="text-muted-foreground">Tax ({taxRate}%)</span>
                      <span className="tabular-nums">
                        ₹{calcTax.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm font-semibold border-t mt-1 pt-1">
                    <span>Total</span>
                    <span className="tabular-nums">
                      ₹{calcTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3">
                <Button
                  type="submit"
                  disabled={
                    createDraft.isPending ||
                    !selectedBatchId ||
                    !quantity ||
                    Number(quantity) <= 0 ||
                    Number(quantity) > selectedBatch.available_qty
                  }
                  className="gap-1"
                >
                  {createDraft.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileText className="h-4 w-4" />
                  )}
                  Create Draft Invoice
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSelectedBatchId("");
                    setQuantity("");
                    setUnitPrice("");
                    setTaxRate("");
                    setCustomerName("");
                    setReferenceNo("");
                  }}
                >
                  Clear
                </Button>
              </div>
            </form>
          )}

          {billingQueue.length === 0 && !queueLoading && (
            <p className="text-xs text-amber-600 bg-amber-500/10 rounded-md px-3 py-2 text-center">
              No billable stock available. Complete production and pass QA first.
            </p>
          )}
        </Card>
      )}

      {isManager && !canRecordSale && (
        <Card className="p-5 mb-6 bg-blue-500/5 border-blue-500/20">
          <p className="text-sm text-blue-600">
            Only the Accounts team can create invoices. You can view sales status below.
          </p>
        </Card>
      )}

      {/* Cancel Confirmation Dialog */}
      {cancelTarget && (
        <Card className="p-5 mb-6 border-red-500/30 bg-red-500/5">
          <div className="flex items-center gap-2 mb-3">
            <XCircle className="h-5 w-5 text-red-500" />
            <h3 className="text-sm font-semibold text-red-600">Cancel Invoice</h3>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            If this is a confirmed invoice, the stock will be restored. This action cannot be
            undone.
          </p>
          <div className="flex items-end gap-3">
            <div className="flex-1">
              <Label className="text-xs">Reason (optional)</Label>
              <Input
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Reason for cancellation"
                className="h-9"
              />
            </div>
            <Button
              size="sm"
              variant="destructive"
              disabled={cancelInvoice.isPending}
              onClick={() => handleCancel(cancelTarget)}
            >
              {cancelInvoice.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
              Confirm Cancel
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCancelTarget(null);
                setCancelReason("");
              }}
            >
              Close
            </Button>
          </div>
        </Card>
      )}

      {/* Invoice History */}
      <Card className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold">Invoice History</h2>
        </div>
        <div className="flex gap-3 mb-4 flex-wrap">
          <div>
            <Label className="text-xs">Date</Label>
            <Input
              type="date"
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              className="h-9"
            />
          </div>
          <div>
            <Label className="text-xs">Status</Label>
            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger className="h-9 w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="confirmed">Confirmed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Category</Label>
            <Select value={filterCategory} onValueChange={handleFilterCategoryChange}>
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="products">Products</SelectItem>
                <SelectItem value="accessories">Accessories</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {filterCategory === "products" ? (
            <>
              <div>
                <Label className="text-xs">Product</Label>
                <Select
                  value={filterProductId}
                  onValueChange={(v) => {
                    setFilterProductId(v);
                    setFilterSubProductId("");
                  }}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue placeholder="All products" />
                  </SelectTrigger>
                  <SelectContent>
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {filteredSubs.length > 0 && (
                <div>
                  <Label className="text-xs">Sub Product</Label>
                  <Select value={filterSubProductId} onValueChange={setFilterSubProductId}>
                    <SelectTrigger className="h-9">
                      <SelectValue placeholder="All" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__">All</SelectItem>
                      {filteredSubs.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </>
          ) : (
            <div>
              <Label className="text-xs">Accessory</Label>
              <Select value={filterAccessoryId} onValueChange={setFilterAccessoryId}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="All accessories" />
                </SelectTrigger>
                <SelectContent>
                  {accessories.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <div className="overflow-x-auto">
          {filteredSales.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">No invoices recorded yet</p>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="border-b text-sm font-medium text-muted-foreground">
                  <th className="text-left py-3 px-2">Date</th>
                  <th className="text-left py-3 px-2">Product</th>
                  <th className="text-left py-3 px-2">Batch</th>
                  <th className="text-right py-3 px-2">Qty</th>
                  <th className="text-right py-3 px-2">Unit Price</th>
                  <th className="text-right py-3 px-2">Total</th>
                  <th className="text-left py-3 px-2">Customer</th>
                  <th className="text-left py-3 px-2">Reference</th>
                  <th className="text-center py-3 px-2">Status</th>
                  <th className="text-center py-3 px-2">Zoho</th>
                  {canRecordSale && <th className="text-right py-3 px-2">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {filteredSales.map((s) => {
                  const isDraft = (s.status ?? "confirmed") === "draft";
                  const isCancelled = s.status === "cancelled";
                  const isReversed = !!s.reversed_at;
                  return (
                    <tr
                      key={s.id}
                      className={`border-b last:border-0 ${isCancelled || isReversed ? "opacity-50" : ""}`}
                    >
                      <td className="py-3 px-2 text-sm text-muted-foreground whitespace-nowrap">
                        {new Date(s.sale_date).toLocaleDateString()}
                      </td>
                      <td className="py-3 px-2 font-medium">
                        {s.products?.name ?? "—"}
                        {isReversed && (
                          <span className="ml-2 text-xs text-muted-foreground">(reversed)</span>
                        )}
                      </td>
                      <td className="py-3 px-2">
                        {s.batch_number ? (
                          <span className="text-xs font-mono bg-secondary px-1.5 py-0.5 rounded">
                            {s.batch_number}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-3 px-2 text-right tabular-nums font-semibold text-red-600">
                        -{s.quantity}
                      </td>
                      <td className="py-3 px-2 text-right tabular-nums text-sm">
                        {s.unit_price > 0 ? `₹${s.unit_price.toLocaleString("en-IN")}` : "—"}
                      </td>
                      <td className="py-3 px-2 text-right tabular-nums text-sm font-semibold">
                        {s.total_amount > 0
                          ? `₹${s.total_amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`
                          : "—"}
                      </td>
                      <td className="py-3 px-2 text-sm text-muted-foreground">
                        {s.customer_name ?? "—"}
                      </td>
                      <td className="py-3 px-2 text-sm text-muted-foreground">
                        {s.reference_no ?? "—"}
                      </td>
                      <td className="py-3 px-2 text-center">{statusBadge(s.status)}</td>
                      <td className="py-3 px-2 text-center">
                        {(() => {
                          const syncStatus = s.zoho_sync_status ?? "pending";
                          if (syncStatus === "synced") {
                            return (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/10 text-green-600 font-medium inline-flex items-center gap-1">
                                <CloudUpload className="h-3 w-3" />
                                Synced
                              </span>
                            );
                          }
                          if (syncStatus === "failed") {
                            return (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 font-medium inline-flex items-center gap-1">
                                <CloudOff className="h-3 w-3" />
                                Failed
                              </span>
                            );
                          }
                          return (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">
                              Pending
                            </span>
                          );
                        })()}
                      </td>
                      {canRecordSale && (
                        <td className="py-3 px-2 text-right">
                          {isDraft && (
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                size="sm"
                                className="h-7 text-xs gap-1 bg-green-600 hover:bg-green-700"
                                disabled={confirmInvoice.isPending}
                                onClick={() => handleConfirm(s.id)}
                              >
                                {confirmInvoice.isPending ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3" />
                                )}
                                Confirm
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs gap-1 text-red-600 border-red-200 hover:bg-red-50"
                                disabled={cancelInvoice.isPending}
                                onClick={() => setCancelTarget(s.id)}
                              >
                                <XCircle className="h-3 w-3" />
                                Cancel
                              </Button>
                            </div>
                          )}
                          {isCancelled && (
                            <span className="text-xs text-muted-foreground">
                              {s.cancel_reason ? `Reason: ${s.cancel_reason}` : "—"}
                            </span>
                          )}
                          {!isDraft && !isCancelled && (s as any).zoho_sync_status !== "synced" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs gap-1 text-blue-600 border-blue-200 hover:bg-blue-50"
                              disabled={zohoPush.isPending || zohoRetry.isPending}
                              onClick={() => handleZohoPush(s)}
                            >
                              {zohoPush.isPending || zohoRetry.isPending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <CloudUpload className="h-3 w-3" />
                              )}
                              Push to Zoho
                            </Button>
                          )}
                          {!isDraft && !isCancelled && (s as any).zoho_sync_status === "failed" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs gap-1 text-amber-600 border-amber-200 hover:bg-amber-50 ml-1"
                              disabled={zohoRetry.isPending}
                              onClick={() => handleZohoRetry(s.id)}
                            >
                              {zohoRetry.isPending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3 w-3" />
                              )}
                              Retry
                            </Button>
                          )}
                          {(s as any).zoho_sync_status === "synced" && (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </AppShell>
  );
}
