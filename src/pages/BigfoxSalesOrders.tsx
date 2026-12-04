import { useMemo, useRef, useState } from "react";
import { useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
  useBigfoxSalesOrders,
  useCreateBigfoxSalesOrder,
  uploadBigfoxSoPdf,
  useRegisterBigfoxSoDocument,
} from "@/hooks/useBigfoxSalesOrders";
import { useIncomingCustomers } from "@/hooks/useIncomingProductionOrders";
import { extractAndParseBigfoxSalesOrder } from "@/lib/bigfox-sales-order-pdf";
import { BIGFOX_SO_BUCKET } from "@/lib/bigfox-sales-order";
import { FileText, Loader2, Plus, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";

const dateOnly = (value: string | null | undefined) => {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
};

export default function BigfoxSalesOrdersPage() {
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();
  const branchId = authoritativeBranchId;
  const canManage = role?.role === "accounts" || role?.role === "manager";

  const { data: orders = [], isLoading } = useBigfoxSalesOrders(branchId);
  const { data: customers = [] } = useIncomingCustomers(branchId);
  const createMutation = useCreateBigfoxSalesOrder();
  const registerMutation = useRegisterBigfoxSoDocument();

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerGstin, setCustomerGstin] = useState("");
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [soNumber, setSoNumber] = useState("");
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setCustomerName("");
    setCustomerGstin("");
    setCustomerId(null);
    setSoNumber("");
    setOrderDate(new Date().toISOString().slice(0, 10));
    setNotes("");
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleCreate = async () => {
    if (!branchId) {
      toast.error("No branch selected");
      return;
    }
    if (!soNumber.trim()) {
      toast.error("Sales Order number is required");
      return;
    }
    setBusy(true);
    try {
      let extracted: Record<string, any> | null = null;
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
          // Prefill header fields from extracted data when available (editable).
          if (!customerName && result.parsed.customer_name) setCustomerName(result.parsed.customer_name);
          if (!customerGstin && result.parsed.customer_gstin) setCustomerGstin(result.parsed.customer_gstin);
          if (!soNumber && result.parsed.so_number) setSoNumber(result.parsed.so_number);
          if (result.parsed.order_date) setOrderDate(result.parsed.order_date);
        } catch (e: any) {
          extracted = { extraction_error: e?.message ?? "unknown" };
        }
      }
      const result: any = await createMutation.mutateAsync({
        branchId,
        customerId,
        customerName: customerName.trim() || null,
        customerGstin: customerGstin.trim() || null,
        soNumber: soNumber.trim(),
        orderDate,
        notes: notes.trim() || null,
        extractedPayload: extracted,
        lines: [],
      });
      const orderId = result?.sales_order_id;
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
        } catch (e: any) {
          toast.warning(`Draft saved, but PDF upload failed: ${e?.message ?? "unknown"}`);
        }
      }
      toast.success("Sales Order draft created");
      setOpen(false);
      reset();
      if (orderId) navigate(`/bigfox-sales-orders/${orderId}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not create Sales Order");
    } finally {
      setBusy(false);
    }
  };

  const customerOptions = useMemo(() => {
    const q = customerName.trim().toLowerCase();
    if (!q) return [];
    return customers
      .filter((c: any) => (c.name ?? "").toLowerCase().includes(q) || (c.gst_number ?? "").toLowerCase().includes(q))
      .slice(0, 8);
  }, [customers, customerName]);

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
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>
              BIGFOX Sales Orders
            </PageTitle>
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
              Select a branch on the Main Dashboard to view its BIGFOX Sales Orders.
            </CardContent>
          </Card>
        ) : (
          <Card className="glass">
            <CardHeader>
              <CardTitle className="text-base">Sales Orders</CardTitle>
            </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : orders.filter((o: any) => o.is_current !== false).length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No Sales Orders yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/60">
                      <th className="px-3 py-2 text-left">SO Number</th>
                      <th className="px-3 py-2 text-left">Customer</th>
                      <th className="px-3 py-2 text-left">Date</th>
                      <th className="px-3 py-2 text-left">Status</th>
                      <th className="px-3 py-2 text-right">Total</th>
                      <th className="px-3 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.filter((o: any) => o.is_current !== false).map((o: any) => (
                      <tr key={o.id} className="border-b border-border/40">
                        <td className="px-3 py-2 font-mono text-xs">{o.so_number}</td>
                        <td className="px-3 py-2">{o.customer_name || "—"}</td>
                        <td className="px-3 py-2">{dateOnly(o.order_date)}</td>
                        <td className="px-3 py-2">
                          <Badge variant="outline">{o.status}</Badge>
                        </td>
                        <td className="px-3 py-2 text-right">{Number(o.grand_total ?? 0).toFixed(2)}</td>
                        <td className="px-3 py-2 text-right">
                          <Button variant="ghost" size="sm" onClick={() => navigate(`/bigfox-sales-orders/${o.id}`)}>
                            Open
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
          </Card>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New BIGFOX Sales Order (Draft)</DialogTitle>
            <DialogDescription>
              Upload the BIGFOX Sales Order / Proforma Invoice PDF and enter header details. Product
              lines can be added on the detail page.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Customer name</Label>
              <Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
              {customerOptions.length > 0 && (
                <div className="mt-1 space-y-1 rounded border border-border/60 p-2">
                  {customerOptions.map((c: any) => (
                    <button
                      key={c.id}
                      type="button"
                      className="block w-full text-left text-xs hover:bg-secondary/40"
                      onClick={() => {
                        setCustomerId(c.id);
                        setCustomerName(c.name);
                        setCustomerGstin(c.gst_number ?? "");
                      }}
                    >
                      {c.name} {c.gst_number ? `(${c.gst_number})` : ""}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <Label>Customer GSTIN</Label>
              <Input value={customerGstin} onChange={(e) => setCustomerGstin(e.target.value)} />
            </div>
            <div>
              <Label>Sales Order number</Label>
              <Input value={soNumber} onChange={(e) => setSoNumber(e.target.value)} />
            </div>
            <div>
              <Label>Order date</Label>
              <Input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            <div>
              <Label>BIGFOX PDF (optional)</Label>
              <Input
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={() => void handleCreate()} disabled={busy}>
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}
              Create draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}