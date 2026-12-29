import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useLocation, useNavigate } from "@/lib/router-shim";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Clock,
  Eye,
  FileText,
  FolderOpen,
  History,
  Info,
  Loader2,
  MoreHorizontal,
  Package,
  PackageCheck,
  PackageOpen,
  Pencil,
  Plus,
  Receipt,
  Save,
  ShieldCheck,
  Trash2,
  Truck,
  Upload,
  Wand2,
} from "lucide-react";

import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { BigfoxDocumentButton } from "@/components/BigfoxDocumentButton";
import { BigfoxDispatchInvoicesTab } from "@/components/BigfoxDispatchInvoicesTab";
import { BigfoxSalesOrderPdfViewer } from "@/components/BigfoxSalesOrderPdfViewer";
import {
  DocPill,
  FullPageLink,
  KpiCard,
  QueryErrorNotice,
  SalesOrderStatusTracker,
} from "@/components/BigfoxOrderWidgets";
import {
  BigfoxSalesOrderOverview,
  type SalesOrderDispatchRecord,
} from "@/components/BigfoxSalesOrderOverview";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

import { useBranch } from "@/hooks/useBranch";
import { useInventory } from "@/hooks/useInventory";
import { useIncomingCustomers, useIncomingSubProducts } from "@/hooks/useIncomingProductionOrders";
import { useProducts } from "@/hooks/useProduction";
import { useRole } from "@/hooks/useRole";
import {
  useBigfoxSalesOrder,
  useBigfoxSalesOrderDocuments,
  useBigfoxSalesOrderInvoiceLinks,
  useBigfoxSalesOrderLines,
  useCancelBigfoxSalesOrder,
  useSetBigfoxSalesOrderPoReference,
  useUpdateBigfoxSalesOrder,
} from "@/hooks/useBigfoxSalesOrders";
import {
  useBigfoxEwayThreshold,
  useBigfoxOrderInvoiceDocuments,
  useBigfoxOrderInvoices,
  useBigfoxOrderReceipts,
  useBigfoxOrderStockMovements,
  useCreateBigfoxInvoice,
  useRegisterBigfoxInvoiceDocument,
  uploadBigfoxInvoicePdf,
} from "@/hooks/useBigfoxInvoices";
import {
  parsedLinesToRpcLines,
  totalsFromRpcLines,
  type BigfoxParsedLine,
} from "@/lib/bigfox-sales-order-pdf";
import { statusClass } from "@/lib/bigfox-sales-order";
import type {
  BigfoxInvoiceDocument,
  BigfoxInvoiceDocumentType,
  BigfoxInvoiceReceipt,
  BigfoxSalesOrderInvoice,
  BigfoxSalesOrderLine,
} from "@/lib/bigfox-sales-order";
import type { IncomingSubProduct } from "@/lib/incoming-po";
import { currentDocument, deliveryClass, deliveryLabel, ewayState } from "@/lib/bigfox-invoice";
import {
  BIGFOX_STATUS_TEXT,
  errorText,
  formatBytes,
  formatDate,
  formatDateTime,
  formatInr,
  formatQty,
  newIdempotencyKey,
  shortId,
  todayIso,
} from "@/lib/bigfox-format";
import {
  buildDispatchNumberMap,
  buildOrderProgressTracker,
  invoiceLineLabel,
  lineDisplayName,
  triplicateStatusMeta,
} from "@/lib/bigfox-order-view";
import { cn } from "@/lib/utils";

type OrderTab = "overview" | "lines" | "dispatch" | "triplicate" | "documents" | "stock";

type EditableLine = {
  key: string;
  productId: string;
  subProductId: string;
  qty: string;
  unitPrice: string;
  taxRate: string;
};

type BigfoxRpcLinePayload = {
  line_no: number;
  product_id: string | null;
  sub_product_id: string | null;
  unmatched_code: string | null;
  unmatched_name: string | null;
  original_requested_qty: number;
  ordered_qty: number;
  unit_price: number;
  tax_rate: number;
  line_subtotal: number;
  line_total: number;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

// Normalization consistent with database normalize_po_number().
const normalizePoNumber = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const cleaned = String(value)
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
  return cleaned ? cleaned : null;
};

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

const parseOrderValue = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100) / 100;
};

const newRowKey = () => `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const emptyEditableLine = (): EditableLine => ({
  key: newRowKey(),
  productId: "",
  subProductId: "",
  qty: "1",
  unitPrice: "0",
  taxRate: "0",
});

function editableRowsToRpcLines(rows: EditableLine[]): {
  lines: BigfoxRpcLinePayload[];
  error: string | null;
} {
  const lines: BigfoxRpcLinePayload[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const productId = row.productId.trim();
    const subProductId = row.subProductId.trim();
    const qty = Math.round(Number(row.qty));
    const unitPrice = Number(row.unitPrice);
    const taxRate = Number(row.taxRate || 0);

    if (!productId) {
      const untouched =
        (!row.qty.trim() || Math.round(Number(row.qty)) === 1) &&
        (!row.unitPrice.trim() || Number(row.unitPrice) === 0);
      if (untouched) continue;
      return { lines: [], error: `Row ${index + 1}: select a product.` };
    }
    if (!Number.isFinite(qty) || qty < 1) {
      return {
        lines: [],
        error: `Row ${index + 1}: quantity must be a whole number of at least 1.`,
      };
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return { lines: [], error: `Row ${index + 1}: rate must be zero or more.` };
    }
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      return { lines: [], error: `Row ${index + 1}: tax % must be between 0 and 100.` };
    }

    const lineSubtotal = round2(qty * unitPrice);
    const lineTotal = round2(lineSubtotal + lineSubtotal * (taxRate / 100));
    lines.push({
      line_no: lines.length + 1,
      product_id: productId,
      sub_product_id: subProductId || null,
      unmatched_code: null,
      unmatched_name: null,
      original_requested_qty: qty,
      ordered_qty: qty,
      unit_price: round2(unitPrice),
      tax_rate: round2(taxRate),
      line_subtotal: lineSubtotal,
      line_total: lineTotal,
    });
  }
  return { lines, error: null };
}

export default function BigfoxSalesOrderDetail() {
  // IMPORTANT: this router version's useParams() requires an options object
  // (`useParams()` with no args reads `opts.from` off undefined and throws
  // "Cannot read properties of undefined (reading 'from')").
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params?.orderId ?? null;
  const navigate = useNavigate();
  const location = useLocation();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();
  const { role, loading: roleLoading } = useRole();

  const orderQuery = useBigfoxSalesOrder(orderId);
  const linesQuery = useBigfoxSalesOrderLines(orderId);
  const docsQuery = useBigfoxSalesOrderDocuments(orderId);
  const invoiceLinksQuery = useBigfoxSalesOrderInvoiceLinks(orderId);
  const invoicesQuery = useBigfoxOrderInvoices(orderId);
  const invoiceDocsQuery = useBigfoxOrderInvoiceDocuments(orderId);
  const receiptsQuery = useBigfoxOrderReceipts(orderId);
  const stockQuery = useBigfoxOrderStockMovements(orderId);
  const thresholdQuery = useBigfoxEwayThreshold();
  const customersBranchId = orderQuery.data?.branch_id ?? authoritativeBranchId;
  const { data: customers = [] } = useIncomingCustomers(customersBranchId);
  const productsQuery = useProducts();
  const subProductsQuery = useIncomingSubProducts();
  const inventoryQuery = useInventory();
  const cancelMutation = useCancelBigfoxSalesOrder();
  const updateMutation = useUpdateBigfoxSalesOrder();
  const poReferenceMutation = useSetBigfoxSalesOrderPoReference();
  const createInvoiceMutation = useCreateBigfoxInvoice();
  const registerInvoiceDocumentMutation = useRegisterBigfoxInvoiceDocument();

  const [activeTab, setActiveTab] = useState<OrderTab>("overview");
  const [backfilling, setBackfilling] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editDetailsOpen, setEditDetailsOpen] = useState(false);
  const [editCustomerName, setEditCustomerName] = useState("");
  const [editCustomerGstin, setEditCustomerGstin] = useState("");
  const [editCustomerId, setEditCustomerId] = useState<string | null>(null);
  const [editCustomerFocused, setEditCustomerFocused] = useState(false);
  const [editSoNumber, setEditSoNumber] = useState("");
  const [editCustomerPoNumber, setEditCustomerPoNumber] = useState("");
  const [editCustomerPoNumberError, setEditCustomerPoNumberError] = useState<string | null>(null);
  const [editCustomerPoNumberValid, setEditCustomerPoNumberValid] = useState(true);
  const [editOrderDate, setEditOrderDate] = useState("");
  const [editOrderValue, setEditOrderValue] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [draftRows, setDraftRows] = useState<EditableLine[]>([]);
  const [savingLines, setSavingLines] = useState(false);

  const [invoiceDialogOpen, setInvoiceDialogOpen] = useState(false);
  const [invoiceLineId, setInvoiceLineId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(todayIso());
  const [invoiceQty, setInvoiceQty] = useState("");
  const [invoiceUnitPrice, setInvoiceUnitPrice] = useState("");
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const invoiceFileRef = useRef<HTMLInputElement>(null);
  const [invoiceIdempotencyKey, setInvoiceIdempotencyKey] = useState("");
  const [invoiceSubmitting, setInvoiceSubmitting] = useState(false);

  const order = orderQuery.data ?? null;
  const lines = useMemo(() => linesQuery.data ?? [], [linesQuery.data]);
  const documents = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const invoiceLinks = useMemo(() => invoiceLinksQuery.data ?? [], [invoiceLinksQuery.data]);
  const invoices = useMemo(() => invoicesQuery.data ?? [], [invoicesQuery.data]);
  const invoiceDocuments = useMemo(() => invoiceDocsQuery.data ?? [], [invoiceDocsQuery.data]);
  const receipts = useMemo(() => receiptsQuery.data ?? [], [receiptsQuery.data]);
  const stockMovements = useMemo(() => stockQuery.data ?? [], [stockQuery.data]);
  const products = useMemo(() => productsQuery.data ?? [], [productsQuery.data]);
  const subProducts = useMemo(() => subProductsQuery.data ?? [], [subProductsQuery.data]);
  const inventory = useMemo(() => inventoryQuery.data ?? [], [inventoryQuery.data]);
  const threshold = Number(thresholdQuery.data ?? 50000);

  const productsById = useMemo(
    () => new Map(products.map((product) => [product.id, product])),
    [products],
  );
  const subProductsByProductId = useMemo(() => {
    const map = new Map<string, IncomingSubProduct[]>();
    for (const subProduct of subProducts) {
      const list = map.get(subProduct.product_id) ?? [];
      list.push(subProduct);
      map.set(subProduct.product_id, list);
    }
    return map;
  }, [subProducts]);
  const editCustomerOptions = useMemo(() => {
    const query = editCustomerName.trim().toLowerCase();
    if (!query) return [];
    return customers
      .filter((customer) => {
        const gstin = customer.gst_number ?? "";
        return (
          (customer.name ?? "").toLowerCase().includes(query) || gstin.toLowerCase().includes(query)
        );
      })
      .slice(0, 8);
  }, [customers, editCustomerName]);
  const linesById = useMemo(() => new Map(lines.map((line) => [line.id, line])), [lines]);
  const invoicesById = useMemo(
    () => new Map(invoices.map((invoice) => [invoice.id, invoice])),
    [invoices],
  );
  const invoiceDocsByInvoiceId = useMemo(() => {
    const map = new Map<string, BigfoxInvoiceDocument[]>();
    for (const doc of invoiceDocuments) {
      const list = map.get(doc.invoice_id) ?? [];
      list.push(doc);
      map.set(doc.invoice_id, list);
    }
    return map;
  }, [invoiceDocuments]);

  const activeLinks = useMemo(
    () => invoiceLinks.filter((link) => link.status === "active"),
    [invoiceLinks],
  );
  const activeInvoices = useMemo(
    () => invoices.filter((invoice) => invoice.status === "active"),
    [invoices],
  );
  const receiptsByInvoiceId = useMemo(
    () => new Map(receipts.map((receipt) => [receipt.invoice_id, receipt])),
    [receipts],
  );
  const receivedInvoiceIds = useMemo(
    () => new Set(receipts.map((receipt) => receipt.invoice_id)),
    [receipts],
  );
  const pendingTriplicates = useMemo(
    () => activeInvoices.filter((invoice) => !receivedInvoiceIds.has(invoice.id)),
    [activeInvoices, receivedInvoiceIds],
  );
  // Managers have view-only access to Sales Orders.
  const canManage = role?.role === "accounts";

  // Accounts notification deep link: ?action=create-invoice&lineId=... opens
  // the Create invoice dialog prefilled for the linked order line.
  const deepLinkInvoice = useMemo(() => {
    const params = new URLSearchParams(location.search || "");
    const lineId = params.get("lineId");
    const qtyParam = params.get("qty");
    const parsedQty = qtyParam ? Number(qtyParam) : NaN;
    return {
      createInvoice: params.get("action") === "create-invoice",
      lineId: lineId && lineId.length > 0 ? lineId : null,
      approvedQty: Number.isFinite(parsedQty) && parsedQty > 0 ? Math.trunc(parsedQty) : null,
    };
  }, [location.search]);
  const handledDeepLinkRef = useRef<string | null>(null);

  const invoicesChronological = useMemo(
    () =>
      [...invoices].sort((a, b) => {
        const ad = a.invoice_date || "";
        const bd = b.invoice_date || "";
        if (ad !== bd) return ad.localeCompare(bd);
        const ac = new Date(a.created_at).getTime();
        const bc = new Date(b.created_at).getTime();
        if (ac !== bc) return ac - bc;
        return a.id.localeCompare(b.id);
      }),
    [invoices],
  );
  const dispatchNumberById = useMemo(() => buildDispatchNumberMap(invoices), [invoices]);

  const invoicedByLine = useMemo(() => {
    const map = new Map<string, number>();
    for (const link of activeLinks) {
      const current = map.get(link.sales_order_line_id) ?? 0;
      map.set(link.sales_order_line_id, current + Number(link.invoiced_qty || 0));
    }
    return map;
  }, [activeLinks]);

  const deliveredByLine = useMemo(() => {
    const map = new Map<string, number>();
    for (const receipt of receipts) {
      const invoice = invoicesById.get(receipt.invoice_id);
      if (!invoice) continue;
      const current = map.get(invoice.sales_order_line_id) ?? 0;
      map.set(invoice.sales_order_line_id, current + Number(receipt.confirmed_qty || 0));
    }
    return map;
  }, [receipts, invoicesById]);

  const totalOrdered = useMemo(
    () => lines.reduce((sum, line) => sum + Number(line.ordered_qty || 0), 0),
    [lines],
  );
  const totalInvoiced = useMemo(
    () => activeLinks.reduce((sum, link) => sum + Number(link.invoiced_qty || 0), 0),
    [activeLinks],
  );
  const totalDelivered = useMemo(
    () => receipts.reduce((sum, receipt) => sum + Number(receipt.confirmed_qty || 0), 0),
    [receipts],
  );
  const totalRemaining = Math.max(totalOrdered - totalInvoiced, 0);
  const pendingDelivery = Math.max(totalInvoiced - totalDelivered, 0);

  const progressTracker = useMemo(
    () =>
      order
        ? buildOrderProgressTracker({
            order,
            activeInvoices,
            receipts,
            linesById,
            productsById,
            dispatchNumberById,
            totalOrdered,
            totalDispatched: totalInvoiced,
            totalDelivered,
          })
        : null,
    [
      order,
      activeInvoices,
      receipts,
      linesById,
      productsById,
      dispatchNumberById,
      totalOrdered,
      totalInvoiced,
      totalDelivered,
    ],
  );

  const overviewDispatches = useMemo<SalesOrderDispatchRecord[]>(() => {
    if (!progressTracker) return [];
    return progressTracker.dispatches.flatMap((dispatch) => {
      const invoice = invoicesById.get(dispatch.invoiceId);
      if (!invoice) return [];
      return [
        {
          invoiceId: dispatch.invoiceId,
          dispatchNo: dispatch.dispatchNo,
          dispatchDate: invoice.invoice_date,
          productName: invoiceLineLabel(invoice, linesById, productsById),
          quantity: Number(invoice.invoiced_qty || 0),
          invoiceNumber: invoice.invoice_number,
          statusLabel: dispatch.statusLabel,
          statusTone: dispatch.statusTone,
          stages: dispatch.stages,
        },
      ];
    });
  }, [progressTracker, invoicesById, linesById, productsById]);

  const lineStats = useMemo(
    () =>
      lines.map((line) => {
        const ordered = Number(line.ordered_qty || 0);
        const invoiced = invoicedByLine.get(line.id) ?? 0;
        const delivered = deliveredByLine.get(line.id) ?? 0;
        return {
          line,
          label: lineDisplayName(line, productsById),
          ordered,
          invoiced,
          delivered,
          remaining: Math.max(ordered - invoiced, 0),
        };
      }),
    [lines, invoicedByLine, deliveredByLine, productsById],
  );

  const remainingForLine = (line: BigfoxSalesOrderLine) =>
    Math.max(Number(line.ordered_qty || 0) - (invoicedByLine.get(line.id) ?? 0), 0);

  const eligibleLines = useMemo(
    () => lines.filter((line) => Boolean(line.product_id) && remainingForLine(line) > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, invoicedByLine],
  );

  const selectedInvoiceLine = lines.find((line) => line.id === invoiceLineId) ?? null;
  const selectedInvoiceRemaining = selectedInvoiceLine ? remainingForLine(selectedInvoiceLine) : 0;
  const canCreateInvoice = canManage && order?.status !== "cancelled" && eligibleLines.length > 0;
  const createInvoiceHint = !canManage
    ? "Only an Accounts Team member can create an invoice."
    : order?.status === "cancelled"
      ? "Cancelled sales orders cannot receive invoices."
      : lines.length === 0
        ? "Add at least one product before creating an invoice."
        : eligibleLines.length === 0
          ? "No mapped products have a remaining quantity to invoice."
          : "Create an invoice against a product";

  // Older drafts were saved before extracted lines were persisted (the create
  // flow passed `lines: []`). The original parse is still stored on the order,
  // so surface a one-click recovery instead of forcing a re-upload.
  const extractedLines = useMemo<BigfoxParsedLine[]>(() => {
    const payload = order?.extracted_payload as { parsed?: { lines?: unknown } } | null | undefined;
    const raw = payload?.parsed?.lines;
    return Array.isArray(raw) ? (raw as BigfoxParsedLine[]) : [];
  }, [order]);

  const extractedRpcLines = useMemo(() => parsedLinesToRpcLines(extractedLines), [extractedLines]);

  const scannedPdf = Boolean(
    (order?.extracted_payload as { scanned_likely?: unknown } | null | undefined)?.scanned_likely,
  );

  const canBackfillLines =
    canManage &&
    !linesQuery.isLoading &&
    lines.length === 0 &&
    order?.status === "draft" &&
    extractedRpcLines.length > 0;

  const canEditLines = !!order && order.status === "draft" && canManage;

  const draftPreview = useMemo(() => {
    let subtotal = 0;
    let grand = 0;
    for (const row of draftRows) {
      const qty = Math.round(Number(row.qty));
      const price = Number(row.unitPrice);
      const tax = Number(row.taxRate);
      if (!Number.isFinite(qty) || qty < 1) continue;
      if (!Number.isFinite(price) || price < 0) continue;
      const sub = round2(qty * price);
      subtotal += sub;
      grand += sub * (1 + (Number.isFinite(tax) && tax > 0 ? tax : 0) / 100);
    }
    const roundedSubtotal = round2(subtotal);
    const roundedGrand = round2(grand);
    return {
      subtotal: roundedSubtotal,
      tax: round2(Math.max(roundedGrand - roundedSubtotal, 0)),
      grand: roundedGrand,
    };
  }, [draftRows]);

  const inventoryByProductId = useMemo(() => {
    const map = new Map<string, { quantity: number; productName: string | null }>();
    for (const item of inventory) {
      if (!item.product_id) continue;
      const previous = map.get(item.product_id);
      map.set(item.product_id, {
        quantity: (previous?.quantity ?? 0) + Number(item.quantity || 0),
        productName: item.product_name ?? previous?.productName ?? null,
      });
    }
    return map;
  }, [inventory]);

  const deductedByProductId = useMemo(() => {
    const map = new Map<string, number>();
    for (const movement of stockMovements) {
      if (!movement.product_id) continue;
      map.set(
        movement.product_id,
        (map.get(movement.product_id) ?? 0) + (movement.previous_stock - movement.new_stock),
      );
    }
    return map;
  }, [stockMovements]);

  const stockRows = useMemo(() => {
    type StockRow = {
      key: string;
      productId: string | null;
      label: string;
      ordered: number;
      invoiced: number;
      received: number;
      pending: number;
      currentStock: number | null;
      projected: number | null;
      actualDeducted: number;
    };
    const map = new Map<string, StockRow>();
    for (const item of lineStats) {
      const productId = item.line.product_id ?? null;
      const key = productId ? `product:${productId}` : `line:${item.line.id}`;
      const existing = map.get(key);
      if (existing) {
        existing.ordered += item.ordered;
        existing.invoiced += item.invoiced;
        existing.received += item.delivered;
        continue;
      }
      const inventoryRow = productId ? inventoryByProductId.get(productId) : undefined;
      map.set(key, {
        key,
        productId,
        label: productId
          ? (productsById.get(productId)?.name ?? inventoryRow?.productName ?? item.label)
          : item.label,
        ordered: item.ordered,
        invoiced: item.invoiced,
        received: item.delivered,
        pending: 0,
        currentStock: productId ? (inventoryRow ? inventoryRow.quantity : null) : null,
        projected: null,
        actualDeducted: productId ? (deductedByProductId.get(productId) ?? 0) : 0,
      });
    }
    return Array.from(map.values()).map((row) => {
      const pending = Math.max(row.invoiced - row.actualDeducted, 0);
      return {
        ...row,
        pending,
        projected: row.currentStock === null ? null : row.currentStock - pending,
      };
    });
  }, [lineStats, inventoryByProductId, deductedByProductId, productsById]);

  const inventoryReady = !inventoryQuery.isLoading && !inventoryQuery.error;
  const mappedStockRows = stockRows.filter((row) => row.productId);
  const knownStockRows = mappedStockRows.filter((row) => row.currentStock !== null);
  const totalCurrentStock = inventoryReady
    ? mappedStockRows.length > 0
      ? knownStockRows.reduce((sum, row) => sum + (row.currentStock ?? 0), 0)
      : null
    : null;
  const totalPendingDeduction = stockRows.reduce((sum, row) => sum + row.pending, 0);
  const totalProjectedStock =
    totalCurrentStock === null ? null : totalCurrentStock - totalPendingDeduction;
  const totalActualDeducted = stockMovements.reduce(
    (sum, movement) => sum + (movement.previous_stock - movement.new_stock),
    0,
  );

  const invoicesError = invoicesQuery.error;
  const receiptsError = receiptsQuery.error;
  const invoiceDocsError = invoiceDocsQuery.error;

  const handleBackfillLines = async () => {
    if (!order || !canManage) return;
    if (extractedRpcLines.length === 0) {
      toast.error("No usable products were found in the stored PDF extraction.");
      return;
    }
    setBackfilling(true);
    try {
      await updateMutation.mutateAsync({
        orderId: order.id,
        header: totalsFromRpcLines(extractedRpcLines),
        lines: extractedRpcLines,
      });
      toast.success(
        `Added ${extractedRpcLines.length} product${extractedRpcLines.length === 1 ? "" : "s"} from the stored PDF extraction`,
      );
    } catch (e) {
      toast.error(
        `Could not add the extracted products: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setBackfilling(false);
    }
  };

  const openLineEditor = () => {
    if (!canManage) return;
    setDraftRows(
      lines.length > 0
        ? lines.map((line) => ({
            key: line.id,
            productId: line.product_id ?? "",
            subProductId: line.sub_product_id ?? "",
            qty: String(line.ordered_qty ?? 1),
            unitPrice: String(line.unit_price ?? 0),
            taxRate: String(line.tax_rate ?? 0),
          }))
        : [emptyEditableLine()],
    );
    setEditorOpen(true);
  };

  const updateDraftRow = (key: string, patch: Partial<EditableLine>) => {
    setDraftRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const addDraftRow = () => setDraftRows((rows) => [...rows, emptyEditableLine()]);

  const removeDraftRow = (key: string) =>
    setDraftRows((rows) =>
      rows.length <= 1 ? [emptyEditableLine()] : rows.filter((row) => row.key !== key),
    );

  const handleSaveLines = async () => {
    if (!order || !canManage) return;
    const missingSubProductIndex = draftRows.findIndex(
      (row) =>
        !!row.productId &&
        (subProductsByProductId.get(row.productId)?.length ?? 0) > 0 &&
        !row.subProductId,
    );
    if (missingSubProductIndex >= 0) {
      toast.error(`Row ${missingSubProductIndex + 1}: select a sub product.`);
      return;
    }
    const { lines: rpcLines, error } = editableRowsToRpcLines(draftRows);
    if (error) {
      toast.error(error);
      return;
    }
    if (rpcLines.length === 0) {
      toast.error("Add at least one product before saving.");
      return;
    }
    setSavingLines(true);
    try {
      await updateMutation.mutateAsync({
        orderId: order.id,
        header: totalsFromRpcLines(rpcLines),
        lines: rpcLines,
      });
      toast.success(
        `Saved ${rpcLines.length} product${rpcLines.length === 1 ? "" : "s"} · ${formatInr(
          totalsFromRpcLines(rpcLines).grand_total,
        )}`,
      );
      setEditorOpen(false);
    } catch (e) {
      toast.error(
        `Could not save the products: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setSavingLines(false);
    }
  };

  const openEditDetails = () => {
    if (!order || !canManage || order.status !== "draft") return;
    if (linesQuery.isLoading) {
      toast.info("Wait for the product lines to finish loading before editing details.");
      return;
    }
    if (linesQuery.error) {
      toast.error("Product lines could not be loaded, so order details cannot be edited safely.");
      return;
    }
    setEditCustomerName(order.customer_name ?? "");
    setEditCustomerGstin(order.customer_gstin ?? "");
    setEditCustomerId(order.customer_id ?? null);
    setEditCustomerFocused(false);
    setEditSoNumber(order.so_number ?? "");
    setEditCustomerPoNumber(order.customer_po_number ?? "");
    setEditCustomerPoNumberError(null);
    setEditCustomerPoNumberValid(true);
    setEditOrderDate((order.order_date ?? "").slice(0, 10));
    setEditOrderValue(
      Number.isFinite(Number(order.grand_total)) ? String(Number(order.grand_total ?? 0)) : "",
    );
    setEditDetailsOpen(true);
  };

  const handleSaveEditDetails = async () => {
    if (!order || !canManage || editSaving) return;
    if (linesQuery.isLoading || linesQuery.error) {
      toast.error("Product lines must be loaded before order details can be saved.");
      return;
    }
    const soNumber = editSoNumber.trim();
    if (!soNumber) {
      toast.error("Sales Order number is required");
      return;
    }
    if (!editOrderDate) {
      toast.error("Order date is required");
      return;
    }
    const poValidation = validateCustomerPoNumber(editCustomerPoNumber);
    if (!poValidation.valid) {
      setEditCustomerPoNumberError(poValidation.message ?? "Invalid customer PO reference");
      setEditCustomerPoNumberValid(false);
      return;
    }
    setEditCustomerPoNumberError(null);
    setEditCustomerPoNumberValid(true);
    const parsedOrderValue = parseOrderValue(editOrderValue);
    if (parsedOrderValue === null) {
      toast.error("Order Value must be a valid non-negative amount");
      return;
    }
    const currentOrderValue = round2(Number(order.grand_total ?? 0));
    const orderValueChanged = parsedOrderValue !== currentOrderValue;

    const header: Record<string, unknown> = {
      customer_name: editCustomerName.trim(),
      customer_gstin: editCustomerGstin.trim(),
      so_number: soNumber,
      order_date: editOrderDate,
    };
    if (editCustomerId) header.customer_id = editCustomerId;
    if (orderValueChanged) {
      header.subtotal = parsedOrderValue;
      header.tax_total = 0;
      header.grand_total = parsedOrderValue;
    }

    // update_bigfox_sales_order replaces all lines from p_lines, so pass the
    // existing lines back unchanged to avoid wiping the product list.
    const rpcLines: BigfoxRpcLinePayload[] = lines.map((line) => ({
      line_no: line.line_no,
      product_id: line.product_id ?? null,
      sub_product_id: line.sub_product_id ?? null,
      unmatched_code: line.unmatched_code ?? null,
      unmatched_name: line.unmatched_name ?? null,
      original_requested_qty: Number(line.original_requested_qty ?? 0),
      ordered_qty: Number(line.ordered_qty ?? 0),
      unit_price: Number(line.unit_price ?? 0),
      tax_rate: Number(line.tax_rate ?? 0),
      line_subtotal: Number(line.line_subtotal ?? 0),
      line_total: Number(line.line_total ?? 0),
    }));

    const currentPo = (order.customer_po_number ?? "").trim();
    const nextPo = editCustomerPoNumber.trim();
    const poChanged = currentPo !== nextPo;

    setEditSaving(true);
    try {
      await updateMutation.mutateAsync({
        orderId: order.id,
        header,
        lines: rpcLines,
      });
    } catch (e) {
      toast.error(
        `Could not update the sales order details: ${e instanceof Error ? e.message : "unknown error"}`,
      );
      setEditSaving(false);
      return;
    }

    let poError: string | null = null;
    if (poChanged) {
      try {
        await poReferenceMutation.mutateAsync({
          orderId: order.id,
          reference: nextPo || null,
        });
      } catch (e) {
        poError = e instanceof Error ? e.message : "unknown error";
      }
    }
    setEditSaving(false);
    setEditDetailsOpen(false);
    if (poError) {
      toast.warning(`Sales order details saved, but PO REF# was not updated: ${poError}`);
    } else {
      toast.success("Sales order details updated");
    }
  };

  const prefillInvoiceForLine = (line: BigfoxSalesOrderLine, approvedQty?: number | null) => {
    const remaining = remainingForLine(line);
    const qty =
      approvedQty && approvedQty > 0 ? Math.min(Math.trunc(approvedQty), remaining) : remaining;
    setInvoiceLineId(line.id);
    setInvoiceQty(String(qty));
    setInvoiceUnitPrice(String(Number(line.unit_price || 0)));
  };

  const openCreateInvoiceForLine = (
    line: BigfoxSalesOrderLine | null,
    approvedQty?: number | null,
  ) => {
    setInvoiceNumber("");
    setInvoiceDate(todayIso());
    setInvoiceFile(null);
    if (invoiceFileRef.current) invoiceFileRef.current.value = "";
    setInvoiceIdempotencyKey(newIdempotencyKey());
    if (line) {
      prefillInvoiceForLine(line, approvedQty);
    } else {
      setInvoiceLineId("");
      setInvoiceQty("");
      setInvoiceUnitPrice("");
    }
    setInvoiceDialogOpen(true);
  };

  const openCreateInvoice = () => {
    if (!canManage) return;
    openCreateInvoiceForLine(eligibleLines[0] ?? null);
  };

  useEffect(() => {
    if (!deepLinkInvoice.createInvoice) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (roleLoading || !order || !linesQuery.data || !invoiceLinksQuery.data) return;
    if (handledDeepLinkRef.current === location.search) return;
    handledDeepLinkRef.current = location.search;

    if (!canManage) return;
    if (order.status === "cancelled") return;
    if (eligibleLines.length === 0) {
      toast.info("This product has no remaining quantity to invoice on this sales order.");
      return;
    }
    const requestedLine = deepLinkInvoice.lineId
      ? eligibleLines.find((line) => line.id === deepLinkInvoice.lineId)
      : undefined;
    const targetLine = requestedLine ?? (deepLinkInvoice.lineId ? undefined : eligibleLines[0]);
    if (!targetLine) {
      toast.info("This product has no remaining quantity to invoice on this sales order.");
      return;
    }

    openCreateInvoiceForLine(targetLine, deepLinkInvoice.approvedQty);

    // Clear the one-shot deep-link params so refresh/back does not re-open the
    // dialog and a later notification click triggers it again.
    const params = new URLSearchParams(location.search || "");
    params.delete("action");
    params.delete("lineId");
    params.delete("qty");
    const remaining = params.toString();
    navigate(`/bigfox-sales-orders/${order.id}${remaining ? `?${remaining}` : ""}`, {
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    deepLinkInvoice,
    location.search,
    order,
    linesQuery.data,
    invoiceLinksQuery.data,
    eligibleLines,
    canManage,
    roleLoading,
  ]);

  const handleInvoiceLineChange = (nextId: string) => {
    const line = lines.find((item) => item.id === nextId);
    if (line) prefillInvoiceForLine(line);
  };

  const handleCreateInvoice = async () => {
    if (!order || !canManage) return;
    if (!selectedInvoiceLine) {
      toast.error("Select the product you are invoicing.");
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
    if (qty > selectedInvoiceRemaining) {
      toast.error(
        `Quantity cannot exceed the remaining ${selectedInvoiceRemaining} for this product.`,
      );
      return;
    }
    const price = Number(invoiceUnitPrice);
    if (!Number.isFinite(price) || price < 0) {
      toast.error("Unit price must be zero or more.");
      return;
    }

    setInvoiceSubmitting(true);
    try {
      const invoiceNumberValue = invoiceNumber.trim();
      const result = await createInvoiceMutation.mutateAsync({
        orderId: order.id,
        lineId: selectedInvoiceLine.id,
        invoiceNumber: invoiceNumberValue,
        invoiceDate,
        qty,
        unitPrice: price,
        taxRate: 0,
        notes: null,
        idempotencyKey: invoiceIdempotencyKey || newIdempotencyKey(),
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
          await registerInvoiceDocumentMutation.mutateAsync({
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
      setInvoiceDialogOpen(false);
      if (result?.invoice_id) {
        navigate(`/bigfox-sales-orders/${order.id}/invoices/${result.invoice_id}`);
      }
    } catch (error) {
      toast.error(`Could not create the invoice: ${errorText(error)}`);
    } finally {
      setInvoiceSubmitting(false);
    }
  };

  if (authoritativeLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (!orderId) {
    return (
      <AppShell>
        <Card className="glass border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertCircle className="h-4 w-4 text-destructive" />
              Missing order reference
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            No sales order id was provided in the URL.
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (orderQuery.isLoading) {
    return (
      <AppShell>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (orderQuery.error) {
    return (
      <AppShell>
        <Card className="glass border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertCircle className="h-4 w-4 text-destructive" />
              Could not load sales order
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>{errorText(orderQuery.error)}</p>
            <Button variant="outline" onClick={() => orderQuery.refetch()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (!order) {
    return (
      <AppShell>
        <Card className="glass">
          <CardHeader>
            <CardTitle className="text-base">Sales order not found</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>This order may have been removed, or belongs to another branch.</p>
            <Button variant="outline" onClick={() => navigate("/bigfox-sales-orders")}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to Sales Orders
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const sub = (path: string) => navigate(`/bigfox-sales-orders/${order.id}/${path}`);
  const openInvoice = (invoiceId: string) =>
    navigate(`/bigfox-sales-orders/${order.id}/invoices/${invoiceId}`);

  const confirmedInvoiceCount = activeInvoices.length;
  const activeInvoiceValue = activeInvoices.reduce(
    (sum, invoice) => sum + Number(invoice.total_amount || 0),
    0,
  );
  const ewayRequiredForOrder =
    activeInvoices.length > 0
      ? activeInvoices.some(
          (invoice) =>
            ewayState(invoice, invoiceDocsByInvoiceId.get(invoice.id) ?? [], threshold) ===
            "required",
        )
      : Number(order.grand_total || 0) >= threshold;

  const tabTriggerClass =
    "gap-1.5 whitespace-nowrap rounded-md px-3 py-2 text-xs font-semibold text-muted-foreground transition data-[state=active]:bg-primary/15 data-[state=active]:text-primary data-[state=active]:shadow-none hover:text-foreground";

  const tabFullPage: Partial<Record<OrderTab, { path: string; label: string }>> = {
    dispatch: { path: `/bigfox-sales-orders/${order.id}/invoices`, label: "Open invoice register" },
    triplicate: {
      path: `/bigfox-sales-orders/${order.id}/triplicate-verification`,
      label: "Open full verification page",
    },
    documents: { path: `/bigfox-sales-orders/${order.id}/documents`, label: "Open documents page" },
    stock: { path: `/bigfox-sales-orders/${order.id}/stock`, label: "Open stock movement page" },
  };

  return (
    <AppShell>
      <div className="min-w-0 space-y-4">
        {order.status === "cancelled" ? (
          <Card className="glass border-destructive/40">
            <CardContent className="flex items-start gap-2 p-4 text-sm">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <div>
                <p className="font-medium text-destructive">Sales order cancelled</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {order.cancel_reason || "No cancellation reason recorded."}
                  {order.cancelled_at ? ` · ${formatDateTime(order.cancelled_at)}` : ""}
                </p>
              </div>
            </CardContent>
          </Card>
        ) : null}

        <Card className="glass overflow-hidden">
          <CardContent className="space-y-4 p-4 md:p-5">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="min-w-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-2 mb-2 text-muted-foreground"
                  onClick={() => navigate("/bigfox-sales-orders")}
                >
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Back to Sales Orders
                </Button>
                <div className="flex flex-wrap items-center gap-2 md:gap-3">
                  <PageTitle icon={<FileText className="h-6 w-6 text-primary md:h-7 md:w-7" />}>
                    {order.so_number}
                  </PageTitle>
                  <Badge variant="outline" className={statusClass(order.status)}>
                    {BIGFOX_STATUS_TEXT[order.status] ?? order.status}
                  </Badge>
                  {ewayRequiredForOrder ? (
                    <Badge
                      variant="outline"
                      className="border-warning/30 bg-warning/10 text-warning"
                    >
                      E-Way Bill required
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:text-sm">
                  <span className="font-medium text-foreground">
                    {order.customer_name || "Unnamed customer"}
                  </span>
                  <span className="text-border">•</span>
                  <span>Order date {formatDate(order.order_date)}</span>
                  <span className="text-border">•</span>
                  <span>GSTIN {order.customer_gstin || "Not provided"}</span>
                  <span className="text-border">•</span>
                  <span>Order value {formatInr(order.grand_total)}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 xl:justify-end">
                {order.status === "draft" && canManage && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={openEditDetails}
                    disabled={linesQuery.isLoading || editSaving}
                    title={
                      linesQuery.isLoading
                        ? "Loading product lines..."
                        : "Edit customer, order date, numbers and value"
                    }
                  >
                    <Pencil className="mr-1.5 h-3.5 w-3.5" />
                    Edit details
                  </Button>
                )}
                {order.status === "draft" && canManage && (
                  <Button variant="destructive" size="sm" onClick={() => setCancelOpen(true)}>
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Cancel order
                  </Button>
                )}
                {canManage ? (
                  <Button
                    size="sm"
                    onClick={openCreateInvoice}
                    disabled={!canCreateInvoice}
                    title={createInvoiceHint}
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Create Invoice
                  </Button>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm">
                      <MoreHorizontal className="mr-1.5 h-3.5 w-3.5" />
                      More actions
                      <ChevronDown className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">
                      Dedicated pages
                    </DropdownMenuLabel>
                    <DropdownMenuItem onSelect={() => sub("invoices")}>
                      <Receipt className="mr-1.5 h-3.5 w-3.5" />
                      Invoice register
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => sub("delivery")}>
                      <Truck className="mr-1.5 h-3.5 w-3.5" />
                      Delivery management
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => sub("partial-delivery")}>
                      <PackageOpen className="mr-1.5 h-3.5 w-3.5" />
                      Partial delivery
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => sub("triplicate-verification")}>
                      <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                      Triplicate verification
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => sub("documents")}>
                      <FolderOpen className="mr-1.5 h-3.5 w-3.5" />
                      Documents management
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => sub("stock")}>
                      <Package className="mr-1.5 h-3.5 w-3.5" />
                      Stock movement
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => sub("delivery")}>
                      <Truck className="mr-1.5 h-3.5 w-3.5" />
                      Open delivery workflow
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </CardContent>
        </Card>

        {progressTracker ? (
          <SalesOrderStatusTracker orderNumber={order.so_number} tracker={progressTracker} />
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Total Ordered"
            value={formatQty(totalOrdered)}
            hint="Ordered quantity across all lines."
            icon={<Package className="h-4 w-4" />}
            tone="primary"
          />
          <KpiCard
            label="Total Invoiced"
            value={formatQty(totalInvoiced)}
            hint="Total invoiced quantity."
            icon={<Receipt className="h-4 w-4" />}
            tone="sky"
            meta={[
              { label: "Active invoices", value: formatQty(confirmedInvoiceCount) },
              ...(confirmedInvoiceCount > 0
                ? [{ label: "Invoice value", value: formatInr(activeInvoiceValue) }]
                : []),
            ]}
          />
          <KpiCard
            label="Total Delivered"
            value={formatQty(totalDelivered)}
            hint="Confirmed via sealed triplicate receipts."
            icon={<PackageCheck className="h-4 w-4" />}
            tone="success"
          />
          <KpiCard
            label="Total Remaining"
            value={formatQty(totalRemaining)}
            hint="Ordered minus invoiced quantity."
            icon={<Clock className="h-4 w-4" />}
            tone="warning"
            meta={
              pendingDelivery !== totalRemaining
                ? [
                    {
                      label: "Pending delivery",
                      value: `${formatQty(pendingDelivery)} units`,
                      tone: pendingDelivery > 0 ? "warning" : "default",
                    },
                  ]
                : undefined
            }
          />
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => setActiveTab(value as OrderTab)}
          className="min-w-0 space-y-4"
        >
          <div className="rounded-xl border border-border/60 bg-card/50 p-1.5">
            <TabsList className="flex h-auto w-full justify-start gap-1 overflow-x-auto bg-transparent p-0">
              <TabsTrigger value="overview" className={tabTriggerClass}>
                <Info className="h-3.5 w-3.5" />
                Overview
              </TabsTrigger>
              <TabsTrigger value="lines" className={tabTriggerClass}>
                <PackageCheck className="h-3.5 w-3.5" />
                Product
              </TabsTrigger>
              <TabsTrigger value="dispatch" className={tabTriggerClass}>
                <Truck className="h-3.5 w-3.5" />
                Dispatch &amp; Invoices
              </TabsTrigger>
              <TabsTrigger value="triplicate" className={tabTriggerClass}>
                <ShieldCheck className="h-3.5 w-3.5" />
                Triplicate Verification
              </TabsTrigger>
              <TabsTrigger value="documents" className={tabTriggerClass}>
                <FolderOpen className="h-3.5 w-3.5" />
                Documents
              </TabsTrigger>
              <TabsTrigger value="stock" className={tabTriggerClass}>
                <Package className="h-3.5 w-3.5" />
                Stock Movement
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="overview" className="mt-0 min-w-0">
            <BigfoxSalesOrderOverview
              orderStatus={order.status}
              lines={lineStats.map((item) => ({
                id: item.line.id,
                lineNo: item.line.line_no,
                label: item.label,
                ordered: item.ordered,
                invoiced: item.invoiced,
                delivered: item.delivered,
                remaining: item.remaining,
              }))}
              totalOrdered={totalOrdered}
              totalInvoiced={totalInvoiced}
              totalDelivered={totalDelivered}
              totalRemaining={totalRemaining}
              pendingDelivery={pendingDelivery}
              pendingTriplicateCount={pendingTriplicates.length}
              dispatches={overviewDispatches}
              linesLoading={linesQuery.isLoading}
              linesError={linesQuery.error}
              dispatchesLoading={invoicesQuery.isLoading || receiptsQuery.isLoading}
              dispatchesError={invoicesQuery.error ?? receiptsQuery.error}
              canCreateInvoice={canCreateInvoice}
              createInvoiceHint={createInvoiceHint}
              onCreateInvoice={openCreateInvoice}
              onOpenInvoice={openInvoice}
              onOpenLines={() => setActiveTab("lines")}
              onOpenDispatch={() => setActiveTab("dispatch")}
              onOpenTriplicate={() => setActiveTab("triplicate")}
            />
          </TabsContent>

          <TabsContent value="lines" className="mt-0 min-w-0">
            <Card className="glass overflow-hidden">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <CardTitle className="flex items-center gap-2 text-base">
                  <PackageCheck className="h-4 w-4 text-primary" />
                  Product
                </CardTitle>
                <div className="flex items-center gap-2">
                  {canEditLines ? (
                    <Button variant="outline" size="sm" className="h-8" onClick={openLineEditor}>
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      {lines.length === 0 ? "Add product" : "Edit product"}
                    </Button>
                  ) : null}
                  <Badge variant="outline" className="text-[10px]">
                    {lines.length} product{lines.length === 1 ? "" : "s"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {linesQuery.isLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : linesQuery.error ? (
                  <div className="p-4">
                    <QueryErrorNotice label="Could not load products." error={linesQuery.error} />
                  </div>
                ) : lines.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
                    <p className="text-sm text-muted-foreground">
                      No products have been recorded for this order.
                    </p>
                    {scannedPdf ? (
                      <p className="max-w-md text-xs text-muted-foreground">
                        The uploaded PDF is a scan without a text layer, so its products could not
                        be read automatically. Add them manually below.
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {canEditLines ? (
                        <Button type="button" size="sm" onClick={openLineEditor}>
                          <Plus className="mr-1.5 h-4 w-4" />
                          Add product
                        </Button>
                      ) : null}
                      {canBackfillLines ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={handleBackfillLines}
                          disabled={backfilling}
                        >
                          {backfilling ? (
                            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                          ) : (
                            <Wand2 className="mr-1.5 h-4 w-4" />
                          )}
                          Add {extractedRpcLines.length} extracted product
                          {extractedRpcLines.length === 1 ? "" : "s"}
                        </Button>
                      ) : null}
                    </div>
                    {canBackfillLines ? (
                      <p className="max-w-md text-xs text-muted-foreground">
                        The uploaded PDF was parsed when this draft was created, but the products
                        were not saved. They are still available in the stored extraction.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[820px] text-sm">
                      <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-4 py-2 text-left font-medium">#</th>
                          <th className="px-4 py-2 text-left font-medium">Product</th>
                          <th className="px-4 py-2 text-right font-medium">Ordered</th>
                          <th className="px-4 py-2 text-right font-medium">Invoiced</th>
                          <th className="px-4 py-2 text-right font-medium">Remaining</th>
                          <th className="px-4 py-2 text-right font-medium">Rate</th>
                          <th className="px-4 py-2 text-right font-medium">Tax %</th>
                          <th className="px-4 py-2 text-right font-medium">Product Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lineStats.map((item) => (
                          <tr key={item.line.id} className="border-t border-border/50">
                            <td className="px-4 py-2 text-muted-foreground">{item.line.line_no}</td>
                            <td className="px-4 py-2 font-medium text-foreground">{item.label}</td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {formatQty(item.ordered)}
                            </td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {formatQty(item.invoiced)}
                            </td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {formatQty(item.remaining)}
                            </td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {formatInr(item.line.unit_price)}
                            </td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {Number(item.line.tax_rate || 0)}%
                            </td>
                            <td className="px-4 py-2 text-right font-medium tabular-nums">
                              {formatInr(item.line.line_total)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-muted/30 text-sm">
                        <tr className="border-t border-border/60">
                          <td className="px-4 py-2" colSpan={5} />
                          <td className="px-4 py-2 text-right text-muted-foreground" colSpan={2}>
                            Subtotal
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatInr(order.subtotal)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-2" colSpan={5} />
                          <td className="px-4 py-2 text-right text-muted-foreground" colSpan={2}>
                            Tax
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatInr(order.tax_total)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-2" colSpan={5} />
                          <td className="px-4 py-2 text-right font-semibold" colSpan={2}>
                            Grand Total
                          </td>
                          <td className="px-4 py-2 text-right font-semibold tabular-nums">
                            {formatInr(order.grand_total)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="dispatch" className="mt-0 min-w-0">
            <BigfoxDispatchInvoicesTab
              orderId={order.id}
              invoices={invoicesChronological}
              invoiceDocuments={invoiceDocuments}
              invoiceDocsByInvoiceId={invoiceDocsByInvoiceId}
              receiptsByInvoiceId={receiptsByInvoiceId}
              linesById={linesById}
              productsById={productsById}
              dispatchNumberById={dispatchNumberById}
              threshold={threshold}
              invoicesLoading={invoicesQuery.isLoading}
              invoicesError={invoicesQuery.error}
              receiptsLoading={receiptsQuery.isLoading}
              receiptsError={receiptsQuery.error}
              invoiceDocsLoading={invoiceDocsQuery.isLoading}
              invoiceDocsError={invoiceDocsQuery.error}
              canManage={canManage}
              canCreateInvoice={canCreateInvoice}
              onCreateInvoice={openCreateInvoice}
              onOpenInvoice={openInvoice}
            />
          </TabsContent>

          <TabsContent value="triplicate" className="mt-0 min-w-0 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  Triplicate Verification
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Track sealed triplicate documents, accounts verification and delivery confirmation
                  per invoice.
                </p>
              </div>
              <FullPageLink
                to={`/bigfox-sales-orders/${order.id}/triplicate-verification`}
                label="Open full verification page"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-lg border border-border/50 bg-background/30 p-3">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Active Invoices
                </p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-foreground">
                  {activeInvoices.length}
                </p>
              </div>
              <div className="rounded-lg border border-success/30 bg-success/5 p-3">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Verified
                </p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-success">
                  {activeInvoices.length - pendingTriplicates.length}
                </p>
              </div>
              <div className="rounded-lg border border-warning/30 bg-warning/5 p-3">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Pending Triplicate
                </p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-warning">
                  {pendingTriplicates.length}
                </p>
              </div>
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Sealed Copies Uploaded
                </p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-sky-400">
                  {
                    activeInvoices.filter(
                      (invoice) =>
                        !receivedInvoiceIds.has(invoice.id) &&
                        !!currentDocument(
                          invoiceDocsByInvoiceId.get(invoice.id) ?? [],
                          "triplicate_sealed",
                        ),
                    ).length
                  }
                </p>
              </div>
            </div>

            <Card className="glass overflow-hidden">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <FileText className="h-4 w-4 text-primary" />
                    Invoice Verification Queue
                  </CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Use the Accounts Triplicate Verification card on the Overview tab to upload a
                    sealed triplicate and confirm receipt.
                  </p>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  {invoices.length} invoice{invoices.length === 1 ? "" : "s"}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-3 p-0">
                <div className="space-y-3 px-4 pt-4">
                  <QueryErrorNotice label="Could not load invoices." error={invoicesError} />
                  <QueryErrorNotice label="Could not load receipts." error={receiptsError} />
                  <QueryErrorNotice
                    label="Could not load invoice documents."
                    error={invoiceDocsError}
                  />
                </div>
                {invoicesQuery.isLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : invoicesError ? null : invoicesChronological.length === 0 ? (
                  <p className="px-4 pb-8 pt-2 text-center text-sm text-muted-foreground">
                    No invoices have been raised for this order yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[1040px] text-sm">
                      <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-4 py-2 text-left font-medium">Invoice</th>
                          <th className="px-4 py-2 text-left font-medium">Dispatch</th>
                          <th className="px-4 py-2 text-left font-medium">Triplicate</th>
                          <th className="px-4 py-2 text-left font-medium">Sealed Triplicate</th>
                          <th className="px-4 py-2 text-left font-medium">Receipt</th>
                          <th className="px-4 py-2 text-left font-medium">Delivery</th>
                          <th className="px-4 py-2 text-right font-medium">Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoicesChronological.map((invoice) => {
                          const docs = invoiceDocsByInvoiceId.get(invoice.id) ?? [];
                          const receipt = receiptsByInvoiceId.get(invoice.id) ?? null;
                          const sealedDoc = currentDocument(docs, "triplicate_sealed");
                          const triplicateMeta = triplicateStatusMeta(invoice, receipt, sealedDoc);
                          return (
                            <tr key={invoice.id} className="border-t border-border/50 align-top">
                              <td className="px-4 py-3">
                                <button
                                  type="button"
                                  onClick={() => openInvoice(invoice.id)}
                                  className="font-mono text-xs font-semibold text-foreground transition hover:text-primary"
                                >
                                  {invoice.invoice_number}
                                </button>
                                <div className="mt-0.5 text-[11px] text-muted-foreground">
                                  {formatDate(invoice.invoice_date)} ·{" "}
                                  {formatQty(invoice.invoiced_qty)} qty
                                </div>
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-primary">
                                {dispatchNumberById.get(invoice.id) ?? "—"}
                              </td>
                              <td className="px-4 py-3">
                                <Badge
                                  variant="outline"
                                  title={triplicateMeta.title}
                                  className={cn(
                                    "whitespace-nowrap text-[10px]",
                                    triplicateMeta.className,
                                  )}
                                >
                                  {triplicateMeta.label}
                                </Badge>
                              </td>
                              <td className="px-4 py-3">
                                {sealedDoc ? (
                                  <div className="flex flex-col items-start gap-1">
                                    <DocPill doc={sealedDoc} />
                                    <BigfoxDocumentButton
                                      path={sealedDoc.storage_path}
                                      label="Open"
                                    />
                                  </div>
                                ) : (
                                  <DocPill doc={null} missingLabel="Not uploaded" />
                                )}
                              </td>
                              <td className="px-4 py-3">
                                {receipt ? (
                                  <div className="text-xs">
                                    <div className="font-mono text-[11px] font-medium text-foreground">
                                      {receipt.receipt_reference}
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                                      {formatQty(receipt.confirmed_qty)} confirmed ·{" "}
                                      {formatDate(receipt.received_date)}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-xs text-muted-foreground">Pending</span>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    "whitespace-nowrap text-[10px]",
                                    deliveryClass(invoice, receipt),
                                  )}
                                >
                                  {deliveryLabel(invoice, receipt)}
                                </Badge>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openInvoice(invoice.id)}
                                >
                                  <Eye className="mr-1.5 h-3.5 w-3.5" />
                                  Open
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
          </TabsContent>

          <TabsContent value="documents" className="mt-0 min-w-0 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                  <FolderOpen className="h-4 w-4 text-primary" />
                  Documents
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Original sales order PDF and every document uploaded against this order.
                </p>
              </div>
              <FullPageLink
                to={`/bigfox-sales-orders/${order.id}/documents`}
                label="Open documents page"
              />
            </div>

            <div id="bfso-pdf-viewer" className="scroll-mt-4">
              <BigfoxSalesOrderPdfViewer
                documents={documents}
                documentsLoading={docsQuery.isLoading}
                documentsError={docsQuery.error ? errorText(docsQuery.error) : null}
              />
            </div>

            <Card className="glass overflow-hidden">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileText className="h-4 w-4 text-primary" />
                  Order Documents
                </CardTitle>
                <Badge variant="outline" className="text-[10px]">
                  {documents.length} document{documents.length === 1 ? "" : "s"}
                </Badge>
              </CardHeader>
              <CardContent className="p-0">
                {docsQuery.isLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : docsQuery.error ? (
                  <div className="p-4">
                    <QueryErrorNotice
                      label="Could not load order documents."
                      error={docsQuery.error}
                    />
                  </div>
                ) : documents.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                    <FolderOpen className="h-8 w-8 text-muted-foreground/60" />
                    <p className="text-sm text-muted-foreground">
                      No documents are attached to this sales order yet.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] text-sm">
                      <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-4 py-2 text-left font-medium">File</th>
                          <th className="px-4 py-2 text-left font-medium">Type</th>
                          <th className="px-4 py-2 text-right font-medium">Size</th>
                          <th className="px-4 py-2 text-left font-medium">Uploaded</th>
                          <th className="px-4 py-2 text-right font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {documents.map((doc) => (
                          <tr key={doc.id} className="border-t border-border/50">
                            <td className="max-w-[280px] px-4 py-2.5">
                              <span
                                className="truncate font-medium text-foreground"
                                title={doc.file_name}
                              >
                                {doc.file_name}
                              </span>
                            </td>
                            <td className="px-4 py-2.5">
                              {doc.is_primary ? (
                                <Badge
                                  variant="outline"
                                  className="border-primary/30 bg-primary/10 text-[10px] text-primary"
                                >
                                  Primary PDF
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-[10px]">
                                  {doc.mime_type || "Document"}
                                </Badge>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                              {formatBytes(doc.size_bytes)}
                            </td>
                            <td className="px-4 py-2.5 text-muted-foreground">
                              {formatDateTime(doc.uploaded_at)}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <BigfoxDocumentButton path={doc.storage_path} label="Open" />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="stock" className="mt-0 min-w-0 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                  <Package className="h-4 w-4 text-primary" />
                  Stock Movement
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Saving an invoice deducts stock immediately. Receipts only confirm delivery.
                </p>
              </div>
              <FullPageLink
                to={`/bigfox-sales-orders/${order.id}/stock`}
                label="Open stock movement page"
              />
            </div>

            <div className="grid gap-3 md:grid-cols-3">
              <Card className="glass h-full">
                <CardContent className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Current Stock
                  </p>
                  <p className="mt-2 font-display text-3xl font-bold tabular-nums text-foreground">
                    {inventoryQuery.isLoading
                      ? "…"
                      : totalCurrentStock === null
                        ? "—"
                        : formatQty(totalCurrentStock)}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Current branch inventory for the mapped products on this order.
                  </p>
                </CardContent>
              </Card>
              <Card className="glass h-full">
                <CardContent className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Pending Stock Deduction
                  </p>
                  <p className="mt-2 font-display text-3xl font-bold tabular-nums text-warning">
                    {formatQty(totalPendingDeduction)}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Invoiced units missing a stock entry. Review historical invoices.
                  </p>
                </CardContent>
              </Card>
              <Card className="glass h-full">
                <CardContent className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    After Reconciliation
                  </p>
                  <p className="mt-2 font-display text-3xl font-bold tabular-nums text-sky-400">
                    {totalProjectedStock === null ? "—" : formatQty(totalProjectedStock)}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Informational only — calculated from current stock minus pending deduction.
                  </p>
                </CardContent>
              </Card>
            </div>

            <Card className="glass overflow-hidden">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <PackageCheck className="h-4 w-4 text-primary" />
                    Product-wise Stock Position
                  </CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Current and projected inventory by product.
                  </p>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  {stockRows.length} product{stockRows.length === 1 ? "" : "s"}
                </Badge>
              </CardHeader>
              <CardContent className="p-0">
                {linesQuery.isLoading || inventoryQuery.isLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : linesQuery.error ? (
                  <div className="p-4">
                    <QueryErrorNotice label="Could not load products." error={linesQuery.error} />
                  </div>
                ) : stockRows.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                    No products are available to calculate stock movement yet.
                  </p>
                ) : (
                  <>
                    {inventoryQuery.error ? (
                      <div className="p-4">
                        <QueryErrorNotice
                          label="Could not load branch inventory."
                          error={inventoryQuery.error}
                        />
                      </div>
                    ) : null}
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[820px] text-sm">
                        <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2 text-left font-medium">Product</th>
                            <th className="px-4 py-2 text-right font-medium">Ordered</th>
                            <th className="px-4 py-2 text-right font-medium">Invoiced</th>
                            <th className="px-4 py-2 text-right font-medium">Confirmed</th>
                            <th className="px-4 py-2 text-right font-medium">Current Stock</th>
                            <th className="px-4 py-2 text-right font-medium">Pending Deduction</th>
                            <th className="px-4 py-2 text-right font-medium">Projected After</th>
                            <th className="px-4 py-2 text-right font-medium">Actually Deducted</th>
                          </tr>
                        </thead>
                        <tbody>
                          {stockRows.map((row) => (
                            <tr key={row.key} className="border-t border-border/50">
                              <td className="px-4 py-2.5">
                                <span className="font-medium text-foreground">{row.label}</span>
                                {!row.productId ? (
                                  <span className="ml-2 text-[10px] text-muted-foreground">
                                    not linked to inventory
                                  </span>
                                ) : null}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">
                                {formatQty(row.ordered)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums text-sky-400">
                                {formatQty(row.invoiced)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums text-success">
                                {formatQty(row.received)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">
                                {row.currentStock === null ? "—" : formatQty(row.currentStock)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums text-warning">
                                {formatQty(row.pending)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums text-sky-400">
                                {row.projected === null ? "—" : formatQty(row.projected)}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums text-destructive">
                                {row.actualDeducted > 0 ? `−${formatQty(row.actualDeducted)}` : "0"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="border-t border-border/50 px-4 py-2.5 text-[11px] text-muted-foreground">
                      Pending deduction equals invoiced units less net stock deducted. Delivery
                      confirmations leave this balance unchanged.
                    </p>
                  </>
                )}
              </CardContent>
            </Card>

            <Card className="glass overflow-hidden">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <History className="h-4 w-4 text-primary" />
                    Invoice Stock Movements
                  </CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Invoice deductions, quantity adjustments and cancellation reversals.
                  </p>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  {stockMovements.length} entr{stockMovements.length === 1 ? "y" : "ies"}
                </Badge>
              </CardHeader>
              <CardContent className="p-0">
                {stockQuery.isLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  </div>
                ) : stockQuery.error ? (
                  <div className="p-4">
                    <QueryErrorNotice
                      label="Could not load stock movements."
                      error={stockQuery.error}
                    />
                  </div>
                ) : stockMovements.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
                    <PackageOpen className="h-8 w-8 text-muted-foreground/60" />
                    <p className="max-w-md text-sm text-muted-foreground">
                      No stock has been deducted for {order.so_number} yet. New invoices deduct
                      stock immediately.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[980px] text-sm">
                      <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-4 py-2 text-left font-medium">Date</th>
                          <th className="px-4 py-2 text-left font-medium">Invoice</th>
                          <th className="px-4 py-2 text-left font-medium">Product</th>
                          <th className="px-4 py-2 text-right font-medium">Previous</th>
                          <th className="px-4 py-2 text-right font-medium">Change</th>
                          <th className="px-4 py-2 text-right font-medium">New Stock</th>
                          <th className="px-4 py-2 text-left font-medium">Reason</th>
                          <th className="px-4 py-2 text-right font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stockMovements.map((movement) => (
                          <tr key={movement.id} className="border-t border-border/50">
                            <td className="px-4 py-2.5 text-muted-foreground">
                              {formatDate(movement.transaction_date)}
                            </td>
                            <td className="px-4 py-2.5 font-medium text-foreground">
                              {invoicesById.get(movement.invoice_id)?.invoice_number ??
                                movement.invoice_number}
                            </td>
                            <td className="px-4 py-2.5">
                              {movement.product_name ? (
                                <span className="text-foreground">{movement.product_name}</span>
                              ) : (
                                <span className="text-muted-foreground">
                                  Product {shortId(movement.product_id)}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums">
                              {formatQty(movement.previous_stock)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-medium tabular-nums ">
                              {movement.new_stock > movement.previous_stock ? "+" : "−"}
                              {formatQty(movement.deducted_qty)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                              {formatQty(movement.new_stock)}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">
                              {movement.triplicate_receipt_reference ??
                                movement.movement_kind?.replaceAll("_", " ") ??
                                "Invoice"}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => openInvoice(movement.invoice_id)}
                              >
                                Open
                                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-muted/30">
                        <tr className="border-t border-border/60">
                          <td className="px-4 py-2 text-sm font-semibold" colSpan={4}>
                            Net deducted
                          </td>
                          <td className="px-4 py-2 text-right text-sm font-semibold tabular-nums">
                            −{formatQty(totalActualDeducted)}
                          </td>
                          <td className="px-4 py-2" colSpan={3} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
        <Dialog
          open={editorOpen}
          onOpenChange={(next) => {
            if (!savingLines) setEditorOpen(next);
          }}
        >
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>Product</DialogTitle>
              <DialogDescription>
                Enter the products from the customer&apos;s sales order. Quantities are whole
                numbers; all amounts are in INR. Saving replaces the current products. Select a
                product (and sub product where available) so it can be invoiced and its stock
                deducted when invoiced.
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {draftRows.map((row, index) => {
                const product = row.productId ? (productsById.get(row.productId) ?? null) : null;
                const productSubProducts = row.productId
                  ? (subProductsByProductId.get(row.productId) ?? [])
                  : [];
                const selectedSubProduct =
                  productSubProducts.find((subProduct) => subProduct.id === row.subProductId) ??
                  null;
                const productCode = selectedSubProduct
                  ? (selectedSubProduct.code ?? "")
                  : (product?.code ?? "");
                const qtyValue = Math.round(Number(row.qty));
                const rateValue = Number(row.unitPrice);
                const amountValue =
                  Number.isFinite(qtyValue) &&
                  qtyValue > 0 &&
                  Number.isFinite(rateValue) &&
                  rateValue >= 0
                    ? round2(qtyValue * rateValue)
                    : 0;

                return (
                  <div key={row.key} className="rounded-lg border border-border/60 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">
                        Product {index + 1}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        onClick={() => removeDraftRow(row.key)}
                        aria-label={`Remove product ${index + 1}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px]">Product name</Label>
                        <Select
                          value={row.productId}
                          onValueChange={(value) =>
                            updateDraftRow(row.key, {
                              productId: value,
                              subProductId: "",
                            })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Select product" />
                          </SelectTrigger>
                          <SelectContent>
                            {products.map((item) => (
                              <SelectItem key={item.id} value={item.id}>
                                {item.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {!productsQuery.isLoading && products.length === 0 ? (
                          <p className="text-[10px] text-muted-foreground">
                            No active products exist in this branch.
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">Product code</Label>
                        <Input
                          value={productCode}
                          readOnly
                          placeholder="—"
                          className="bg-muted/30 font-mono text-xs"
                          title={productCode || undefined}
                        />
                      </div>
                    </div>

                    {productSubProducts.length > 0 ? (
                      <div className="mt-2 space-y-1">
                        <Label className="text-[11px]">
                          Sub product{" "}
                          <span className="font-normal text-muted-foreground">(required)</span>
                        </Label>
                        <Select
                          value={row.subProductId}
                          onValueChange={(value) =>
                            updateDraftRow(row.key, { subProductId: value })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Select sub product" />
                          </SelectTrigger>
                          <SelectContent>
                            {productSubProducts.map((subProduct) => (
                              <SelectItem key={subProduct.id} value={subProduct.id}>
                                {subProduct.name}
                                {subProduct.code ? ` (${subProduct.code})` : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}

                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="space-y-1">
                        <Label className="text-[11px]">Qty</Label>
                        <Input
                          type="number"
                          min={1}
                          step={1}
                          value={row.qty}
                          onChange={(e) => updateDraftRow(row.key, { qty: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">Rate (₹)</Label>
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={row.unitPrice}
                          onChange={(e) => updateDraftRow(row.key, { unitPrice: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">Amount</Label>
                        <Input
                          value={formatInr(amountValue)}
                          readOnly
                          aria-label={`Product ${index + 1} amount`}
                          className="bg-muted/30 text-right font-medium tabular-nums"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}

              <Button type="button" variant="outline" size="sm" onClick={addDraftRow}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add product
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                Subtotal {formatInr(draftPreview.subtotal)}
              </span>
              <span className="text-muted-foreground">Tax {formatInr(draftPreview.tax)}</span>
              <span className="font-semibold text-foreground">
                Grand total {formatInr(draftPreview.grand)}
              </span>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditorOpen(false)}
                disabled={savingLines}
              >
                Cancel
              </Button>
              <Button type="button" onClick={handleSaveLines} disabled={savingLines}>
                {savingLines ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-4 w-4" />
                )}
                Save products
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={editDetailsOpen}
          onOpenChange={(next) => {
            if (!editSaving) setEditDetailsOpen(next);
          }}
        >
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Edit details</DialogTitle>
              <DialogDescription>
                Update the draft sales order&apos;s customer and order details. Existing products
                and quantities are not changed.
              </DialogDescription>
            </DialogHeader>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="bfso-edit-customer">Customer name</Label>
                <div className="relative">
                  <Input
                    id="bfso-edit-customer"
                    value={editCustomerName}
                    onChange={(e) => {
                      setEditCustomerName(e.target.value);
                      setEditCustomerId(null);
                    }}
                    onFocus={() => setEditCustomerFocused(true)}
                    onBlur={() => setEditCustomerFocused(false)}
                    placeholder="Search or type customer name"
                    autoComplete="off"
                  />
                  {editCustomerFocused && !editCustomerId && editCustomerOptions.length > 0 && (
                    <div className="absolute z-50 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-lg">
                      {editCustomerOptions.map((customer) => (
                        <button
                          key={customer.id}
                          type="button"
                          className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setEditCustomerName(customer.name ?? "");
                            setEditCustomerId(customer.id);
                            setEditCustomerFocused(false);
                            setEditCustomerGstin(customer.gst_number ?? "");
                          }}
                        >
                          <span className="block">{customer.name}</span>
                          {customer.gst_number ? (
                            <span className="block font-mono text-[10px] text-muted-foreground">
                              {customer.gst_number}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-edit-gstin">Customer GSTIN</Label>
                <Input
                  id="bfso-edit-gstin"
                  value={editCustomerGstin}
                  onChange={(e) => setEditCustomerGstin(e.target.value)}
                  placeholder="Optional"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-edit-date">Order date</Label>
                <Input
                  id="bfso-edit-date"
                  type="date"
                  value={editOrderDate}
                  onChange={(e) => setEditOrderDate(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-edit-number">Sales Order number *</Label>
                <Input
                  id="bfso-edit-number"
                  value={editSoNumber}
                  onChange={(e) => setEditSoNumber(e.target.value)}
                  placeholder="e.g. SO/2026/0001"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="bfso-edit-po-number">PO REF#</Label>
                <Input
                  id="bfso-edit-po-number"
                  value={editCustomerPoNumber}
                  onChange={(e) => {
                    const value = e.target.value;
                    setEditCustomerPoNumber(value);
                    const validation = validateCustomerPoNumber(value);
                    setEditCustomerPoNumberValid(validation.valid);
                    if (validation.valid) setEditCustomerPoNumberError(null);
                  }}
                  placeholder="Customer's PO number, e.g. PO/2026/014"
                  autoComplete="off"
                />
                {editCustomerPoNumberError && (
                  <p className="text-xs text-danger">{editCustomerPoNumberError}</p>
                )}
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="bfso-edit-order-value">Order Value (₹)</Label>
                <Input
                  id="bfso-edit-order-value"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={editOrderValue}
                  onChange={(e) => setEditOrderValue(e.target.value)}
                  placeholder="e.g. 125000"
                />
                <p className="text-xs text-muted-foreground">
                  Updates the order value shown on this sales order without changing its products.
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditDetailsOpen(false)}
                disabled={editSaving}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleSaveEditDetails}
                disabled={editSaving || !editSoNumber.trim() || !editCustomerPoNumberValid}
              >
                {editSaving ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-4 w-4" />
                )}
                Save changes
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Cancel sales order</DialogTitle>
              <DialogDescription>
                Record why this order is being cancelled. The order status will change to
                &quot;Cancelled&quot; and the linked Incoming PO (if any) will remain unchanged.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="bfso-cancel-reason">Reason</Label>
              <Textarea
                id="bfso-cancel-reason"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder="e.g. Customer no longer requires this order"
                rows={3}
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setCancelOpen(false)}
                disabled={cancelMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={async () => {
                  try {
                    await cancelMutation.mutateAsync({
                      orderId: order.id,
                      reason: cancelReason.trim(),
                    });
                    setCancelOpen(false);
                    setCancelReason("");
                    toast.success("Sales order cancelled.");
                  } catch (error) {
                    toast.error(
                      error instanceof Error ? error.message : "Could not cancel the sales order",
                    );
                  }
                }}
                disabled={cancelMutation.isPending || !cancelReason.trim()}
              >
                {cancelMutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                Cancel order
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={invoiceDialogOpen}
          onOpenChange={(next) => {
            if (!invoiceSubmitting) setInvoiceDialogOpen(next);
          }}
        >
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Create invoice</DialogTitle>
              <DialogDescription>
                Raise a partial or full invoice against one line of {order.so_number}. Saving
                immediately deducts the invoiced quantity from branch stock. You can attach the PDF
                later.
              </DialogDescription>
            </DialogHeader>

            {eligibleLines.length === 0 ? (
              <p className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm text-muted-foreground">
                There are no invoiceable lines. {createInvoiceHint}
              </p>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label className="text-[11px]">Product</Label>
                  <Select
                    value={invoiceLineId || undefined}
                    onValueChange={handleInvoiceLineChange}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select a product" />
                    </SelectTrigger>
                    <SelectContent>
                      {eligibleLines.map((line) => (
                        <SelectItem key={line.id} value={line.id}>
                          {line.line_no}. {lineDisplayName(line, productsById)} ·{" "}
                          {formatQty(remainingForLine(line))} remaining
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
                      Quantity
                      {selectedInvoiceLine ? ` (max ${formatQty(selectedInvoiceRemaining)})` : ""}
                    </Label>
                    <Input
                      type="number"
                      min={1}
                      max={selectedInvoiceRemaining || undefined}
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
                      value={invoiceUnitPrice}
                      onChange={(event) => setInvoiceUnitPrice(event.target.value)}
                    />
                  </div>
                </div>

                <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
                  Subtotal{" "}
                  <span className="font-medium text-foreground">
                    {formatInr(Number(invoiceQty || 0) * Number(invoiceUnitPrice || 0))}
                  </span>
                  {" · "}Total{" "}
                  <span className="font-medium text-foreground">
                    {formatInr(Number(invoiceQty || 0) * Number(invoiceUnitPrice || 0))}
                  </span>
                </div>

                <div className="space-y-1">
                  <Label className="text-[11px]">Invoice PDF</Label>
                  <input
                    ref={invoiceFileRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    disabled={invoiceSubmitting}
                    onChange={(event) => setInvoiceFile(event.target.files?.[0] ?? null)}
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => invoiceFileRef.current?.click()}
                      disabled={invoiceSubmitting}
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
                        disabled={invoiceSubmitting}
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
              <Button
                variant="ghost"
                onClick={() => setInvoiceDialogOpen(false)}
                disabled={invoiceSubmitting}
              >
                Cancel
              </Button>
              <Button
                onClick={() => void handleCreateInvoice()}
                disabled={invoiceSubmitting || eligibleLines.length === 0}
              >
                {invoiceSubmitting ? (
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
    </AppShell>
  );
}
