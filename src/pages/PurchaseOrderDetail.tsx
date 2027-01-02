import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useNavigate } from "@/lib/router-shim";
import { useNavigate as useOrderNavigation } from "@tanstack/react-router";
import { todayISO } from "@/lib/format";
import {
  getSupplierBillDocumentUrlServer,
  uploadPurchaseBillDocumentServer,
} from "@/lib/purchase.functions";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  CalendarDays,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck,
  FileText,
  History,
  Loader2,
  Package,
  PackageCheck,
  ShieldCheck,
  Truck,
  Upload,
  XCircle,
} from "lucide-react";

type PORow = {
  id: string;
  po_number: string;
  branch_id: string;
  supplier_id: string;
  purchase_request_id: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  unit_price: number;
  tax_percent: number;
  total_amount: number;
  expected_delivery_date: string | null;
  notes: string | null;
  status: string;
  received_qty: number;
  created_at: string;
  updated_at: string;
  supplier?: {
    id: string;
    name: string;
    contact_person: string | null;
    phone: string | null;
  } | null;
  raw_material?: { id: string; name: string; unit?: string | null } | null;
  purchase_request?: {
    id: string;
    quantity: number;
    received_qty: number;
    status: string;
    unit: string;
  } | null;
};

type BillRow = {
  id: string;
  bill_number: string;
  branch_id: string;
  purchase_order_id: string;
  supplier_invoice_number: string;
  supplier_invoice_date: string;
  invoice_amount: number;
  total_amount: number;
  invoice_document_url: string | null;
  status: string;
  notes: string | null;
  created_at: string;
};

type ReceiptRow = {
  id: string;
  receipt_number: string | null;
  branch_id: string;
  purchase_request_id: string;
  raw_material_id: string;
  purchase_order_id: string | null;
  quantity_received: number;
  received_by: string | null;
  notes: string | null;
  status: string;
  purchase_bill_id: string | null;
  stock_posted_at: string | null;
  stock_posted_by: string | null;
  created_at: string;
};

type LedgerRow = {
  id: string;
  created_at: string;
  quantity_change: number;
  previous_stock: number | null;
  new_stock: number | null;
  notes: string | null;
  reference_id: string | null;
  purchase_order_id: string | null;
  purchase_bill_id: string | null;
  purchase_receipt_id: string | null;
  created_by: string | null;
  change_type: string;
};

type ConfirmAction =
  | { type: "mark_ordered" }
  | { type: "cancel_po" }
  | { type: "cancel_receipt"; receiptId: string; receiptNumber: string }
  | { type: "update_stock"; receiptId: string; billId: string };

type ReceiveResult = {
  receipt_number?: string | null;
  quantity_requested?: number | null;
} | null;

type StockUpdateResult = {
  already_posted?: boolean;
  quantity_received?: number | null;
  stock_before?: number | null;
  stock_after?: number | null;
} | null;

const ORDERED_STATUSES = ["ordered", "sent", "proforma_uploaded", "confirmed"];
const db = supabase as unknown as SupabaseClient;
const MAX_BILL_BYTES = 8 * 1024 * 1024;
const ALLOWED_BILL_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);

const formatDate = (value: string | null | undefined) => {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

const formatDateTime = (value: string | null | undefined) => {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

const readFileAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read the selected file."));
    };
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });

const resolveBrowserMime = (file: File): string => {
  if (file.type) return file.type;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf") return "application/pdf";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "";
};

function getPoStatusDisplay(status: string): {
  label: string;
  color: string;
  icon: React.ElementType;
} {
  if (status === "draft") {
    return {
      label: "Draft",
      color: "bg-gray-500/10 text-gray-500 border-gray-300/40",
      icon: FileText,
    };
  }
  if (ORDERED_STATUSES.includes(status)) {
    return {
      label: "Ordered",
      color: "bg-blue-500/10 text-blue-600 border-blue-300/40",
      icon: Truck,
    };
  }
  if (status === "partially_received") {
    return {
      label: "Partially Received",
      color: "bg-orange-500/10 text-orange-600 border-orange-300/40",
      icon: Clock,
    };
  }
  if (status === "fully_received") {
    return {
      label: "Fully Received",
      color: "bg-green-500/10 text-green-600 border-green-300/40",
      icon: PackageCheck,
    };
  }
  if (status === "cancelled") {
    return {
      label: "Cancelled",
      color: "bg-red-500/10 text-red-600 border-red-300/40",
      icon: XCircle,
    };
  }
  return {
    label: status,
    color: "bg-gray-500/10 text-gray-500 border-gray-300/40",
    icon: FileText,
  };
}

function getReceiptStatusDisplay(status: string): {
  label: string;
  color: string;
  icon: React.ElementType;
} {
  if (status === "draft") {
    return {
      label: "Draft - Awaiting Stock Update",
      color: "bg-yellow-500/10 text-yellow-700 border-yellow-300/40",
      icon: Clock,
    };
  }
  if (status === "confirmed") {
    return {
      label: "Stock Updated",
      color: "bg-green-500/10 text-green-700 border-green-300/40",
      icon: CheckCircle2,
    };
  }
  if (status === "cancelled") {
    return {
      label: "Cancelled",
      color: "bg-red-500/10 text-red-700 border-red-300/40",
      icon: XCircle,
    };
  }
  return {
    label: status,
    color: "bg-gray-500/10 text-gray-600 border-gray-300/40",
    icon: FileText,
  };
}

function DetailItem({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <div className="break-words text-sm text-foreground">{value}</div>
    </div>
  );
}

export default function PurchaseOrderDetail() {
  const params = useParams({ strict: false }) as { poId?: string };
  const poId = params?.poId ?? null;
  const navigate = useNavigate();
  const navigateOrder = useOrderNavigation();
  const qc = useQueryClient();
  const { branchId, authoritativeLoading } = useBranch();
  const { role, loading: roleLoading } = useRole();

  const roleName = role?.role ?? "";
  const canManage = roleName === "manager" || roleName === "purchase";
  const canRecordBill = canManage || roleName === "accounts";

  const uploadBillFn = useServerFn(uploadPurchaseBillDocumentServer);
  const getBillUrlFn = useServerFn(getSupplierBillDocumentUrlServer);

  // Supplier bill form state
  const [billNumber, setBillNumber] = useState("");
  const [billDate, setBillDate] = useState(todayISO());
  const [billAmount, setBillAmount] = useState("");
  const [billRemarks, setBillRemarks] = useState("");
  const [billFile, setBillFile] = useState<File | null>(null);
  const billFileRef = useRef<HTMLInputElement | null>(null);
  const [openingBillId, setOpeningBillId] = useState<string | null>(null);

  // Received quantity form state
  const [receiptQty, setReceiptQty] = useState("");
  const [receiptNotes, setReceiptNotes] = useState("");

  // Stock update selections
  const [selectedReceiptId, setSelectedReceiptId] = useState("");
  const [selectedBillId, setSelectedBillId] = useState("");

  // Confirmation dialog state
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const stockPostingRef = useRef(false);

  const poQuery = useQuery({
    queryKey: ["purchase_orders", "detail", poId, branchId],
    enabled: !!poId && !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("purchase_orders")
        .select(
          "*, supplier:suppliers(id, name, contact_person, phone), raw_material:raw_materials(id, name, unit), purchase_request:purchase_requests(id, quantity, received_qty, status, unit)",
        )
        .eq("id", poId!)
        .eq("branch_id", branchId!)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as PORow | null;
    },
  });

  const po = poQuery.data ?? null;

  // Multi-item purchase orders are managed on the Purchase Orders page.
  // Keep this legacy single-material detail flow for orders that have a
  // raw_material_id, and send multi-item orders back to the list page.
  useEffect(() => {
    if (po && !po.raw_material_id) {
      void navigateOrder({ to: "/purchase-orders", search: { po: po.id }, replace: true });
    }
  }, [po, navigateOrder]);

  const billsQuery = useQuery({
    queryKey: ["purchase_bills", "po", poId, branchId],
    enabled: !!poId && !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("purchase_bills")
        .select("*")
        .eq("purchase_order_id", poId!)
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as BillRow[];
    },
  });

  const receiptsQuery = useQuery({
    queryKey: ["raw_material_receipts", "po", poId, branchId],
    enabled: !!poId && !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("raw_material_receipts")
        .select("*")
        .eq("purchase_order_id", poId!)
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ReceiptRow[];
    },
  });

  const stockQuery = useQuery({
    queryKey: ["raw_material_stock", "po-detail", branchId, po?.raw_material_id],
    enabled: !!branchId && !!po?.raw_material_id,
    queryFn: async () => {
      const { data, error } = await db
        .from("raw_material_stock")
        .select("quantity")
        .eq("branch_id", branchId!)
        .eq("raw_material_id", po!.raw_material_id)
        .maybeSingle();
      if (error) throw error;
      return Number(data?.quantity ?? 0);
    },
  });

  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);
  const bills = useMemo(() => billsQuery.data ?? [], [billsQuery.data]);
  const currentStock = stockQuery.data;

  const historyQuery = useQuery({
    queryKey: ["inventory_logs", "po", poId, branchId],
    enabled: !!poId && !!branchId && receiptsQuery.isSuccess,
    queryFn: async () => {
      const receiptIds = receipts.map((receipt) => receipt.id);
      const orFilter =
        receiptIds.length > 0
          ? `purchase_order_id.eq.${poId},reference_id.in.(${receiptIds.join(",")})`
          : `purchase_order_id.eq.${poId}`;

      const { data, error } = await db
        .from("inventory_logs")
        .select(
          "id, created_at, quantity_change, previous_stock, new_stock, notes, reference_id, purchase_order_id, purchase_bill_id, purchase_receipt_id, created_by, change_type",
        )
        .eq("branch_id", branchId!)
        .eq("change_type", "PURCHASE_RECEIPT")
        .or(orFilter)
        .order("created_at", { ascending: false });
      if (error) throw error;

      const logs = (data ?? []) as LedgerRow[];
      const userIds = [
        ...new Set(logs.map((log) => log.created_by).filter((id): id is string => !!id)),
      ];
      const userNames: Record<string, string> = {};
      if (userIds.length > 0) {
        const { data: users } = await db.rpc("get_user_display_names", {
          p_ids: userIds,
        });
        const userRows = (users ?? []) as Array<{ id?: string | null; name?: string | null }>;
        userRows.forEach((user) => {
          if (user?.id) userNames[user.id] = user.name ?? "Unknown";
        });
      }
      return { logs, userNames };
    },
  });

  const draftReceipts = useMemo(
    () => receipts.filter((receipt) => receipt.status === "draft"),
    [receipts],
  );
  const usableBills = useMemo(
    () => bills.filter((bill) => (bill.invoice_document_url ?? "").trim().length > 0),
    [bills],
  );
  const billById = useMemo(() => {
    const map = new Map<string, BillRow>();
    bills.forEach((bill) => map.set(bill.id, bill));
    return map;
  }, [bills]);
  const receiptById = useMemo(() => {
    const map = new Map<string, ReceiptRow>();
    receipts.forEach((receipt) => map.set(receipt.id, receipt));
    return map;
  }, [receipts]);

  useEffect(() => {
    if (selectedReceiptId && draftReceipts.some((receipt) => receipt.id === selectedReceiptId)) {
      return;
    }
    const next = draftReceipts[0]?.id ?? "";
    if (next !== selectedReceiptId) setSelectedReceiptId(next);
  }, [draftReceipts, selectedReceiptId]);

  useEffect(() => {
    if (selectedBillId && usableBills.some((bill) => bill.id === selectedBillId)) {
      return;
    }
    const next = usableBills[0]?.id ?? "";
    if (next !== selectedBillId) setSelectedBillId(next);
  }, [usableBills, selectedBillId]);

  function refreshPurchaseData() {
    [
      "purchase_orders",
      "purchase_requests",
      "low_stock_materials",
      "raw_material_stock_bom",
      "purchase_bills",
      "raw_material_receipts",
      "inventory_logs",
      "raw_material_stock",
      "raw_material_stock_summary",
      "raw_inventory",
      "stock_history",
      "material_requirements",
      "workflow_stats",
    ].forEach((key) => {
      qc.invalidateQueries({ queryKey: [key] });
    });
  }

  const statusMutation = useMutation({
    mutationFn: async ({ status }: { status: "ordered" | "cancelled" }) => {
      if (!po) throw new Error("Purchase order not loaded.");
      const { data, error } = await db.rpc("update_po_status", {
        p_po_id: po.id,
        p_new_status: status,
      });
      if (error) throw error;
      return { data, status };
    },
    onSuccess: ({ status }) => {
      toast.success(
        status === "cancelled" ? "Purchase order cancelled." : "Purchase order marked as Ordered.",
      );
      setConfirmAction(null);
      refreshPurchaseData();
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to update purchase order status.")),
  });

  const cancelReceiptMutation = useMutation({
    mutationFn: async (receiptId: string) => {
      const { data, error } = await db.rpc("cancel_receipt", {
        p_receipt_id: receiptId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Draft receipt cancelled.");
      setConfirmAction(null);
      refreshPurchaseData();
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to cancel draft receipt.")),
  });

  const receiveMutation = useMutation({
    mutationFn: async () => {
      if (!po) throw new Error("Purchase order not loaded.");
      const qty = Number(receiptQty);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
        throw new Error("Enter a whole received quantity greater than 0.");
      }
      const draftQtyValue = draftReceipts.reduce(
        (sum, receipt) => sum + Number(receipt.quantity_received ?? 0),
        0,
      );
      const maxRecordable = Math.max(
        Number(po.quantity ?? 0) - Number(po.received_qty ?? 0) - draftQtyValue,
        0,
      );
      if (qty > maxRecordable) {
        throw new Error(`Cannot record ${qty}. Only ${maxRecordable} ${po.unit} can be recorded.`);
      }
      const { data, error } = await db.rpc("receive_po_goods", {
        p_idempotency_key: crypto.randomUUID(),
        p_branch_id: branchId,
        p_po_id: po.id,
        p_quantity: qty,
        p_notes: receiptNotes.trim() || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: ReceiveResult) => {
      toast.success(
        `Draft receipt ${data?.receipt_number ?? ""} recorded for ${
          data?.quantity_requested ?? receiptQty
        } ${po?.unit ?? ""}. Stock has not been updated yet.`,
      );
      setReceiptQty("");
      setReceiptNotes("");
      refreshPurchaseData();
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to record received quantity.")),
  });

  const billUploadMutation = useMutation({
    mutationFn: async () => {
      if (!po) throw new Error("Purchase order not loaded.");
      const supplierBillNumber = billNumber.trim();
      if (!supplierBillNumber) throw new Error("Supplier bill number is required.");
      if (!billDate) throw new Error("Bill date is required.");
      const amount = Number(billAmount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error("Bill amount must be greater than 0.");
      }
      if (!billFile) throw new Error("Select a bill document (PDF or image).");
      if (billFile.size <= 0) throw new Error("The selected file is empty.");
      if (billFile.size > MAX_BILL_BYTES) {
        throw new Error("Bill document must be 8 MB or smaller.");
      }
      const mime = resolveBrowserMime(billFile);
      if (!ALLOWED_BILL_MIME.includes(mime)) {
        throw new Error("Only PDF, JPG, PNG and WEBP bill documents are accepted.");
      }

      const contentBase64 = await readFileAsDataUrl(billFile);
      return uploadBillFn({
        data: {
          poId: po.id,
          supplierBillNumber,
          billDate,
          billAmount: amount,
          remarks: billRemarks.trim() || null,
          fileName: billFile.name,
          mimeType: mime,
          contentBase64,
        },
      });
    },
    onSuccess: () => {
      toast.success("Supplier bill recorded. Stock has not been updated.");
      setBillNumber("");
      setBillDate(todayISO());
      setBillAmount("");
      setBillRemarks("");
      setBillFile(null);
      if (billFileRef.current) billFileRef.current.value = "";
      refreshPurchaseData();
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to record supplier bill.")),
  });

  const stockMutation = useMutation({
    mutationFn: async ({ receiptId, billId }: { receiptId: string; billId: string }) => {
      if (!po) throw new Error("Purchase order not loaded.");
      const { data, error } = await db.rpc("confirm_purchase_order_stock", {
        p_receipt_id: receiptId,
        p_bill_id: billId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: StockUpdateResult) => {
      if (data?.already_posted) {
        toast.info("Stock was already updated for this receipt. No duplicate entry was created.");
      } else {
        toast.success(
          `Stock updated by ${data?.quantity_received} ${po?.unit ?? ""}: ${
            data?.stock_before
          } -> ${data?.stock_after} ${po?.unit ?? ""}`,
        );
      }
      setConfirmAction(null);
      setSelectedReceiptId("");
      setSelectedBillId("");
      refreshPurchaseData();
    },
    onError: (error: unknown) => toast.error(errorMessage(error, "Failed to update stock.")),
    onSettled: () => {
      stockPostingRef.current = false;
    },
  });

  const openBillDocument = async (billId: string) => {
    if (openingBillId) return;
    setOpeningBillId(billId);
    const popup = window.open("about:blank", "_blank");
    try {
      const result = await getBillUrlFn({ data: { billId } });
      if (!result?.signedUrl) {
        throw new Error("Could not create a secure document link.");
      }
      if (popup) {
        popup.opener = null;
        popup.location.href = result.signedUrl;
      } else {
        const fallback = window.open(result.signedUrl, "_blank", "noopener,noreferrer");
        if (!fallback) {
          throw new Error("Please allow pop-ups to view the bill document.");
        }
      }
    } catch (error) {
      if (popup && !popup.closed) popup.close();
      toast.error(errorMessage(error, "Could not open the bill document."));
    } finally {
      setOpeningBillId(null);
    }
  };

  const handleConfirmAction = () => {
    if (!confirmAction) return;
    if (confirmAction.type === "mark_ordered") {
      if (statusMutation.isPending) return;
      statusMutation.mutate({ status: "ordered" });
      return;
    }
    if (confirmAction.type === "cancel_po") {
      if (statusMutation.isPending) return;
      statusMutation.mutate({ status: "cancelled" });
      return;
    }
    if (confirmAction.type === "cancel_receipt") {
      if (cancelReceiptMutation.isPending) return;
      cancelReceiptMutation.mutate(confirmAction.receiptId);
      return;
    }
    if (confirmAction.type === "update_stock") {
      if (stockPostingRef.current || stockMutation.isPending) return;
      stockPostingRef.current = true;
      stockMutation.mutate({
        receiptId: confirmAction.receiptId,
        billId: confirmAction.billId,
      });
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

  if (!poId) {
    return (
      <AppShell>
        <Card className="glass">
          <CardContent className="p-6 text-sm text-muted-foreground">
            Purchase order not found.
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (!branchId) {
    return (
      <AppShell>
        <Card className="glass">
          <CardContent className="p-6 text-sm text-muted-foreground">
            No active branch selected. Select a branch to view purchase orders.
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (poQuery.isLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (poQuery.error || !po) {
    return (
      <AppShell>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 mb-3"
          onClick={() => navigate("/purchase-orders")}
        >
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          Back to Purchase Orders
        </Button>
        <Card className="glass border-destructive/30">
          <CardContent className="p-6 flex items-start gap-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Purchase order could not be found in the active branch, or you do not have access.
              {poQuery.error ? ` ${errorMessage(poQuery.error, "")}` : ""}
            </span>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const statusDisplay = getPoStatusDisplay(po.status);
  const StatusIcon = statusDisplay.icon;

  const orderedQty = Number(po.quantity ?? 0);
  const postedQty = Number(po.received_qty ?? 0);
  const pendingQty = Math.max(orderedQty - postedQty, 0);
  const draftQty = draftReceipts.reduce(
    (sum, receipt) => sum + Number(receipt.quantity_received ?? 0),
    0,
  );
  const recordableQty = Math.max(orderedQty - postedQty - draftQty, 0);

  const isDraft = po.status === "draft";
  const isCancelled = po.status === "cancelled";
  const isFullyReceived = po.status === "fully_received";
  const isOrderedLike = ORDERED_STATUSES.includes(po.status);
  const canRecordReceipts = isOrderedLike || po.status === "partially_received";
  const canCancelPo = isDraft || isOrderedLike || po.status === "partially_received";

  const selectedReceipt = draftReceipts.find((receipt) => receipt.id === selectedReceiptId) ?? null;
  const selectedBill = usableBills.find((bill) => bill.id === selectedBillId) ?? null;
  const projectedStock =
    currentStock !== undefined && selectedReceipt
      ? currentStock + Number(selectedReceipt.quantity_received ?? 0)
      : undefined;

  const confirmReceipt =
    confirmAction?.type === "update_stock"
      ? (receipts.find((receipt) => receipt.id === confirmAction.receiptId) ?? null)
      : null;
  const confirmBill =
    confirmAction?.type === "update_stock"
      ? (bills.find((bill) => bill.id === confirmAction.billId) ?? null)
      : null;
  const confirmStockAfter =
    confirmReceipt && currentStock !== undefined
      ? currentStock + Number(confirmReceipt.quantity_received ?? 0)
      : undefined;
  const confirmCancelReceipt =
    confirmAction?.type === "cancel_receipt"
      ? (receipts.find((receipt) => receipt.id === confirmAction.receiptId) ?? null)
      : null;

  const isConfirmPending =
    statusMutation.isPending || cancelReceiptMutation.isPending || stockMutation.isPending;

  const confirmTitle =
    confirmAction?.type === "mark_ordered"
      ? "Mark Purchase Order as Ordered?"
      : confirmAction?.type === "cancel_po"
        ? "Cancel Purchase Order?"
        : confirmAction?.type === "cancel_receipt"
          ? "Cancel Draft Receipt?"
          : "Confirm Stock Update";

  const confirmButtonLabel =
    confirmAction?.type === "mark_ordered"
      ? "Mark as Ordered"
      : confirmAction?.type === "cancel_po"
        ? "Cancel Purchase Order"
        : confirmAction?.type === "cancel_receipt"
          ? "Cancel Receipt"
          : "Confirm Update Stock";

  const historyLogs = historyQuery.data?.logs ?? [];
  const historyUserNames = historyQuery.data?.userNames ?? {};

  return (
    <AppShell>
      <div className="mb-6">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 mb-1"
          onClick={() => navigate("/purchase-orders")}
        >
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          Back to Purchase Orders
        </Button>
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div>
            <PageTitle>
              PO <span className="text-gradient">{po.po_number}</span>
            </PageTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="outline" className={statusDisplay.color}>
                <StatusIcon className="mr-1 h-3 w-3" />
                {statusDisplay.label}
              </Badge>
              <span>{po.raw_material?.name ?? "Unknown material"}</span>
              <span>-</span>
              <span>{po.supplier?.name ?? "Unknown supplier"}</span>
            </div>
          </div>
          {canManage && (isDraft || canCancelPo) && (
            <div className="flex flex-wrap items-center gap-2">
              {isDraft && (
                <Button size="sm" onClick={() => setConfirmAction({ type: "mark_ordered" })}>
                  <Truck className="h-4 w-4" />
                  Mark as Ordered
                </Button>
              )}
              {canCancelPo && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700"
                  onClick={() => setConfirmAction({ type: "cancel_po" })}
                >
                  <Ban className="h-4 w-4" />
                  Cancel PO
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {!canManage && (
        <div className="mb-4 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-primary">
          {roleName === "accounts"
            ? "You can record supplier bills and view documents. Mark Ordered, received quantities and stock updates are handled by the purchase team."
            : "Read-only view."}
        </div>
      )}

      {isCancelled && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-300/50 bg-red-500/10 px-4 py-3 text-sm text-red-700">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            This purchase order is cancelled. It cannot receive goods, accept new supplier bills, or
            update stock.
          </span>
        </div>
      )}

      {isDraft && !isCancelled && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-blue-300/50 bg-blue-500/10 px-4 py-3 text-sm text-blue-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            This purchase order is still a Draft. Mark it as Ordered before recording received
            quantities.
          </span>
        </div>
      )}

      {isFullyReceived && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-green-300/50 bg-green-500/10 px-4 py-3 text-sm text-green-700">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Fully received: {orderedQty} {po.unit} has been received and posted to stock.
          </span>
        </div>
      )}

      {/* Quantity summary */}
      <div className="grid grid-cols-2 gap-3 mb-6 md:grid-cols-3 xl:grid-cols-5">
        <Card className="p-4 glass">
          <p className="text-xs text-muted-foreground">Ordered Quantity</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">
            {orderedQty} <span className="text-sm font-medium">{po.unit}</span>
          </p>
        </Card>
        <Card className="p-4 glass">
          <p className="text-xs text-muted-foreground">Received (Stock Posted)</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-green-600">
            {postedQty} <span className="text-sm font-medium">{po.unit}</span>
          </p>
        </Card>
        <Card className="p-4 glass">
          <p className="text-xs text-muted-foreground">Pending Quantity</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-orange-600">
            {pendingQty} <span className="text-sm font-medium">{po.unit}</span>
          </p>
        </Card>
        <Card className="p-4 glass">
          <p className="text-xs text-muted-foreground">Draft Awaiting Stock Update</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-yellow-700">
            {draftQty} <span className="text-sm font-medium">{po.unit}</span>
          </p>
        </Card>
        <Card className="p-4 glass">
          <p className="text-xs text-muted-foreground">Current Linked Stock</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">
            {currentStock === undefined ? "-" : currentStock}{" "}
            <span className="text-sm font-medium">{po.unit}</span>
          </p>
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-2 mb-5">
        {/* PO Details */}
        <Card className="glass">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-primary" />
              PO Details
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <DetailItem
                label="PO Number"
                value={<span className="font-mono font-semibold">{po.po_number}</span>}
              />
              <DetailItem
                label="Status"
                value={
                  <Badge variant="outline" className={statusDisplay.color}>
                    <StatusIcon className="mr-1 h-3 w-3" />
                    {statusDisplay.label}
                  </Badge>
                }
              />
              <DetailItem label="Supplier" value={po.supplier?.name ?? "-"} />
              <DetailItem label="Raw Material" value={po.raw_material?.name ?? "-"} />
              <DetailItem
                label="Linked Purchase Request"
                value={
                  po.purchase_request ? (
                    <span>
                      {Number(po.purchase_request.quantity)} {po.purchase_request.unit} requested
                      <span className="ml-1 text-muted-foreground">
                        ({po.purchase_request.status})
                      </span>
                    </span>
                  ) : (
                    <span className="font-mono text-xs">{po.purchase_request_id}</span>
                  )
                }
              />
              <DetailItem label="Ordered Quantity" value={`${orderedQty} ${po.unit}`} />
              <DetailItem
                label="Purchase Rate"
                value={formatCurrency(Number(po.unit_price ?? 0))}
              />
              <DetailItem label="Tax Percent" value={`${Number(po.tax_percent ?? 0)}%`} />
              <DetailItem
                label="Total Amount"
                value={
                  <span className="font-semibold">
                    {formatCurrency(Number(po.total_amount ?? 0))}
                  </span>
                }
              />
              <DetailItem
                label="Expected Delivery Date"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarDays className="h-3.5 w-3.5 text-muted-foreground" />
                    {formatDate(po.expected_delivery_date)}
                  </span>
                }
              />
              <DetailItem label="Created At" value={formatDateTime(po.created_at)} />
              {po.notes && (
                <div className="sm:col-span-2">
                  <DetailItem label="Notes" value={po.notes} />
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Supplier Bill */}
        <Card className="glass">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileCheck className="h-4 w-4 text-primary" />
              Supplier Purchase Bill
            </CardTitle>
            <CardDescription>
              Upload the supplier bill against this purchase order. Recording a bill does not update
              stock.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {canRecordBill && !isCancelled && (
              <div className="grid gap-4 rounded-lg border bg-muted/20 p-4 sm:grid-cols-2">
                <div>
                  <Label className="mb-1.5 block">Supplier Bill Number *</Label>
                  <Input
                    value={billNumber}
                    onChange={(event) => setBillNumber(event.target.value)}
                    placeholder="e.g. INV-2026-001"
                    maxLength={120}
                    disabled={billUploadMutation.isPending}
                  />
                </div>
                <div>
                  <Label className="mb-1.5 block">Bill Date *</Label>
                  <Input
                    type="date"
                    value={billDate}
                    onChange={(event) => setBillDate(event.target.value)}
                    disabled={billUploadMutation.isPending}
                  />
                </div>
                <div>
                  <Label className="mb-1.5 block">Bill Amount *</Label>
                  <Input
                    type="number"
                    min={0.01}
                    step="0.01"
                    value={billAmount}
                    onChange={(event) => setBillAmount(event.target.value)}
                    placeholder="0.00"
                    disabled={billUploadMutation.isPending}
                  />
                </div>
                <div>
                  <Label className="mb-1.5 block">Bill Document *</Label>
                  <Input
                    ref={billFileRef}
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                    onChange={(event) => setBillFile(event.target.files?.[0] ?? null)}
                    disabled={billUploadMutation.isPending}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Label className="mb-1.5 block">Remarks (optional)</Label>
                  <Textarea
                    value={billRemarks}
                    onChange={(event) => setBillRemarks(event.target.value)}
                    placeholder="Optional bill remarks"
                    rows={2}
                    disabled={billUploadMutation.isPending}
                  />
                </div>
                <div className="sm:col-span-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-muted-foreground">PDF, JPG, PNG or WEBP up to 8 MB.</p>
                  <Button
                    onClick={() => billUploadMutation.mutate()}
                    disabled={billUploadMutation.isPending}
                  >
                    {billUploadMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                    Record Supplier Bill
                  </Button>
                </div>
              </div>
            )}

            {!canRecordBill && (
              <p className="rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
                Only purchase, manager or accounts roles can record supplier bills.
              </p>
            )}

            {canRecordBill && isCancelled && (
              <p className="rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
                New supplier bills cannot be recorded for a cancelled purchase order.
              </p>
            )}

            <div className="border-t pt-4">
              <h3 className="mb-3 text-sm font-semibold">Recorded Supplier Bills</h3>
              {billsQuery.isLoading ? (
                <div className="flex justify-center py-6">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                </div>
              ) : billsQuery.error ? (
                <p className="text-sm text-destructive">
                  Could not load supplier bills.{" "}
                  {errorMessage(billsQuery.error, "Please try again.")}
                </p>
              ) : bills.length === 0 ? (
                <p className="text-sm text-muted-foreground">No supplier bill recorded yet.</p>
              ) : (
                <div className="space-y-3">
                  {bills.map((bill) => (
                    <div key={bill.id} className="rounded-lg border bg-secondary/20 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-mono text-sm font-semibold">{bill.bill_number}</p>
                          <p className="text-xs text-muted-foreground">
                            Supplier Bill No:{" "}
                            <span className="font-medium text-foreground">
                              {bill.supplier_invoice_number}
                            </span>
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-semibold">
                            {formatCurrency(Number(bill.invoice_amount ?? bill.total_amount ?? 0))}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatDate(bill.supplier_invoice_date)}
                          </p>
                        </div>
                      </div>
                      {bill.notes && (
                        <p className="mt-2 text-xs text-muted-foreground">{bill.notes}</p>
                      )}
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">Status: {bill.status}</span>
                        {(bill.invoice_document_url ?? "").trim() ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => openBillDocument(bill.id)}
                            disabled={openingBillId === bill.id}
                          >
                            {openingBillId === bill.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Eye className="h-3 w-3" />
                            )}
                            View Document
                          </Button>
                        ) : (
                          <span className="text-xs font-medium text-red-600">
                            No document attached
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Received Quantity */}
        <Card className="glass">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Package className="h-4 w-4 text-primary" />
              Received Quantity
            </CardTitle>
            <CardDescription>
              Record the actual quantity physically received for each delivery. This creates a draft
              receipt; stock changes only after Update Stock is confirmed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!canManage ? (
              <p className="rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
                Only purchase or manager roles can record received quantities.
              </p>
            ) : isCancelled ? (
              <p className="rounded-lg border border-red-300/40 bg-red-500/10 p-3 text-xs text-red-700">
                Cancelled purchase orders cannot receive goods.
              </p>
            ) : isDraft ? (
              <p className="rounded-lg border border-blue-300/40 bg-blue-500/10 p-3 text-xs text-blue-700">
                Mark this purchase order as Ordered before recording received quantities.
              </p>
            ) : canRecordReceipts ? (
              recordableQty <= 0 ? (
                <p className="rounded-lg border border-amber-300/40 bg-amber-500/10 p-3 text-xs text-amber-700">
                  {draftQty > 0
                    ? `All remaining quantity is already recorded in draft receipt(s) awaiting stock update (${draftQty} ${po.unit}).`
                    : "The full ordered quantity has been received."}
                </p>
              ) : (
                <div className="grid gap-4 rounded-lg border bg-muted/20 p-4 sm:grid-cols-2">
                  <div>
                    <Label className="mb-1.5 block">Actual Received Quantity *</Label>
                    <Input
                      type="number"
                      min={1}
                      max={recordableQty}
                      step={1}
                      value={receiptQty}
                      onChange={(event) => setReceiptQty(event.target.value)}
                      placeholder={`1 - ${recordableQty}`}
                      disabled={receiveMutation.isPending}
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      Can record up to {recordableQty} {po.unit}
                      {draftQty > 0 ? ` (${draftQty} ${po.unit} already in draft receipts)` : ""}.
                    </p>
                  </div>
                  <div>
                    <Label className="mb-1.5 block">Delivery Notes (optional)</Label>
                    <Input
                      value={receiptNotes}
                      onChange={(event) => setReceiptNotes(event.target.value)}
                      placeholder="e.g. Delivery challan #123"
                      disabled={receiveMutation.isPending}
                    />
                  </div>
                  <div className="sm:col-span-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-muted-foreground">
                      Recording received quantity does not increase stock.
                    </p>
                    <Button
                      onClick={() => receiveMutation.mutate()}
                      disabled={!receiptQty || receiveMutation.isPending || recordableQty <= 0}
                    >
                      {receiveMutation.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Package className="h-4 w-4" />
                      )}
                      Record Received Quantity
                    </Button>
                  </div>
                </div>
              )
            ) : (
              <p className="rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
                This purchase order cannot receive goods in its current status.
              </p>
            )}

            <div className="border-t pt-4">
              <h3 className="mb-3 text-sm font-semibold">Recorded Receipts</h3>
              {receiptsQuery.isLoading ? (
                <div className="flex justify-center py-6">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                </div>
              ) : receiptsQuery.error ? (
                <p className="text-sm text-destructive">
                  Could not load receipts. {errorMessage(receiptsQuery.error, "Please try again.")}
                </p>
              ) : receipts.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No received quantities recorded yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Receipt</TableHead>
                        <TableHead className="text-right">Qty</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Bill / Stock</TableHead>
                        <TableHead>Notes</TableHead>
                        {canManage && <TableHead className="text-right">Action</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {receipts.map((receipt) => {
                        const receiptStatus = getReceiptStatusDisplay(receipt.status);
                        const ReceiptIcon = receiptStatus.icon;
                        const linkedBill = receipt.purchase_bill_id
                          ? billById.get(receipt.purchase_bill_id)
                          : null;
                        return (
                          <TableRow
                            key={receipt.id}
                            className={receipt.status === "cancelled" ? "opacity-60" : ""}
                          >
                            <TableCell>
                              <p className="font-mono text-xs font-semibold">
                                {receipt.receipt_number ?? receipt.id.slice(0, 8)}
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                {formatDateTime(receipt.created_at)}
                              </p>
                            </TableCell>
                            <TableCell className="text-right font-medium tabular-nums">
                              +{receipt.quantity_received} {po.unit}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={receiptStatus.color}>
                                <ReceiptIcon className="mr-1 h-3 w-3" />
                                {receiptStatus.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs">
                              {linkedBill ? (
                                <span>
                                  Bill {linkedBill.supplier_invoice_number}
                                  {receipt.stock_posted_at ? (
                                    <span className="block text-muted-foreground">
                                      Posted {formatDateTime(receipt.stock_posted_at)}
                                    </span>
                                  ) : null}
                                </span>
                              ) : receipt.stock_posted_at ? (
                                <span className="text-muted-foreground">
                                  Posted {formatDateTime(receipt.stock_posted_at)}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">Not posted</span>
                              )}
                            </TableCell>
                            <TableCell className="max-w-[180px] text-xs text-muted-foreground">
                              {receipt.notes || "-"}
                            </TableCell>
                            {canManage && (
                              <TableCell className="text-right">
                                {receipt.status === "draft" && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"
                                    onClick={() =>
                                      setConfirmAction({
                                        type: "cancel_receipt",
                                        receiptId: receipt.id,
                                        receiptNumber:
                                          receipt.receipt_number ?? receipt.id.slice(0, 8),
                                      })
                                    }
                                  >
                                    <XCircle className="h-3 w-3" />
                                    Cancel
                                  </Button>
                                )}
                              </TableCell>
                            )}
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Update Stock */}
        <Card className="glass">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-primary" />
              Update Stock
            </CardTitle>
            <CardDescription>
              Explicitly post a draft receipt to stock with a recorded supplier bill. Confirmation
              is required and each receipt can be posted only once.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {isCancelled ? (
              <p className="rounded-lg border border-red-300/40 bg-red-500/10 p-3 text-xs text-red-700">
                Cancelled purchase orders cannot update stock.
              </p>
            ) : isDraft ? (
              <p className="rounded-lg border border-blue-300/40 bg-blue-500/10 p-3 text-xs text-blue-700">
                Mark this purchase order as Ordered before updating stock.
              </p>
            ) : !canManage ? (
              <p className="rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
                Only purchase or manager roles can update stock.
              </p>
            ) : isFullyReceived && draftReceipts.length === 0 ? (
              <p className="rounded-lg border border-green-300/40 bg-green-500/10 p-3 text-xs text-green-700">
                All {orderedQty} {po.unit} has been received and posted to stock. No draft receipts
                remain.
              </p>
            ) : draftReceipts.length === 0 ? (
              <p className="rounded-lg border border-blue-300/40 bg-blue-500/10 p-3 text-xs text-blue-700">
                Record an actual received quantity first. Draft receipts awaiting stock update will
                appear here.
              </p>
            ) : usableBills.length === 0 ? (
              <p className="rounded-lg border border-amber-300/40 bg-amber-500/10 p-3 text-xs text-amber-700">
                Upload a supplier purchase bill with a document first. Stock cannot be updated
                without a recorded bill.
              </p>
            ) : (
              <div className="space-y-4 rounded-lg border bg-muted/20 p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label className="mb-1.5 block">Draft Receipt *</Label>
                    <Select
                      value={selectedReceiptId}
                      onValueChange={setSelectedReceiptId}
                      disabled={stockMutation.isPending}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select a draft receipt" />
                      </SelectTrigger>
                      <SelectContent>
                        {draftReceipts.map((receipt) => (
                          <SelectItem key={receipt.id} value={receipt.id}>
                            {receipt.receipt_number ?? receipt.id.slice(0, 8)} - +
                            {receipt.quantity_received} {po.unit} - {formatDate(receipt.created_at)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="mb-1.5 block">Recorded Supplier Bill *</Label>
                    <Select
                      value={selectedBillId}
                      onValueChange={setSelectedBillId}
                      disabled={stockMutation.isPending}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select a supplier bill" />
                      </SelectTrigger>
                      <SelectContent>
                        {usableBills.map((bill) => (
                          <SelectItem key={bill.id} value={bill.id}>
                            {bill.supplier_invoice_number} -{" "}
                            {formatCurrency(Number(bill.invoice_amount ?? 0))}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {selectedReceipt && selectedBill && (
                  <div className="rounded-lg bg-secondary/40 p-3 text-sm">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <p className="text-xs text-muted-foreground">Stock addition</p>
                        <p className="font-semibold text-green-700">
                          +{selectedReceipt.quantity_received} {po.unit} of{" "}
                          {po.raw_material?.name ?? "linked raw material"}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Projected stock</p>
                        <p className="font-semibold">
                          {currentStock === undefined ? "-" : currentStock} -&gt;{" "}
                          {projectedStock === undefined ? "-" : projectedStock} {po.unit}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Supplier bill</p>
                        <p className="font-medium">
                          {selectedBill.supplier_invoice_number} (
                          {formatCurrency(Number(selectedBill.invoice_amount ?? 0))})
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">Receipt</p>
                        <p className="font-mono text-xs font-medium">
                          {selectedReceipt.receipt_number ?? selectedReceipt.id.slice(0, 8)}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-muted-foreground">
                    You will be asked to confirm before stock is updated.
                  </p>
                  <Button
                    onClick={() =>
                      setConfirmAction({
                        type: "update_stock",
                        receiptId: selectedReceiptId,
                        billId: selectedBillId,
                      })
                    }
                    disabled={
                      !selectedReceiptId ||
                      !selectedBillId ||
                      stockMutation.isPending ||
                      stockPostingRef.current
                    }
                  >
                    <PackageCheck className="h-4 w-4" />
                    Update Stock
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Stock Update History */}
      <Card className="glass">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4 text-primary" />
            Stock Update History
          </CardTitle>
          <CardDescription>
            Inventory ledger entries posted from this purchase order, with quantity, bill and user
            references.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {historyQuery.isLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : historyQuery.error ? (
            <p className="text-sm text-destructive">
              Could not load stock update history.{" "}
              {errorMessage(historyQuery.error, "Please try again.")}
            </p>
          ) : historyLogs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No stock updates have been posted for this purchase order yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Receipt</TableHead>
                    <TableHead>Supplier Bill</TableHead>
                    <TableHead className="text-right">Qty Added</TableHead>
                    <TableHead className="text-right">Stock Before</TableHead>
                    <TableHead className="text-right">Stock After</TableHead>
                    <TableHead>Updated By</TableHead>
                    <TableHead>Notes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {historyLogs.map((log) => {
                    const receiptIdFromLog = log.purchase_receipt_id ?? log.reference_id;
                    const receipt = receiptIdFromLog
                      ? (receiptById.get(receiptIdFromLog) ?? null)
                      : null;
                    const billIdFromLog = log.purchase_bill_id ?? receipt?.purchase_bill_id ?? null;
                    const bill = billIdFromLog ? (billById.get(billIdFromLog) ?? null) : null;
                    return (
                      <TableRow key={log.id}>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatDateTime(log.created_at)}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {receipt?.receipt_number ??
                            (log.reference_id ? log.reference_id.slice(0, 8) : "-")}
                        </TableCell>
                        <TableCell className="text-xs">
                          {bill ? (
                            <span>
                              <span className="font-medium">{bill.supplier_invoice_number}</span>
                              <span className="block text-muted-foreground">
                                {bill.bill_number}
                              </span>
                            </span>
                          ) : (
                            (log.purchase_bill_id?.slice(0, 8) ?? "-")
                          )}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums text-green-700">
                          +{log.quantity_change} {po.unit}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {log.previous_stock ?? "-"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {log.new_stock ?? "-"}
                        </TableCell>
                        <TableCell className="text-xs">
                          {log.created_by ? (historyUserNames[log.created_by] ?? "User") : "System"}
                        </TableCell>
                        <TableCell className="max-w-[240px] text-xs text-muted-foreground">
                          {log.notes || "-"}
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

      {/* Confirmation Dialog */}
      <Dialog
        open={!!confirmAction}
        onOpenChange={(open) => {
          if (!open && !isConfirmPending) setConfirmAction(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{confirmTitle}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {confirmAction?.type === "mark_ordered" && (
              <p className="text-muted-foreground">
                This moves PO {po.po_number} from Draft to Ordered so deliveries and received
                quantities can be recorded against it.
              </p>
            )}

            {confirmAction?.type === "cancel_po" && (
              <>
                <p className="text-muted-foreground">
                  This cancels PO {po.po_number} and cancels any draft receipts awaiting stock
                  update. Stock already posted for confirmed receipts is not reversed.
                </p>
                <p className="text-xs text-red-600">
                  Cancelled purchase orders cannot receive goods, accept new supplier bills, or
                  update stock.
                </p>
              </>
            )}

            {confirmAction?.type === "cancel_receipt" && (
              <>
                <p className="text-muted-foreground">
                  Cancel draft receipt{" "}
                  <span className="font-mono font-semibold">
                    {confirmCancelReceipt?.receipt_number ?? confirmAction.receiptNumber}
                  </span>{" "}
                  for {confirmCancelReceipt?.quantity_received ?? 0} {po.unit}?
                </p>
                <p className="text-xs text-muted-foreground">
                  No stock has been updated for a draft receipt. This action cannot be undone.
                </p>
              </>
            )}

            {confirmAction?.type === "update_stock" && (
              <>
                <p className="text-muted-foreground">
                  Confirm updating stock for PO{" "}
                  <span className="font-mono font-semibold">{po.po_number}</span>.
                </p>
                <div className="space-y-2 rounded-lg bg-secondary/40 p-3 text-sm">
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Raw Material</span>
                    <span className="font-medium">{po.raw_material?.name ?? "-"}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Actual Received Qty</span>
                    <span className="font-semibold text-green-700">
                      +{confirmReceipt?.quantity_received ?? 0} {po.unit}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Supplier Bill</span>
                    <span className="font-medium">
                      {confirmBill?.supplier_invoice_number ?? "-"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Bill Amount</span>
                    <span className="font-medium">
                      {formatCurrency(Number(confirmBill?.invoice_amount ?? 0))}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Projected Stock</span>
                    <span className="font-semibold">
                      {currentStock ?? "-"} -&gt; {confirmStockAfter ?? "-"} {po.unit}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  This will atomically increase raw material stock by the actual received quantity,
                  write an inventory ledger entry, and update PO and purchase request quantities. It
                  cannot be undone.
                </p>
              </>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmAction(null)}
              disabled={isConfirmPending}
            >
              Cancel
            </Button>
            <Button
              variant={
                confirmAction?.type === "cancel_po" || confirmAction?.type === "cancel_receipt"
                  ? "destructive"
                  : "default"
              }
              onClick={handleConfirmAction}
              disabled={isConfirmPending}
            >
              {isConfirmPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {confirmButtonLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
