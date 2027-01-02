import {
  usePurchaseOrders,
  getOrderItems,
  type PurchaseOrderRow,
  type PurchaseBillRow,
} from "@/hooks/usePurchaseOrders";
import {
  availableToOrder,
  quantitySummary,
  receiptLines,
  stockPostingParams,
  purchaseStage,
  stageLabels,
} from "@/lib/purchase-workflow";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { useRawMaterials } from "@/hooks/useRawMaterials";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useLocation, useNavigate } from "@/lib/router-shim";
import { todayISO } from "@/lib/format";
import {
  getSupplierBillDocumentUrlServer,
  uploadPurchaseOrderBillServer,
} from "@/lib/purchase.functions";
import { toast } from "sonner";
import type { Supplier } from "@/lib/types";
import type { ElementType } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Loader2,
  Package,
  PackageCheck,
  Plus,
  Search,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";

type StockRow = {
  raw_material_id: string;
  quantity: number | string | null;
};

type MaterialRowDraft = {
  key: string;
  rawMaterialId: string;
  quantity: string;
};

type CreateOrderResult = {
  success?: boolean;
  po_id?: string;
  po_number?: string;
  item_count?: number;
  total_quantity?: number;
};

type StockUpdateResult = {
  complete?: boolean;
  success?: boolean;
  already_posted?: boolean;
  po_id?: string;
  po_number?: string;
  item_count?: number;
  message?: string;
};

type PrefillRequestRow = {
  received_qty: number;
  committed_qty: number;
  id: string;
  branch_id: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  status: string;
};

type DerivedStatusKey = keyof typeof stageLabels;
type StatusDisplay = {
  key: DerivedStatusKey;
  label: string;
  color: string;
  icon: ElementType;
};

const db = supabase as unknown as SupabaseClient;

const ALLOWED_BILL_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const MAX_BILL_BYTES = 8 * 1024 * 1024;

const STOCK_RELATED_QUERY_KEYS = [
  "purchase_orders",
  "purchase_bills",
  "purchase_requests",
  "purchase_requests_all",
  "low_stock_materials",
  "raw_material_stock_bom",
  "pending_receipts",
  "raw_material_stock",
  "raw_material_stock_summary",
  "raw_inventory",
  "inventory_logs",
  "stock_history",
  "material_requirements",
  "workflow_stats",
  "raw_material_receipts",
  "stock_entries",
  "activity_logs",
  "whatsapp_queue",
];

const deriveOrderStatus = (po: PurchaseOrderRow, bill?: PurchaseBillRow): StatusDisplay => {
  const key = purchaseStage(po, !!bill);
  const icon = {
    cancelled: XCircle,
    stock_updated: PackageCheck,
    draft: FileText,
    in_progress: Clock,
    partial: Clock,
    ready_for_stock: Package,
    awaiting_bill: FileText,
  }[key];
  const color =
    key === "cancelled"
      ? "bg-red-500/10 text-red-500"
      : key === "stock_updated"
        ? "bg-green-500/10 text-green-600"
        : key === "awaiting_bill" || key === "draft"
          ? "bg-amber-500/10 text-amber-600"
          : "bg-blue-500/10 text-blue-500";
  return { key, label: stageLabels[key], icon, color };
};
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

export default function PurchaseOrders() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { branchId } = useBranch();
  const { role } = useRole();
  const isPurchaseOrManager = role?.role === "purchase" || role?.role === "manager";

  const uploadOrderBillFn = useServerFn(uploadPurchaseOrderBillServer);
  const getBillUrlFn = useServerFn(getSupplierBillDocumentUrlServer);

  const [createOpen, setCreateOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchText, setSearchText] = useState<string>("");
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  // Create form
  const [editingOrder, setEditingOrder] = useState<PurchaseOrderRow | null>(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>("");
  const [poNumber, setPoNumber] = useState<string>("");
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState<string>("");
  const [materialRows, setMaterialRows] = useState<MaterialRowDraft[]>([
    { key: "row-initial", rawMaterialId: "", quantity: "" },
  ]);
  const rowKeyRef = useRef(0);

  // Detail bill form
  const [billNumber, setBillNumber] = useState<string>("");
  const [billDate, setBillDate] = useState<string>(todayISO());
  const [billAmount, setBillAmount] = useState<string>("");
  const [billFile, setBillFile] = useState<File | null>(null);
  const billFileRef = useRef<HTMLInputElement | null>(null);
  const [openingBillId, setOpeningBillId] = useState<string | null>(null);
  const [linked, setLinked] = useState<PrefillRequestRow | null>(null);
  const [received, setReceived] = useState<Record<string, string>>({});
  const [posting, setPosting] = useState<ReturnType<typeof receiptLines>>([]);
  const confirmStock = posting.length > 0;
  const resetReceipt = () => {
    setPosting([]);
    setReceived({});
  };
  const [confirmCancel, setConfirmCancel] = useState(false);
  const stockPostingRef = useRef(false);

  const newMaterialRow = useCallback((rawMaterialId = "", quantity = ""): MaterialRowDraft => {
    rowKeyRef.current += 1;
    return {
      key: `row-${Date.now()}-${rowKeyRef.current}`,
      rawMaterialId,
      quantity,
    };
  }, []);

  const resetBillForm = () => {
    setBillNumber("");
    setBillDate(todayISO());
    setBillAmount("");
    setBillFile(null);
    if (billFileRef.current) billFileRef.current.value = "";
  };

  const resetCreateForm = useCallback(() => {
    setEditingOrder(null);
    setLinked(null);
    setSelectedSupplierId("");
    setPoNumber("");
    setExpectedDeliveryDate("");
    setMaterialRows([newMaterialRow()]);
  }, [newMaterialRow]);

  useEffect(() => {
    setCreateOpen(false);
    setSelectedOrderId(null);
    resetCreateForm();
    resetReceipt();
    resetBillForm();
  }, [branchId, resetCreateForm]);

  const invalidateQueries = (keys: string[]) => {
    keys.forEach((key) => {
      qc.invalidateQueries({ queryKey: [key] });
    });
  };

  const { ordersQuery, orders, billsQuery, orderBillByPo } = usePurchaseOrders(branchId);
  const stockQuery = useQuery({
    queryKey: ["raw_material_stock", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("raw_material_stock")
        .select("raw_material_id, quantity")
        .eq("branch_id", branchId!);
      if (error) throw error;
      return (data ?? []) as StockRow[];
    },
  });

  const stockByMaterial = useMemo(() => {
    const map = new Map<string, number>();
    (stockQuery.data ?? []).forEach((row) => {
      map.set(row.raw_material_id, (map.get(row.raw_material_id) ?? 0) + Number(row.quantity ?? 0));
    });
    return map;
  }, [stockQuery.data]);

  const { data: rawMaterialsData = [] } = useRawMaterials();
  const rawMaterials = useMemo(() => rawMaterialsData ?? [], [rawMaterialsData]);

  const suppliersQuery = useQuery({
    queryKey: ["suppliers", "active"],
    enabled: createOpen && !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("suppliers")
        .select("*")
        .eq("status", "active")
        .order("name");
      if (error) throw error;
      return (data ?? []) as Supplier[];
    },
  });

  const suppliers = suppliersQuery.data ?? [];

  // Preserve the Purchase Request -> Create PO deep link (`?pr=<id>`).
  const prefillPrId = new URLSearchParams(location.search.replace(/^\?/, "")).get("pr");
  const prefillPrQuery = useQuery({
    queryKey: ["purchase_requests", "po-prefill", prefillPrId, branchId],
    enabled: !!prefillPrId && !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("purchase_requests")
        .select("*,orders:purchase_orders(status,quantity,received_qty)")
        .eq("id", prefillPrId!)
        .eq("branch_id", branchId!)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as PrefillRequestRow | null;
    },
  });
  const prefillAppliedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!prefillPrId) {
      prefillAppliedRef.current = null;
      return;
    }
    if (!isPurchaseOrManager || prefillAppliedRef.current === prefillPrId) return;
    if (!branchId || prefillPrQuery.isLoading) return;

    prefillAppliedRef.current = prefillPrId;
    const pr = prefillPrQuery.data;
    if (!pr) {
      toast.error("Purchase request could not be found in the active branch.");
      navigate("/purchase-orders", { replace: true });
      return;
    }

    if (pr.committed_qty == null) {
      toast.error("Linking a purchase request requires the purchase database update.");
      navigate("/purchase-orders", { replace: true });
      return;
    }
    const remaining = availableToOrder(pr);
    if (!remaining || !["pending", "approved", "purchased"].includes(pr.status)) {
      toast.error("No uncommitted quantity remains for this request.");
      navigate("/purchase-orders", { replace: true });
      return;
    }
    resetCreateForm();
    setLinked(pr);
    setMaterialRows([newMaterialRow(pr.raw_material_id, String(remaining))]);
    setCreateOpen(true);
    navigate("/purchase-orders", { replace: true });
  }, [
    isPurchaseOrManager,
    newMaterialRow,
    resetCreateForm,
    prefillPrId,
    branchId,
    prefillPrQuery.isLoading,
    prefillPrQuery.data,
    navigate,
  ]);

  const selectedOrder = useMemo(
    () => orders.find((po) => po.id === selectedOrderId) ?? null,
    [orders, selectedOrderId],
  );
  const selectedOrderBill = selectedOrder ? orderBillByPo.get(selectedOrder.id) : undefined;

  const openDetailDialog = (po: PurchaseOrderRow) => {
    if (po.raw_material_id) {
      navigate(`/purchase-orders/${po.id}`);
      return;
    }
    resetBillForm();
    resetReceipt();
    setConfirmCancel(false);
    setSelectedOrderId(po.id);
  };

  const focusId = new URLSearchParams(location.search).get("po");
  useEffect(() => {
    if (!focusId || !ordersQuery.isSuccess || !billsQuery.isSuccess) return;
    const order = orders.find((row) => row.id === focusId);
    if (order?.raw_material_id) {
      navigate("/purchase-orders/" + order.id, { replace: true });
      return;
    }
    if (order) {
      resetReceipt();
      resetBillForm();
      setConfirmCancel(false);
      setSelectedOrderId(order.id);
    } else toast.error("Order unavailable in this branch.");
    navigate("/purchase-orders", { replace: true });
  }, [focusId, orders, ordersQuery.isSuccess, billsQuery.isSuccess, navigate]);
  const handleDetailOpenChange = (open: boolean) => {
    if (!open) {
      setSelectedOrderId(null);
      resetBillForm();
      resetReceipt();
      setConfirmCancel(false);
    }
  };

  const openCreateDialog = () => {
    if (!branchId) {
      toast.error("Select a branch before creating a purchase order.");
      return;
    }
    resetCreateForm();
    setCreateOpen(true);
  };

  const createPoMutation = useMutation({
    mutationFn: async () => {
      if (!branchId) throw new Error("No active branch selected.");
      if (!selectedSupplierId) throw new Error("Select one supplier for this purchase order.");
      if (materialRows.length === 0) {
        throw new Error("Add at least one raw material to the purchase order.");
      }

      const seen = new Set<string>();
      const items = materialRows.map((row) => {
        if (!row.rawMaterialId) {
          throw new Error("Select a raw material for every row.");
        }
        if (seen.has(row.rawMaterialId)) {
          throw new Error("The same raw material cannot be added twice.");
        }
        seen.add(row.rawMaterialId);
        const quantityText = row.quantity.trim();
        if (!/^[0-9]+$/.test(quantityText)) {
          throw new Error("Quantity must be a whole number greater than 0 for every material.");
        }
        const quantity = Number(quantityText);
        if (!Number.isSafeInteger(quantity) || quantity <= 0) {
          throw new Error("Quantity must be a whole number greater than 0 for every material.");
        }
        return { raw_material_id: row.rawMaterialId, quantity };
      });

      if (expectedDeliveryDate && expectedDeliveryDate < todayISO()) {
        throw new Error("Expected delivery date cannot be in the past.");
      }

      if (
        linked &&
        (branchId !== linked.branch_id ||
          items[0].raw_material_id !== linked.raw_material_id ||
          items[0].quantity > availableToOrder(linked))
      )
        throw new Error("Check the requested material and outstanding balance.");
      const params = {
        p_idempotency_key: crypto.randomUUID(),
        p_branch_id: branchId,
        p_supplier_id: selectedSupplierId,
        p_items: items,
        p_expected_delivery_date: expectedDeliveryDate || null,
        p_po_number: poNumber.trim() || null,
      };
      if (editingOrder) {
        const { error } = await db.rpc("update_purchase_order", {
          p_po_id: editingOrder.id,
          p_branch_id: branchId,
          p_supplier_id: selectedSupplierId,
          p_expected_delivery_date: expectedDeliveryDate || null,
          p_items: getOrderItems(editingOrder).map((item, index) => ({
            item_id: item.id,
            ...items[index],
          })),
        });
        if (error) throw error;
        return { edited: true } as const;
      }
      const { data, error } = linked
        ? await db.rpc("create_requested_purchase_order", {
            ...params,
            p_request_id: linked.id,
          })
        : await db.rpc("create_purchase_order_with_items", params);
      if (error) throw error;

      const result = (data ?? {}) as CreateOrderResult;
      const supplier = suppliers.find((item) => item.id === selectedSupplierId);
      const itemsForMessage = items.map((item) => {
        const material = rawMaterials.find((rm) => rm.id === item.raw_material_id);
        return {
          name: material?.name ?? "Unknown Material",
          quantity: item.quantity,
          unit: material?.unit ?? "pcs",
        };
      });
      return {
        result,
        supplier,
        itemsForMessage,
      };
    },
    onSuccess: async (saved) => {
      if ("edited" in saved) {
        invalidateQueries(["purchase_orders", "purchase_requests", "activity_logs"]);
        setCreateOpen(false);
        resetCreateForm();
        toast.success("Purchase order updated.");
        return;
      }
      const { result, supplier, itemsForMessage } = saved;
      const poId = result.po_id;
      const createdPoNumber = result.po_number ?? "Unknown";
      const supplierName = supplier?.name ?? "Unknown Supplier";

      try {
        await db.rpc("create_notification", {
          p_branch_id: branchId,
          p_type: "purchase_order",
          p_title: "New Purchase Order",
          p_message: `PO ${createdPoNumber} created with ${itemsForMessage.length} material(s) - Supplier: ${supplierName}`,
          p_reference_id: poId ?? null,
          p_target_role: "purchase",
          p_priority: "INFO",
          p_module: "purchase",
        });

        await db.rpc("create_notification", {
          p_branch_id: branchId,
          p_type: "purchase_order",
          p_title: "New Purchase Order Created",
          p_message: `PO ${createdPoNumber} created with ${itemsForMessage.length} material(s) - Supplier: ${supplierName}.`,
          p_reference_id: poId ?? null,
          p_target_role: "accounts",
          p_priority: "INFO",
          p_module: "purchase",
        });

      } catch (error) {
        console.error("PO post-creation notification error:", error);
      }

      toast.success(
        `Purchase Order ${createdPoNumber} created with ${itemsForMessage.length} material(s). Upload the supplier bill to update stock.`,
      );
      invalidateQueries([
        "purchase_orders",
        "purchase_requests",
        "purchase_requests_all",
        "whatsapp_queue",
      ]);
      setCreateOpen(false);
      resetCreateForm();
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to create purchase order")),
  });

  const billUploadMutation = useMutation({
    mutationFn: async (poId: string) => {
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
      return uploadOrderBillFn({
        data: {
          poId,
          supplierBillNumber,
          billDate,
          billAmount: amount,
          fileName: billFile.name,
          mimeType: mime,
          contentBase64,
        },
      });
    },
    onSuccess: () => {
      toast.success("Supplier bill uploaded. Enter the quantities physically received.");
      resetBillForm();
      invalidateQueries(["purchase_orders", "purchase_bills", "activity_logs"]);
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to upload the supplier bill.")),
  });

  const stockMutation = useMutation({
    mutationFn: async ({ poId }: { poId: string }) => {
      const params = stockPostingParams(poId, selectedOrderItems, posting);
      const { data, error } = await db.rpc("update_multi_item_purchase_order_stock", params);
      if (error) throw error;
      return { ...(data as StockUpdateResult), complete: !("p_lines" in params) || data?.complete };
    },
    onMutate: () => {
      stockPostingRef.current = true;
    },
    onSuccess: (data) => {
      if (data.already_posted) {
        toast.info(
          "Stock was already updated for this purchase order. No duplicate stock was added.",
        );
      } else {
        toast.success(
          data.complete
            ? "All materials received. Stock updated."
            : "Partial receipt posted. Remaining quantities are still open.",
        );
      }
      resetReceipt();
      invalidateQueries(STOCK_RELATED_QUERY_KEYS);
    },
    onError: (error: unknown) => {
      resetReceipt();
      invalidateQueries(STOCK_RELATED_QUERY_KEYS);
      toast.error(errorMessage(error, "Check posted quantities before retrying."));
    },
    onSettled: () => {
      stockPostingRef.current = false;
    },
  });

  const voidBill = useMutation({
    mutationFn: async (poId: string) => {
      const { error } = await db.rpc("void_cancelled_purchase_bill", { p_po_id: poId });
      if (error) throw error;
    },
    onSuccess: () => {
      invalidateQueries(["purchase_bills", "activity_logs"]);
      toast.success("Draft bill voided. Its document remains available.");
    },
    onError: (e: unknown) => toast.error(errorMessage(e, "Unable to void bill")),
  });
  const cancelMutation = useMutation({
    mutationFn: async ({ poId }: { poId: string }) => {
      const { data, error } = await db.rpc("cancel_multi_item_purchase_order", {
        p_po_id: poId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Purchase order cancelled.");
      setConfirmCancel(false);
      resetReceipt();
      invalidateQueries(STOCK_RELATED_QUERY_KEYS);
    },
    onError: (error: unknown) =>
      toast.error(errorMessage(error, "Failed to cancel purchase order.")),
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

  const orderStatusMap = useMemo(() => {
    const map = new Map<string, StatusDisplay>();
    orders.forEach((po) => {
      map.set(po.id, deriveOrderStatus(po, orderBillByPo.get(po.id)));
    });
    return map;
  }, [orders, orderBillByPo]);

  const stats = useMemo(() => {
    const counts = {
      total: orders.length,
      awaiting_bill: 0,
      ready_for_stock: 0,
      partial: 0,
      stock_updated: 0,
      cancelled: 0,
    };
    orders.forEach((po) => {
      const key = orderStatusMap.get(po.id)?.key;
      if (key === "awaiting_bill") counts.awaiting_bill += 1;
      else if (key === "partial") counts.partial += 1;
      else if (key === "ready_for_stock") counts.ready_for_stock += 1;
      else if (key === "stock_updated") counts.stock_updated += 1;
      else if (key === "cancelled") counts.cancelled += 1;
    });
    return counts;
  }, [orders, orderStatusMap]);

  const filteredOrders = useMemo(() => {
    const needle = searchText.trim().toLowerCase();
    return orders.filter((po) => {
      const statusKey = orderStatusMap.get(po.id)?.key;
      if (statusFilter !== "all" && statusKey !== statusFilter) return false;
      if (!needle) return true;
      const items = getOrderItems(po);
      const haystack = [
        po.po_number,
        po.supplier?.name,
        po.raw_material?.name,
        po.notes,
        ...items.map((item) => item.raw_material?.name),
        orderBillByPo.get(po.id)?.supplier_invoice_number,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [orders, statusFilter, searchText, orderStatusMap, orderBillByPo]);

  const addMaterialRow = () => {
    setMaterialRows((rows) => [...rows, newMaterialRow()]);
  };

  const updateMaterialRow = (key: string, patch: Partial<MaterialRowDraft>) => {
    setMaterialRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const removeMaterialRow = (key: string) => {
    setMaterialRows((rows) => (rows.length <= 1 ? rows : rows.filter((row) => row.key !== key)));
  };

  const selectedOrderItems = selectedOrder ? getOrderItems(selectedOrder) : [];
  const history = useQuery({
    queryKey: ["inventory_logs", "item-receipts", branchId, selectedOrderId],
    enabled: !!selectedOrderId && !!branchId,
    queryFn: async () => {
      const { data, error } = await db
        .from("inventory_logs")
        .select("id,created_at,purchase_order_item_id,quantity_change")
        .eq("branch_id", branchId!)
        .eq("purchase_order_id", selectedOrderId!)
        .eq("change_type", "PURCHASE_RECEIPT")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
  const selectedOrderStatus = selectedOrder
    ? (orderStatusMap.get(selectedOrder.id) ?? deriveOrderStatus(selectedOrder, selectedOrderBill))
    : null;
  const OrderStatusIcon = selectedOrderStatus?.icon ?? FileText;
  const detailIsLegacy = Boolean(selectedOrder?.raw_material_id);
  const detailIsPosted =
    Boolean(selectedOrder?.stock_posted_at) || selectedOrder?.status === "fully_received";
  const detailIsCancelled = selectedOrder?.status === "cancelled";
  const detailCanManage =
    Boolean(selectedOrder) &&
    !detailIsLegacy &&
    isPurchaseOrManager &&
    !detailIsCancelled &&
    !detailIsPosted;

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
            <FileText className="h-5 w-5" />
          </div>
          <div>
            <PageTitle>
              Purchase <span className="text-gradient">Orders</span>
            </PageTitle>
            <p className="text-sm text-muted-foreground">
              One supplier and one bill per order. Record each delivery as it arrives.
            </p>
          </div>
        </div>
        {isPurchaseOrManager && (
          <Button onClick={openCreateDialog} disabled={!branchId}>
            <Plus className="h-4 w-4" />
            Create Purchase Order
          </Button>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mb-6">
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-primary/10 grid place-items-center">
              <Package className="h-4 w-4 text-primary" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.total}</p>
              <p className="text-xs text-muted-foreground">Total POs</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-yellow-500/10 grid place-items-center">
              <FileText className="h-4 w-4 text-yellow-700" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.awaiting_bill}</p>
              <p className="text-xs text-muted-foreground">Draft / Awaiting Bill</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-blue-500/10 grid place-items-center">
              <Clock className="h-4 w-4 text-blue-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.ready_for_stock}</p>
              <p className="text-xs text-muted-foreground">Ready for Stock</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass flex items-center gap-3">
          <Package className="size-5 text-amber-500" />
          <div>
            <p className="text-2xl font-bold">{stats.partial}</p>
            <p className="text-xs text-muted-foreground">Partially Received</p>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-green-500/10 grid place-items-center">
              <PackageCheck className="h-4 w-4 text-green-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.stock_updated}</p>
              <p className="text-xs text-muted-foreground">Stock Updated</p>
            </div>
          </div>
        </Card>
        <Card className="p-4 glass">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-red-500/10 grid place-items-center">
              <XCircle className="h-4 w-4 text-red-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{stats.cancelled}</p>
              <p className="text-xs text-muted-foreground">Cancelled</p>
            </div>
          </div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="p-4 mb-6">
        <div className="flex flex-col md:flex-row md:items-center gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search PO number, material, supplier or bill no."
              className="pl-9"
            />
          </div>
          <div className="w-full md:w-64">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="awaiting_bill">Draft / Awaiting Bill</SelectItem>
                <SelectItem value="ready_for_stock">Ready for Stock</SelectItem>
                <SelectItem value="stock_updated">Stock Updated</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
                <SelectItem value="draft">Draft (Legacy)</SelectItem>
                <SelectItem value="in_progress">In Progress (Legacy)</SelectItem>
                <SelectItem value="partial">Partially Received</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="text-sm text-muted-foreground md:ml-auto">
            {filteredOrders.length} order(s)
          </div>
        </div>
      </Card>

      {/* Orders Table */}
      <Card className="p-5">
        {ordersQuery.isLoading || billsQuery.isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : ordersQuery.error || billsQuery.error ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            Could not load purchase orders.{" "}
            {errorMessage(ordersQuery.error ?? billsQuery.error, "Please try again.")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>PO Number</TableHead>
                  <TableHead>Materials</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead className="text-right">Total Qty</TableHead>
                  <TableHead>Supplier Bill</TableHead>
                  <TableHead className="text-right">Total Amount</TableHead>
                  <TableHead>Expected Delivery</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredOrders.map((po) => {
                  const statusDisplay =
                    orderStatusMap.get(po.id) ?? deriveOrderStatus(po, orderBillByPo.get(po.id));
                  const StatusIcon = statusDisplay.icon;
                  const items = getOrderItems(po);
                  const bill = orderBillByPo.get(po.id);
                  const isLegacy = Boolean(po.raw_material_id);
                  const materialNames = items
                    .map((item) => item.raw_material?.name ?? "Unknown")
                    .filter(Boolean);
                  const materialsLabel =
                    materialNames.length <= 2
                      ? materialNames.join(", ") || "No materials"
                      : `${materialNames.slice(0, 2).join(", ")} +${materialNames.length - 2} more`;

                  return (
                    <TableRow
                      key={po.id}
                      className="cursor-pointer"
                      onClick={() => openDetailDialog(po)}
                    >
                      <TableCell className="font-mono text-sm font-semibold">
                        <button
                          type="button"
                          className="text-primary hover:underline"
                          onClick={(event) => {
                            event.stopPropagation();
                            openDetailDialog(po);
                          }}
                        >
                          {po.po_number}
                        </button>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-sm">{materialsLabel}</div>
                        <div className="text-xs text-muted-foreground">
                          {items.length} material{items.length === 1 ? "" : "s"}
                        </div>
                      </TableCell>
                      <TableCell>{po.supplier?.name ?? "-"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {quantitySummary(items)}
                      </TableCell>
                      <TableCell>
                        {isLegacy ? (
                          <span className="text-xs text-muted-foreground">Legacy PO</span>
                        ) : bill ? (
                          <div>
                            <div className="text-sm font-medium">
                              {bill.voided_at ? "Voided · " : ""}
                              {bill.supplier_invoice_number ?? "Bill recorded"}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {formatDate(bill.supplier_invoice_date)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-yellow-700">Not uploaded</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrency(Number(bill?.invoice_amount ?? po.total_amount ?? 0))}
                      </TableCell>
                      <TableCell className="text-sm">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <CalendarDays className="h-3.5 w-3.5" />
                          {formatDate(po.expected_delivery_date)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={statusDisplay.color}>
                          <StatusIcon className="h-3 w-3 mr-1" />
                          {statusDisplay.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={(event) => {
                            event.stopPropagation();
                            openDetailDialog(po);
                          }}
                        >
                          <Eye className="h-3 w-3" />
                          {isLegacy || !isPurchaseOrManager ? "View" : "Manage"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {filteredOrders.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-10 text-muted-foreground">
                      {orders.length === 0
                        ? "No purchase orders yet. Create one with one or more raw materials."
                        : "No purchase orders match the selected filters."}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {/* Create PO Dialog */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) resetCreateForm();
        }}
      >
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingOrder ? "Edit Purchase Order" : "Create Purchase Order"}</DialogTitle>
            {linked && (
              <p className="text-sm text-muted-foreground">
                First material linked to request {linked.id.slice(0, 8)} · Up to{" "}
                {availableToOrder(linked)} {linked.unit} available to order.
              </p>
            )}
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 py-2">
            <div className="md:col-span-2">
              <Label className="mb-1.5 block">Supplier *</Label>
              <Select value={selectedSupplierId} onValueChange={setSelectedSupplierId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select one supplier for this order" />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.map((supplier) => (
                    <SelectItem key={supplier.id} value={supplier.id}>
                      {supplier.name}
                      {supplier.contact_person ? ` (${supplier.contact_person})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {suppliersQuery.isLoading ? (
                <p className="text-xs text-muted-foreground mt-1">Loading suppliers...</p>
              ) : suppliers.length === 0 ? (
                <p className="text-xs text-muted-foreground mt-1">
                  No active suppliers.{" "}
                  {role?.role === "purchase" ? (
                    <a href="/suppliers" className="text-primary underline">
                      Create one
                    </a>
                  ) : (
                    "Ask Purchase to add a supplier."
                  )}
                </p>
              ) : null}
            </div>

            <div>
              <Label className="mb-1.5 block">PO Number (optional)</Label>
              <Input
                value={poNumber}
                disabled={!!editingOrder}
                onChange={(event) => setPoNumber(event.target.value)}
                placeholder="Auto-generated if left blank"
                maxLength={64}
              />
            </div>

            <div>
              <Label className="mb-1.5 block">Expected Delivery Date (optional)</Label>
              <Input
                type="date"
                min={todayISO()}
                value={expectedDeliveryDate}
                onChange={(event) => setExpectedDeliveryDate(event.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-2">
                <Label>Raw Materials *</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addMaterialRow}
                  disabled={
                    !!editingOrder || rawMaterials.length === 0 || materialRows.length >= rawMaterials.length
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Material
                </Button>
              </div>
              {rawMaterials.length === 0 ? (
                <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
                  No raw materials found. Add raw materials before creating a purchase order.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="hidden sm:grid grid-cols-12 gap-2 px-1 text-xs font-medium text-muted-foreground">
                    <div className="col-span-6">Raw Material</div>
                    <div className="col-span-3">Quantity</div>
                    <div className="col-span-2">Unit</div>
                    <div className="col-span-1" />
                  </div>
                  {materialRows.map((row) => {
                    const selectedElsewhere = new Set(
                      materialRows
                        .filter((other) => other.key !== row.key && other.rawMaterialId)
                        .map((other) => other.rawMaterialId),
                    );
                    const selectedMaterial = rawMaterials.find(
                      (material) => material.id === row.rawMaterialId,
                    );
                    const availableMaterials = rawMaterials.filter(
                      (material) => !selectedElsewhere.has(material.id),
                    );
                    return (
                      <div key={row.key} className="grid grid-cols-12 gap-2 items-start">
                        <div className="col-span-12 sm:col-span-6">
                          <Select
                            disabled={!!editingOrder || (!!linked && row === materialRows[0])}
                            value={row.rawMaterialId}
                            onValueChange={(value) =>
                              updateMaterialRow(row.key, { rawMaterialId: value })
                            }
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select raw material" />
                            </SelectTrigger>
                            <SelectContent>
                              {availableMaterials.map((material) => (
                                <SelectItem key={material.id} value={material.id}>
                                  {material.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="col-span-7 sm:col-span-3">
                          <Input
                            type="number"
                            min={1}
                            step={1}
                            max={
                              linked && row === materialRows[0]
                                ? availableToOrder(linked)
                                : undefined
                            }
                            value={row.quantity}
                            onChange={(event) =>
                              updateMaterialRow(row.key, { quantity: event.target.value })
                            }
                            placeholder="Qty"
                          />
                        </div>
                        <div className="col-span-3 sm:col-span-2 flex h-10 items-center text-sm text-muted-foreground">
                          {selectedMaterial?.unit ?? "-"}
                        </div>
                        <div className="col-span-2 sm:col-span-1 flex justify-end">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => removeMaterialRow(row.key)}
                            disabled={
                              !!editingOrder || materialRows.length <= 1 || (!!linked && row === materialRows[0])
                            }
                            aria-label="Remove material"
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-2">
                {materialRows.length} material row(s). One supplier bill will cover all materials in
                this order.
              </p>
            </div>

            <div className="md:col-span-2 rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
              The order starts as <span className="font-medium">Draft / Awaiting Bill</span>. Open
              it after creation to upload the supplier bill, enter delivered quantities and select{" "}
              <span className="font-medium">Review receipt</span>.
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setCreateOpen(false);
                resetCreateForm();
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={() => createPoMutation.mutate()}
              disabled={
                !selectedSupplierId ||
                materialRows.length === 0 ||
                materialRows.some(
                  (row) =>
                    !row.rawMaterialId ||
                    !/^[0-9]+$/.test(row.quantity.trim()) ||
                    Number(row.quantity) <= 0,
                ) ||
                createPoMutation.isPending
              }
            >
              {createPoMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {editingOrder ? "Save Changes" : "Create Purchase Order"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Multi-item Order Detail Dialog */}
      <Dialog open={!!selectedOrderId && !!selectedOrder} onOpenChange={handleDetailOpenChange}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
          {selectedOrder && selectedOrderStatus && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
                  <DialogTitle className="flex items-center gap-2">
                    <span className="font-mono">{selectedOrder.po_number}</span>
                    <Badge variant="outline" className={selectedOrderStatus.color}>
                      <OrderStatusIcon className="h-3 w-3 mr-1" />
                      {selectedOrderStatus.label}
                    </Badge>
                  </DialogTitle>
                  {detailCanManage && selectedOrder.status === "draft" && !selectedOrderBill && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        handleDetailOpenChange(false);
                        resetCreateForm();
                        setEditingOrder(selectedOrder);
                        setSelectedSupplierId(selectedOrder.supplier_id);
                        setPoNumber(selectedOrder.po_number);
                        setExpectedDeliveryDate(selectedOrder.expected_delivery_date ?? "");
                        setMaterialRows(
                          selectedOrderItems.map((item) =>
                            newMaterialRow(item.raw_material_id, String(item.quantity)),
                          ),
                        );
                        setCreateOpen(true);
                      }}
                    >
                      Edit
                    </Button>
                  )}
                </div>
              </DialogHeader>

              <div className="space-y-5 py-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-lg border bg-secondary/20 p-3 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Supplier</p>
                    <p className="font-medium">{selectedOrder.supplier?.name ?? "-"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Expected Delivery</p>
                    <p className="font-medium">
                      {formatDate(selectedOrder.expected_delivery_date)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Created</p>
                    <p className="font-medium">{formatDate(selectedOrder.created_at)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Total Quantity</p>
                    <p className="font-medium">
                      {quantitySummary(selectedOrderItems)} across {selectedOrderItems.length}{" "}
                      material(s)
                    </p>
                  </div>
                  {selectedOrder.notes && (
                    <div className="sm:col-span-2 lg:col-span-4">
                      <p className="text-xs text-muted-foreground">Notes</p>
                      <p className="text-sm">{selectedOrder.notes}</p>
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-sm font-semibold mb-2">Materials</h3>
                  <div className="overflow-x-auto rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Raw Material</TableHead>
                          <TableHead className="text-right">Ordered Quantity</TableHead>
                          <TableHead>Unit</TableHead>
                          <TableHead className="text-right">Current Stock</TableHead>
                          <TableHead>Received</TableHead>
                          <TableHead>Stock Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {selectedOrderItems.map((item) => {
                          const material = rawMaterials.find(
                            (rm) => rm.id === item.raw_material_id,
                          );
                          const unit =
                            item.unit ?? material?.unit ?? item.raw_material?.unit ?? "pcs";
                          const currentStock = stockByMaterial.get(item.raw_material_id) ?? 0;
                          return (
                            <TableRow key={item.id}>
                              <TableCell className="font-medium">
                                {item.raw_material?.name ?? material?.name ?? "Unknown Material"}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {item.quantity}
                              </TableCell>
                              <TableCell>{unit}</TableCell>
                              <TableCell className="text-right tabular-nums">
                                {currentStock} {unit}
                              </TableCell>
                              <TableCell>
                                {item.received_qty ?? 0} / {item.quantity}
                                {item.purchase_request_id && (
                                  <div className="text-xs text-muted-foreground">
                                    PR {item.purchase_request_id.slice(0, 8)}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell>
                                {item.stock_posted_at || detailIsPosted ? (
                                  <Badge
                                    variant="outline"
                                    className="bg-green-500/10 text-green-700 border-green-300/40"
                                  >
                                    <CheckCircle2 className="h-3 w-3 mr-1" />
                                    Posted
                                  </Badge>
                                ) : (
                                  <Badge
                                    variant="outline"
                                    className="bg-yellow-500/10 text-yellow-700 border-yellow-300/40"
                                  >
                                    {item.received_qty ? "Partial" : "Pending"}
                                  </Badge>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-semibold mb-2">
                    Supplier Bill (one bill for this order)
                  </h3>
                  {selectedOrderBill?.voided_at ? (
                    <p className="text-sm text-muted-foreground">
                      Voided {formatDateTime(selectedOrderBill.voided_at)}
                    </p>
                  ) : (
                    detailIsCancelled &&
                    isPurchaseOrManager &&
                    selectedOrderBill?.voided_at !== undefined &&
                    selectedOrderBill?.status === "draft" && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={voidBill.isPending}
                        onClick={() => {
                          if (
                            window.confirm(
                              "Void this draft supplier bill? This releases its invoice number and retains the original document.",
                            )
                          )
                            voidBill.mutate(selectedOrder.id);
                        }}
                      >
                        Void draft bill
                      </Button>
                    )
                  )}
                  {selectedOrderBill ? (
                    <div className="rounded-lg border p-3 space-y-2 text-sm">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <p className="text-xs text-muted-foreground">Supplier Bill Number</p>
                          <p className="font-medium">
                            {selectedOrderBill.supplier_invoice_number ?? "-"}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Bill Date</p>
                          <p className="font-medium">
                            {formatDate(selectedOrderBill.supplier_invoice_date)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Bill Amount</p>
                          <p className="font-medium">
                            {formatCurrency(
                              Number(
                                selectedOrderBill.invoice_amount ??
                                  selectedOrderBill.total_amount ??
                                  0,
                              ),
                            )}
                          </p>
                        </div>
                      </div>
                      {selectedOrderBill.notes && (
                        <p className="text-xs text-muted-foreground">
                          Remarks: {selectedOrderBill.notes}
                        </p>
                      )}
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-xs text-muted-foreground">
                          Uploaded {formatDateTime(selectedOrderBill.created_at)}
                        </span>
                        {(selectedOrderBill.invoice_document_url ?? "").trim() ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs"
                            onClick={() => openBillDocument(selectedOrderBill.id)}
                            disabled={openingBillId === selectedOrderBill.id}
                          >
                            {openingBillId === selectedOrderBill.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Eye className="h-3 w-3" />
                            )}
                            View Document
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : detailIsCancelled ? (
                    <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
                      This purchase order was cancelled. No bill is required.
                    </div>
                  ) : detailCanManage ? (
                    <div className="rounded-lg border p-3 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <Label className="mb-1.5 block">Supplier Bill Number *</Label>
                          <Input
                            value={billNumber}
                            onChange={(event) => setBillNumber(event.target.value)}
                            placeholder="Bill / invoice number"
                            maxLength={120}
                          />
                        </div>
                        <div>
                          <Label className="mb-1.5 block">Bill Date *</Label>
                          <Input
                            type="date"
                            value={billDate}
                            onChange={(event) => setBillDate(event.target.value)}
                          />
                        </div>
                        <div>
                          <Label className="mb-1.5 block">Bill Amount *</Label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={billAmount}
                            onChange={(event) => setBillAmount(event.target.value)}
                            placeholder="0.00"
                          />
                        </div>
                        <div>
                          <Label className="mb-1.5 block">Bill Document *</Label>
                          <Input
                            ref={billFileRef}
                            type="file"
                            accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                            onChange={(event) => setBillFile(event.target.files?.[0] ?? null)}
                          />
                          <p className="text-xs text-muted-foreground mt-1">
                            PDF, JPG, PNG or WEBP, max 8 MB.
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                          Uploading a bill does not change stock. You can update stock after the
                          bill is saved.
                        </p>
                        <Button
                          size="sm"
                          onClick={() => billUploadMutation.mutate(selectedOrder.id)}
                          disabled={
                            billUploadMutation.isPending ||
                            !billNumber.trim() ||
                            !billDate ||
                            !billAmount ||
                            !billFile
                          }
                        >
                          {billUploadMutation.isPending ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Upload className="h-4 w-4" />
                          )}
                          Upload Bill
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
                      No supplier bill uploaded for this order.
                    </div>
                  )}
                </div>

                {!detailIsLegacy && (
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold">Stock Update</h3>
                    {history.isError && <p role="alert">Receipt history could not load.</p>}
                    {!!history.data?.length && (
                      <details className="rounded-lg border p-3 text-sm">
                        <summary className="cursor-pointer font-medium">
                          Posted quantities ({history.data.length})
                        </summary>
                        {history.data.map((row) => {
                          const item = selectedOrderItems.find(
                            (i) => i.id === row.purchase_order_item_id,
                          );
                          return (
                            <div
                              className="flex flex-wrap justify-between gap-2 border-t py-2"
                              key={row.id}
                            >
                              <span>
                                {item?.raw_material?.name} · +{row.quantity_change} {item?.unit}
                              </span>
                              <span>{formatDateTime(row.created_at)}</span>
                            </div>
                          );
                        })}
                      </details>
                    )}
                    {detailIsPosted ? (
                      <div className="flex items-start gap-2 rounded-lg border border-green-300/50 bg-green-500/5 p-3 text-sm text-green-800">
                        <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                        <div>
                          <p className="font-medium">
                            Stock updated for all {selectedOrderItems.length} material(s).
                          </p>
                          <p className="text-xs text-muted-foreground">
                            Posted {formatDateTime(selectedOrder.stock_posted_at)}. Repeating this
                            action will not add stock again.
                          </p>
                        </div>
                      </div>
                    ) : detailIsCancelled ? (
                      <div className="flex items-start gap-2 rounded-lg border border-red-300/40 bg-red-500/5 p-3 text-sm text-red-700">
                        <XCircle className="h-4 w-4 mt-0.5 shrink-0" />
                        <p>This purchase order is cancelled and cannot update stock.</p>
                      </div>
                    ) : !isPurchaseOrManager ? (
                      <div className="text-sm text-muted-foreground">
                        Only Purchase or Manager users can update stock.
                      </div>
                    ) : !selectedOrderBill ? (
                      <div className="flex items-start gap-2 rounded-lg border border-yellow-300/50 bg-yellow-500/5 p-3 text-sm text-yellow-800">
                        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                        <p>Upload the supplier bill for this order to unlock Update Stock.</p>
                      </div>
                    ) : confirmStock ? (
                      <div className="space-y-3 rounded-lg border border-amber-500/40 p-4">
                        <p className="font-medium">
                          Confirm delivery for {selectedOrder.po_number}
                        </p>
                        {posting.map((line) => {
                          const item = selectedOrderItems.find((i) => i.id === line.item_id);
                          return (
                            <p key={line.item_id} className="text-sm">
                              {item?.raw_material?.name} · +{line.quantity} {item?.unit}
                            </p>
                          );
                        })}
                        <p className="text-xs text-muted-foreground">
                          Only these quantities will be added. Posted stock cannot be cancelled.
                        </p>
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            disabled={stockMutation.isPending}
                            onClick={() => setPosting([])}
                          >
                            Edit
                          </Button>
                          <Button
                            disabled={stockMutation.isPending}
                            onClick={() => {
                              if (!stockPostingRef.current)
                                stockMutation.mutate({ poId: selectedOrder.id });
                            }}
                          >
                            Confirm Update Stock
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <p className="text-sm text-muted-foreground">
                          {selectedOrderItems.some((item) => item.received_qty == null)
                            ? "Only full deliveries are supported until the database update. Enter the actual quantity for every material."
                            : "Enter only what arrived in this delivery. Leave undelivered lines blank."}
                        </p>
                        {selectedOrderItems
                          .filter((i) => i.quantity > (i.received_qty ?? 0))
                          .map((item) => {
                            const remaining = item.quantity - (item.received_qty ?? 0);
                            return (
                              <label
                                key={item.id}
                                className="flex items-center justify-between gap-3 rounded-lg border p-3"
                              >
                                <span className="text-sm">
                                  {item.raw_material?.name}
                                  <span className="block text-xs text-muted-foreground">
                                    {remaining} {item.unit} remaining
                                  </span>
                                </span>
                                <Input
                                  className="w-28"
                                  type="number"
                                  min="0"
                                  max={remaining}
                                  step="1"
                                  placeholder="0"
                                  value={received[item.id] ?? ""}
                                  onChange={(event) =>
                                    setReceived({ ...received, [item.id]: event.target.value })
                                  }
                                />
                              </label>
                            );
                          })}
                        <Button
                          disabled={
                            stockMutation.isPending || ordersQuery.isFetching || !!ordersQuery.error
                          }
                          onClick={() => {
                            try {
                              const lines = receiptLines(selectedOrderItems, received);
                              stockPostingParams(selectedOrder.id, selectedOrderItems, lines);
                              setConfirmCancel(false);
                              setPosting(lines);
                            } catch (e) {
                              toast.error(errorMessage(e, "Check quantities."));
                            }
                          }}
                        >
                          Review receipt
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {detailCanManage && selectedOrder.status === "draft" && !confirmStock && (
                  <div className="border-t pt-3">
                    {confirmCancel ? (
                      <div className="rounded-lg border border-red-300/40 bg-red-500/5 p-3 space-y-2">
                        <div className="flex items-start gap-2 text-sm text-red-700">
                          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                          <p>
                            Cancel purchase order{" "}
                            <span className="font-mono font-medium">{selectedOrder.po_number}</span>
                            ? Stock will not be updated.
                          </p>
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setConfirmCancel(false)}
                            disabled={cancelMutation.isPending}
                          >
                            Keep Order
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => cancelMutation.mutate({ poId: selectedOrder.id })}
                            disabled={cancelMutation.isPending}
                          >
                            {cancelMutation.isPending && (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            )}
                            Confirm Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                          You can cancel this order before stock is updated.
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-destructive border-destructive/30 hover:text-destructive"
                          onClick={() => {
                            resetReceipt();
                            setConfirmCancel(true);
                          }}
                          disabled={stockMutation.isPending || stockPostingRef.current}
                        >
                          <XCircle className="h-4 w-4" />
                          Cancel Purchase Order
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <DialogFooter>
                <Button variant="outline" onClick={() => handleDetailOpenChange(false)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
