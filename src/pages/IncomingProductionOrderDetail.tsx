import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileSearch,
  FileText,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { IncomingPoPdfViewer } from "@/components/IncomingPoPdfViewer";
import { PageTitle } from "@/components/PageTitle";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import {
  uploadIncomingPoPdf,
  useConfirmIncomingOrder,
  useCreateIncomingRevision,
  useDeleteIncomingOrder,
  useIncomingCustomers,
  useIncomingOrder,
  useIncomingOrderAudit,
  useIncomingOrderDocuments,
  useIncomingOrderItems,
  useIncomingProducts,
  useIncomingRevisionChain,
  useIncomingSubProducts,
  useRegisterIncomingDocument,
  useRejectIncomingOrder,
  useReplaceIncomingDocument,
  useSaveIncomingDraft,
  useVerifyIncomingPoDocument,
} from "@/hooks/useIncomingProductionOrders";
import {
  formatCustomerName,
  parseQuantityInput,
  statusClass,
  type EditableIncomingItem,
  type IncomingOrder,
  type IncomingOrderAudit,
  type IncomingOrderItem,
  type IncomingPoMatchStatus,
  type IncomingPoStatus,
  isPdfFile,
} from "@/lib/incoming-po";
import { fmtDate, fmtNum } from "@/lib/format";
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

const matchBadge: Record<IncomingPoMatchStatus, string> = {
  matched: "bg-success/10 text-success border-success/30",
  ambiguous: "bg-warning/10 text-warning border-warning/30",
  unknown: "bg-muted/40 text-muted-foreground border-border",
  manual: "bg-primary/10 text-primary border-primary/30",
};

const statusLabel: Record<IncomingPoStatus, string> = {
  draft: "Draft",
  confirmed: "Confirmed",
  rejected: "Rejected",
};

const blankItem = (lineNo: number): EditableIncomingItem => ({
  key:
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `new-${Date.now()}-${Math.random()}`,
  line_no: lineNo,
  raw_code: "",
  raw_description: "",
  raw_quantity: null,
  raw_unit: null,
  raw_rate: null,
  raw_payload: null,
  product_id: "",
  sub_product_id: "",
  match_status: "unknown",
  match_confidence: null,
  quantity: "",
  unit: "",
  unit_price: "",
  notes: "",
});

const toEditable = (item: IncomingOrderItem): EditableIncomingItem => ({
  key: item.id,
  id: item.id,
  line_no: item.line_no,
  raw_code: item.raw_code ?? "",
  raw_description: item.raw_description ?? "",
  raw_quantity: item.raw_quantity,
  raw_unit: item.raw_unit,
  raw_rate: item.raw_rate,
  raw_payload: item.raw_payload,
  product_id: item.product_id ?? "",
  sub_product_id: item.sub_product_id ?? "",
  match_status: item.match_status,
  match_confidence: item.match_confidence,
  quantity: item.quantity === null || item.quantity === undefined ? "" : String(item.quantity),
  unit: item.unit ?? "",
  unit_price: item.unit_price ? String(item.unit_price) : "",
  notes: item.notes ?? "",
  confirmed_product_code: item.confirmed_product_code,
  confirmed_product_name: item.confirmed_product_name,
  confirmed_sub_product_code: item.confirmed_sub_product_code,
  confirmed_sub_product_name: item.confirmed_sub_product_name,
});

type HeaderForm = {
  customer_id: string;
  customer_name_raw: string;
  po_number: string;
  po_date: string;
  required_delivery_date: string;
  notes: string;
};

function HeaderFields({
  order,
  customers,
  value,
  onChange,
  disabled,
}: {
  order: IncomingOrder;
  customers: { id: string; name: string }[];
  value: HeaderForm;
  onChange: (next: HeaderForm) => void;
  disabled: boolean;
}) {
  return (
    <Card className="glass">
      <CardHeader>
        <CardTitle className="text-base">Customer & PO details</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="ipo-customer">Customer</Label>
          <Select
            value={value.customer_id || "unmatched"}
            onValueChange={(next) =>
              onChange({ ...value, customer_id: next === "unmatched" ? "" : next })
            }
            disabled={disabled}
          >
            <SelectTrigger id="ipo-customer">
              <SelectValue placeholder="Select a customer" />
            </SelectTrigger>
            <SelectContent className="bg-popover z-50">
              <SelectItem value="unmatched">Unmatched / choose manually</SelectItem>
              {customers.map((customer) => (
                <SelectItem key={customer.id} value={customer.id}>
                  {customer.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!value.customer_id && (
            <p className="text-[11px] text-warning">
              A valid customer is required before confirmation.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ipo-customer-raw">Customer name (as extracted)</Label>
          <Input
            id="ipo-customer-raw"
            value={value.customer_name_raw}
            onChange={(e) => onChange({ ...value, customer_name_raw: e.target.value })}
            placeholder="Customer name read from the PDF"
            disabled={disabled}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ipo-po-number">Customer PO number</Label>
          <Input
            id="ipo-po-number"
            value={value.po_number}
            onChange={(e) => onChange({ ...value, po_number: e.target.value })}
            placeholder="PO-001"
            disabled={disabled}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ipo-po-date">PO date</Label>
          <Input
            id="ipo-po-date"
            type="date"
            value={value.po_date}
            onChange={(e) => onChange({ ...value, po_date: e.target.value })}
            disabled={disabled}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ipo-required-date">Required delivery date</Label>
          <Input
            id="ipo-required-date"
            type="date"
            value={value.required_delivery_date}
            onChange={(e) => onChange({ ...value, required_delivery_date: e.target.value })}
            disabled={disabled}
          />
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor="ipo-notes">Review notes</Label>
          <Textarea
            id="ipo-notes"
            value={value.notes}
            onChange={(e) => onChange({ ...value, notes: e.target.value })}
            placeholder="Optional notes about this document or extraction"
            disabled={disabled}
            rows={2}
          />
        </div>

        {order.confirmed_customer_name && (
          <div className="md:col-span-2 rounded-lg bg-success/5 p-3 text-xs text-success">
            Confirmed customer snapshot: {order.confirmed_customer_name}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function IncomingProductionOrderDetailPage() {
  const params = useParams({ strict: false }) as { orderId?: string };
  const orderId = params.orderId ?? null;
  const navigate = useNavigate();
  const { role, loading: roleLoading } = useRole();
  const { authoritativeBranchId, authoritativeLoading } = useBranch();

  const isAccounts = role?.role === "accounts";
  const canEdit = role?.role === "manager" || role?.role === "user";
  const branchId = authoritativeBranchId;

  const orderQuery = useIncomingOrder(orderId);
  const order = orderQuery.data ?? null;

  const { data: customers = [] } = useIncomingCustomers(order?.branch_id ?? branchId);
  const { data: products = [] } = useIncomingProducts(order?.branch_id ?? branchId);
  const { data: subProducts = [] } = useIncomingSubProducts();
  const itemsQuery = useIncomingOrderItems(orderId);
  const items = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data]);
  const docsQuery = useIncomingOrderDocuments(orderId);
  const ownDocs = docsQuery.data ?? [];
  const rootId = order?.revision_of ?? null;
  const rootDocsQuery = useIncomingOrderDocuments(rootId);
  const rootDocs = rootDocsQuery.data ?? [];
  const auditQuery = useIncomingOrderAudit(orderId);
  const audit = auditQuery.data ?? [];
  const chainQuery = useIncomingRevisionChain(order ? (order.revision_of ?? order.id) : null);
  const chain = chainQuery.data ?? [];
  const rootOrderQuery = useIncomingOrder(order?.revision_of ?? null);
  const rootOrder = rootOrderQuery.data ?? null;

  const saveMutation = useSaveIncomingDraft();
  const confirmMutation = useConfirmIncomingOrder();
  const rejectMutation = useRejectIncomingOrder();
  const revisionMutation = useCreateIncomingRevision();
  const registerMutation = useRegisterIncomingDocument();
  const verifyMutation = useVerifyIncomingPoDocument();
  const replaceMutation = useReplaceIncomingDocument();
  const deleteMutation = useDeleteIncomingOrder();

  const [header, setHeader] = useState<HeaderForm>({
    customer_id: "",
    customer_name_raw: "",
    po_number: "",
    po_date: "",
    required_delivery_date: "",
    notes: "",
  });
  const [lines, setLines] = useState<EditableIncomingItem[]>([]);
  const initializedRef = useRef<string | null>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [attachFile, setAttachFile] = useState<File | null>(null);
  const [attachBusy, setAttachBusy] = useState(false);
  const attachRef = useRef<HTMLInputElement>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [uploadFailure, setUploadFailure] = useState<string | null>(null);
  const pdfSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!order) return;
    setHeader({
      customer_id: order.customer_id ?? "",
      customer_name_raw: order.customer_name_raw ?? "",
      po_number: order.po_number ?? "",
      po_date: order.po_date ?? "",
      required_delivery_date: order.required_delivery_date ?? "",
      notes: order.notes ?? "",
    });
    // Intentionally keyed on the order id only: a background refetch must not
    // overwrite header edits the reviewer has not saved yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id]);

  useEffect(() => {
    if (!order || itemsQuery.isLoading) return;
    if (initializedRef.current === order.id) return;
    initializedRef.current = order.id;
    setLines(items.map(toEditable));
  }, [order, itemsQuery.isLoading, items]);

  // When the list "Open" action navigates here, bring the actual PDF into view.
  // Wait until the page shell (and therefore the PDF card) is actually rendered,
  // then scroll. The intent is only cleared once the element was found, so a
  // slow role/order load cannot silently swallow it.
  useEffect(() => {
    if (!order || roleLoading || authoritativeLoading || orderQuery.isLoading) return;

    let intent: string | null = null;
    try {
      intent = sessionStorage.getItem("incoming-po-focus-pdf");
    } catch {
      return; // Storage unavailable: the PDF is still rendered on the page.
    }
    if (intent !== order.id) return;

    let attempts = 0;
    let timer: number | undefined;

    const scrollToPdf = () => {
      const section = pdfSectionRef.current;
      if (section) {
        try {
          sessionStorage.removeItem("incoming-po-focus-pdf");
        } catch {
          // Ignore storage failures; the scroll itself still happens.
        }
        section.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (attempts < 20) {
        attempts += 1;
        timer = window.setTimeout(scrollToPdf, 100);
      }
    };

    scrollToPdf();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [order, roleLoading, authoritativeLoading, orderQuery.isLoading]);

  // Surface the reason a PDF upload failed during creation. The toast on the
  // list page is transient, so the order page keeps the message visible until
  // the PDF is successfully attached.
  useEffect(() => {
    if (!order) {
      setUploadFailure(null);
      return;
    }
    try {
      setUploadFailure(sessionStorage.getItem(`incoming-po-upload-error-${order.id}`));
    } catch {
      setUploadFailure(null);
    }
  }, [order]);

  const isDraft = order?.status === "draft";
  const isConfirmed = order?.status === "confirmed";
  const isRejected = order?.status === "rejected";
  const readOnly = !canEdit || !isDraft;

  const displayDocs = ownDocs.length ? ownDocs : rootDocs;
  const displayDocsAreRoot = !ownDocs.length && rootDocs.length > 0;
  const documentsLoading = docsQuery.isLoading || (!!order?.revision_of && rootDocsQuery.isLoading);
  const documentsError =
    (docsQuery.error as Error | null)?.message ??
    (order?.revision_of ? ((rootDocsQuery.error as Error | null)?.message ?? null) : null);
  const primaryDoc = displayDocs.find((d) => d.is_primary) ?? displayDocs[0] ?? null;
  const pdfVerified = primaryDoc?.verification_status === "verified";

  const extractionPayload: Record<string, any> = order?.extraction_payload ?? {};
  const extractionWarnings: string[] = Array.isArray(extractionPayload.warnings)
    ? extractionPayload.warnings
    : [];

  const customerOptions = useMemo(
    () => customers.map((c) => ({ id: c.id, name: c.name })),
    [customers],
  );

  const totalQty = useMemo(
    () =>
      lines.reduce((sum, line) => {
        const parsed = parseQuantityInput(line.quantity);
        return sum + (parsed.value ?? 0);
      }, 0),
    [lines],
  );

  const updateLine = (key: string, patch: Partial<EditableIncomingItem>) => {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const addLine = () => {
    setLines((current) => [...current, blankItem(current.length + 1)]);
  };

  const removeLine = (key: string) => {
    setLines((current) => current.filter((line) => line.key !== key));
  };

  const buildItemsPayload = () => {
    const meaningful = lines.filter(
      (line) =>
        line.raw_code.trim() ||
        line.raw_description.trim() ||
        line.product_id ||
        line.quantity.trim() ||
        line.notes.trim(),
    );

    return meaningful.map((line, index) => {
      const qty = parseQuantityInput(line.quantity);
      if (qty.error) throw new Error(`Line ${index + 1}: ${qty.error}`);

      let price = 0;
      if (line.unit_price.trim()) {
        const parsedPrice = Number(line.unit_price);
        if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
          throw new Error(`Line ${index + 1}: unit price must be zero or a positive number`);
        }
        price = parsedPrice;
      }

      return {
        id: line.id,
        raw_code: line.raw_code || null,
        raw_description: line.raw_description || null,
        raw_quantity: line.raw_quantity,
        raw_unit: line.raw_unit,
        raw_rate: line.raw_rate,
        raw_payload: line.raw_payload,
        product_id: line.product_id || null,
        sub_product_id: line.sub_product_id || null,
        match_status: line.match_status,
        match_confidence: line.match_confidence,
        quantity: qty.value,
        unit: line.unit.trim() || null,
        unit_price: price,
        notes: line.notes.trim() || null,
      };
    });
  };

  const refreshAfterMutation = async () => {
    const [freshItems] = await Promise.all([itemsQuery.refetch(), orderQuery.refetch()]);
    if (freshItems.data && order?.id) {
      setLines(freshItems.data.map(toEditable));
    }
    await auditQuery.refetch();
    await chainQuery.refetch();
  };

  const handleSave = async () => {
    if (!order || !isDraft || !canEdit) return;
    let payload: ReturnType<typeof buildItemsPayload>;
    try {
      payload = buildItemsPayload();
    } catch (e: any) {
      toast.error(e.message);
      return;
    }

    try {
      await saveMutation.mutateAsync({
        orderId: order.id,
        header: {
          customer_id: header.customer_id || null,
          customer_name_raw: header.customer_name_raw || null,
          po_number: header.po_number || null,
          po_date: header.po_date || null,
          required_delivery_date: header.required_delivery_date || null,
          notes: header.notes || null,
        },
        items: payload,
      });
      await refreshAfterMutation();
      toast.success("Draft saved");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not save the draft");
    }
  };

  const validateForConfirm = () => {
    if (!header.customer_id) return "Select the customer before confirming";
    const meaningful = lines.filter(
      (line) =>
        line.raw_code.trim() ||
        line.raw_description.trim() ||
        line.product_id ||
        line.quantity.trim() ||
        line.notes.trim(),
    );
    if (!meaningful.length) return "Add at least one product line";
    if (displayDocs.length === 0) return "Attach the original PDF before confirming";
    const docForConfirm = displayDocs.find((d) => d.is_primary) ?? displayDocs[0];
    if (!docForConfirm) return "Attach the original PDF before confirming";
    if (docForConfirm.verification_status !== "verified") {
      return "The original PDF has not passed server-side verification yet";
    }
    for (let i = 0; i < meaningful.length; i += 1) {
      const line = meaningful[i];
      const qty = parseQuantityInput(line.quantity);
      if (!line.product_id) return `Line ${i + 1}: match a product`;
      if (qty.error) return `Line ${i + 1}: ${qty.error}`;
      if (qty.value === null) return `Line ${i + 1}: enter a quantity`;
      if (line.match_status !== "matched" && line.match_status !== "manual") {
        return `Line ${i + 1}: resolve the product match first`;
      }
    }
    return null;
  };

  const handleConfirm = async () => {
    if (!order) return;
    const validation = validateForConfirm();
    if (validation) {
      toast.error(validation);
      return;
    }
    const docForConfirm = displayDocs.find((d) => d.is_primary) ?? displayDocs[0];
    if (docForConfirm && docForConfirm.verification_status !== "verified") {
      await verifyMutation.mutateAsync({
        orderId: order.id,
        documentId: docForConfirm.id,
        storagePath: docForConfirm.storage_path,
        expectedSha256: docForConfirm.sha256,
      });
    }
    try {
      await saveMutation.mutateAsync({
        orderId: order.id,
        header: {
          customer_id: header.customer_id,
          customer_name_raw: header.customer_name_raw || null,
          po_number: header.po_number || null,
          po_date: header.po_date || null,
          required_delivery_date: header.required_delivery_date || null,
          notes: header.notes || null,
        },
        items: buildItemsPayload(),
      });
      await confirmMutation.mutateAsync(order.id);
      await refreshAfterMutation();
      toast.success("Production Order confirmed — Accounts can now view it");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not confirm this order");
    }
  };

  const handleReject = async () => {
    if (!order) return;
    if (!rejectReason.trim()) {
      toast.error("Enter a rejection reason");
      return;
    }
    try {
      await rejectMutation.mutateAsync({ orderId: order.id, reason: rejectReason.trim() });
      setRejectOpen(false);
      setRejectReason("");
      await refreshAfterMutation();
      toast.success("Draft rejected; the PDF and reason are retained");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not reject this draft");
    }
  };

  const handleRevision = async () => {
    if (!order) return;
    const existingDraft = chain.find(
      (item) => item.revision_of === (order.revision_of ?? order.id) && item.status === "draft",
    );
    if (existingDraft) {
      toast.error("A draft revision already exists for this order");
      navigate(`/incoming-production-orders/${existingDraft.id}`);
      return;
    }
    const proceed = window.confirm(
      "Create a new draft revision? The confirmed order and its PDF stay unchanged.",
    );
    if (!proceed) return;
    try {
      const newId = await revisionMutation.mutateAsync(order.id);
      toast.success("Revision created");
      navigate(`/incoming-production-orders/${newId}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not create a revision");
    }
  };

  const handleEdit = () => {
    if (!order || !canEdit) return;
    if (isConfirmed) {
      // Confirmed rows are immutable: editing opens a draft revision instead.
      void handleRevision();
      return;
    }
    if (!isDraft) return;
    document
      .getElementById("ipo-customer")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => document.getElementById("ipo-customer")?.focus(), 350);
  };

  const clearUploadFailure = () => {
    if (!order) return;
    try {
      sessionStorage.removeItem(`incoming-po-upload-error-${order.id}`);
    } catch {
      // Ignore storage failures; the UI state is still cleared below.
    }
    setUploadFailure(null);
  };

  const handleAttach = async () => {
    if (!order || !attachFile) return;
    if (!isPdfFile(attachFile)) {
      toast.error("Only PDF files up to 25 MB are accepted");
      return;
    }
    setAttachBusy(true);
    try {
      const uploaded = await uploadIncomingPoPdf(order.branch_id, order.id, attachFile);
      await registerMutation.mutateAsync({
        orderId: order.id,
        path: uploaded.path,
        fileName: uploaded.fileName,
        sha256: uploaded.sha256,
      });
      clearUploadFailure();
      try {
        await verifyMutation.mutateAsync({
          orderId: order.id,
          documentId: null,
          storagePath: uploaded.path,
          expectedSha256: uploaded.sha256,
        });
      } catch (verifyError: any) {
        toast.error(
          `PDF attached and registered, but server-side verification failed: ${
            verifyError?.message ?? "unknown error"
          }`,
        );
      }
      await docsQuery.refetch();
      await orderQuery.refetch();
      await auditQuery.refetch();
      setAttachFile(null);
      if (attachRef.current) attachRef.current.value = "";
      toast.success("PDF attached");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not attach the PDF");
    } finally {
      setAttachBusy(false);
    }
  };

  const handleReplace = async () => {
    if (!order) return;
    if (!replaceFile) {
      toast.error("Select a replacement PDF first");
      return;
    }
    if (!isPdfFile(replaceFile)) {
      toast.error("Only PDF files up to 25 MB are accepted");
      return;
    }
    setAttachBusy(true);
    let targetOrderId = order.id;
    let createdRevision = false;
    try {
      // Confirmed orders are immutable. Create the draft revision BEFORE the
      // upload so the new PDF lives in that revision's own storage folder and
      // the original confirmed document is never overwritten.
      if (order.status === "confirmed") {
        targetOrderId = await revisionMutation.mutateAsync(order.id);
        createdRevision = true;
      }
      const uploaded = await uploadIncomingPoPdf(order.branch_id, targetOrderId, replaceFile);
      const docId = await replaceMutation.mutateAsync({
        orderId: targetOrderId,
        path: uploaded.path,
        fileName: uploaded.fileName,
        sha256: uploaded.sha256,
      });
      clearUploadFailure();
      setReplaceOpen(false);
      setReplaceFile(null);
      if (replaceRef.current) replaceRef.current.value = "";
      try {
        await verifyMutation.mutateAsync({
          orderId: targetOrderId,
          documentId: docId,
          storagePath: uploaded.path,
          expectedSha256: uploaded.sha256,
        });
      } catch (verifyError: any) {
        toast.error(
          `PDF replaced and registered, but server-side verification failed: ${
            verifyError?.message ?? "unknown error"
          }`,
        );
      }
      if (createdRevision) {
        toast.success("Replacement registered on a new draft revision");
        navigate(`/incoming-production-orders/${targetOrderId}`);
        return;
      }
      await docsQuery.refetch();
      await orderQuery.refetch();
      await auditQuery.refetch();
      toast.success("PDF replaced");
    } catch (e: any) {
      if (createdRevision) {
        toast.error(
          `A draft revision was created, but the replacement failed: ${
            e?.message ?? "unknown error"
          }. Open the revision and retry Replace there.`,
        );
        navigate(`/incoming-production-orders/${targetOrderId}`);
        return;
      }
      toast.error(e?.message ?? "Could not replace the PDF");
    } finally {
      setAttachBusy(false);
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
    } catch (e: any) {
      toast.error(e?.message ?? "Could not delete this production order");
    } finally {
      setDeleteBusy(false);
    }
  };

  if (roleLoading || authoritativeLoading || orderQuery.isLoading) {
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
          <CardContent className="p-6 text-sm text-destructive">
            Could not load this order. {(orderQuery.error as Error).message}
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  if (!order) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass">
            <CardContent className="p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 font-medium">Order not found or not available to your role</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Accounts can only open confirmed Production Orders in its branch. Drafts and
                rejected documents are hidden.
              </p>
            </CardContent>
          </Card>
        </div>
      </AppShell>
    );
  }

  if (!branchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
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

  if (order.branch_id !== branchId) {
    return (
      <AppShell>
        <div className="space-y-4">
          <Button variant="ghost" onClick={() => navigate("/incoming-production-orders")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to incoming orders
          </Button>
          <Card className="glass border-warning/40">
            <CardContent className="p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-muted-foreground/50" />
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

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 mb-1"
              onClick={() => navigate("/incoming-production-orders")}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Incoming orders
            </Button>
            <PageTitle icon={<FileText className="h-7 w-7 text-primary" />}>
              {order.po_number ? `PO ${order.po_number}` : "Production Order draft"}
            </PageTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge variant="outline" className={statusClass(order.status)}>
                {statusLabel[order.status]}
              </Badge>
              <span>{formatCustomerName(order, customers)}</span>
              <span>·</span>
              <span>Version {order.revision_no}</span>
              {order.revision_of && <span>· revision of an earlier confirmed order</span>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              onClick={() => {
                void orderQuery.refetch();
                void itemsQuery.refetch();
                void auditQuery.refetch();
                void docsQuery.refetch();
              }}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Refresh
            </Button>

            {canEdit && (
              <Button
                variant="outline"
                onClick={() => setReplaceOpen(true)}
                disabled={replaceMutation.isPending}
              >
                {replaceMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="mr-2 h-4 w-4" />
                )}
                Replace PDF
              </Button>
            )}

            {canEdit && (
              <Button
                variant="destructive"
                onClick={() => setDeleteOpen(true)}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="mr-2 h-4 w-4" />
                )}
                Delete
              </Button>
            )}

            {canEdit && isDraft && (
              <>
                <Button variant="outline" onClick={handleSave} disabled={saveMutation.isPending}>
                  {saveMutation.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="mr-2 h-4 w-4" />
                  )}
                  Save draft
                </Button>
                <Button
                  onClick={handleConfirm}
                  disabled={confirmMutation.isPending || saveMutation.isPending || !pdfVerified}
                >
                  {confirmMutation.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                  )}
                  Confirm
                </Button>
                <Button variant="destructive" onClick={() => setRejectOpen(true)}>
                  <XCircle className="mr-2 h-4 w-4" />
                  Reject
                </Button>
              </>
            )}

            {canEdit && isConfirmed && (
              <Button
                variant="outline"
                onClick={handleRevision}
                disabled={revisionMutation.isPending}
              >
                {revisionMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <History className="mr-2 h-4 w-4" />
                )}
                Create revision
              </Button>
            )}
          </div>
        </div>

        {isAccounts && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-primary">
            Read-only view. Confirmed Production Orders are reference documents only; no downstream
            records are created.
          </div>
        )}

        {isRejected && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            Rejected: {order.rejection_reason || "No reason recorded"}
          </div>
        )}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <HeaderFields
              order={order}
              customers={customerOptions}
              value={header}
              onChange={setHeader}
              disabled={readOnly}
            />

            <Card className="glass">
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-base">Product lines</CardTitle>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>
                    {lines.length} line(s) · total qty {fmtNum(totalQty)}
                  </span>
                  {canEdit && isDraft && (
                    <Button size="sm" variant="outline" onClick={addLine}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Add line
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {lines.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground">
                    No product lines yet.{" "}
                    {canEdit && isDraft
                      ? "Add lines manually, or re-upload a text PDF."
                      : "The reviewer has not added lines."}
                  </div>
                ) : canEdit ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">#</TableHead>
                          <TableHead className="min-w-[160px]">Extracted text</TableHead>
                          <TableHead className="min-w-[190px]">Product</TableHead>
                          <TableHead className="min-w-[150px]">Variant</TableHead>
                          <TableHead className="w-28">Qty</TableHead>
                          <TableHead className="w-24">Unit</TableHead>
                          <TableHead className="w-28">Unit price</TableHead>
                          <TableHead className="w-28">Match</TableHead>
                          <TableHead className="w-12" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {lines.map((line, index) => {
                          const subOptions = subProducts.filter(
                            (sub) => sub.product_id === line.product_id,
                          );
                          const selectedProduct = products.find((p) => p.id === line.product_id);
                          return (
                            <TableRow key={line.key}>
                              <TableCell className="align-top text-xs text-muted-foreground">
                                {index + 1}
                              </TableCell>
                              <TableCell className="align-top">
                                <div className="max-w-[220px] space-y-0.5">
                                  <p className="font-mono text-[11px] text-primary">
                                    {line.raw_code || "—"}
                                  </p>
                                  <p className="line-clamp-2 text-xs text-muted-foreground">
                                    {line.raw_description || "No extracted description"}
                                  </p>
                                  <p className="text-[10px] text-muted-foreground/70">
                                    Raw qty: {line.raw_quantity ?? "—"} {line.raw_unit ?? ""}
                                  </p>
                                </div>
                              </TableCell>
                              <TableCell className="align-top">
                                <Select
                                  value={line.product_id || "unmatched"}
                                  onValueChange={(value) => {
                                    const productId = value === "unmatched" ? "" : value;
                                    const product = products.find((p) => p.id === productId);
                                    updateLine(line.key, {
                                      product_id: productId,
                                      sub_product_id: "",
                                      match_status: productId ? "manual" : "unknown",
                                      match_confidence: productId ? 1 : null,
                                      unit: line.unit || product?.unit || "",
                                    });
                                  }}
                                  disabled={readOnly}
                                >
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Choose product" />
                                  </SelectTrigger>
                                  <SelectContent className="bg-popover z-50 max-h-72">
                                    <SelectItem value="unmatched">Unmatched</SelectItem>
                                    {products.map((product) => (
                                      <SelectItem key={product.id} value={product.id}>
                                        {product.code ? `${product.code} — ` : ""}
                                        {product.name}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                {selectedProduct && (
                                  <p className="mt-1 text-[10px] text-muted-foreground">
                                    {selectedProduct.code || "no code"}
                                  </p>
                                )}
                              </TableCell>
                              <TableCell className="align-top">
                                <Select
                                  value={line.sub_product_id || "none"}
                                  onValueChange={(value) =>
                                    updateLine(line.key, {
                                      sub_product_id: value === "none" ? "" : value,
                                    })
                                  }
                                  disabled={readOnly || !line.product_id || !subOptions.length}
                                >
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue
                                      placeholder={
                                        !line.product_id
                                          ? "Choose product first"
                                          : subOptions.length
                                            ? "None"
                                            : "No variants"
                                      }
                                    />
                                  </SelectTrigger>
                                  <SelectContent className="bg-popover z-50 max-h-60">
                                    <SelectItem value="none">No variant</SelectItem>
                                    {subOptions.map((sub) => (
                                      <SelectItem key={sub.id} value={sub.id}>
                                        {sub.code ? `${sub.code} — ` : ""}
                                        {sub.name}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </TableCell>
                              <TableCell className="align-top">
                                <Input
                                  className="h-8 w-24 text-xs"
                                  inputMode="decimal"
                                  value={line.quantity}
                                  onChange={(e) =>
                                    updateLine(line.key, { quantity: e.target.value })
                                  }
                                  disabled={readOnly}
                                  placeholder="0"
                                />
                              </TableCell>
                              <TableCell className="align-top">
                                <Input
                                  className="h-8 w-20 text-xs"
                                  value={line.unit}
                                  onChange={(e) => updateLine(line.key, { unit: e.target.value })}
                                  disabled={readOnly}
                                  placeholder="PCS"
                                />
                              </TableCell>
                              <TableCell className="align-top">
                                <Input
                                  className="h-8 w-24 text-xs"
                                  inputMode="decimal"
                                  value={line.unit_price}
                                  onChange={(e) =>
                                    updateLine(line.key, { unit_price: e.target.value })
                                  }
                                  disabled={readOnly}
                                  placeholder="0.00"
                                />
                              </TableCell>
                              <TableCell className="align-top">
                                <Badge
                                  variant="outline"
                                  className={`text-[10px] ${matchBadge[line.match_status]}`}
                                >
                                  {line.match_status}
                                </Badge>
                                {line.notes && (
                                  <p className="mt-1 max-w-[120px] text-[10px] text-muted-foreground">
                                    {line.notes}
                                  </p>
                                )}
                              </TableCell>
                              <TableCell className="align-top">
                                {canEdit && isDraft && (
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 text-destructive"
                                    onClick={() => removeLine(line.key)}
                                    aria-label="Remove line"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>#</TableHead>
                          <TableHead>Product</TableHead>
                          <TableHead>Variant</TableHead>
                          <TableHead className="text-right">Qty</TableHead>
                          <TableHead>Unit</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {lines.map((line, index) => {
                          const product = products.find((p) => p.id === line.product_id);
                          const sub = subProducts.find((s) => s.id === line.sub_product_id);
                          return (
                            <TableRow key={line.key}>
                              <TableCell>{index + 1}</TableCell>
                              <TableCell>
                                {line.confirmed_product_name ||
                                  product?.name ||
                                  line.raw_description ||
                                  "—"}
                                <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                                  {line.confirmed_product_code || product?.code || line.raw_code}
                                </span>
                              </TableCell>
                              <TableCell>
                                {line.confirmed_sub_product_name || sub?.name || "—"}
                              </TableCell>
                              <TableCell className="text-right">{line.quantity || "—"}</TableCell>
                              <TableCell>{line.unit || product?.unit || "—"}</TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>

            {!displayDocs.length && !documentsLoading && !documentsError && canEdit && isDraft && (
              <Card className="glass border-warning/40">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <AlertTriangle className="h-4 w-4 text-warning" />
                    Original PDF not attached yet
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    The draft was created but the PDF did not finish uploading. Attach it before
                    confirmation.
                  </p>
                  {uploadFailure && (
                    <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                      Last upload error: {uploadFailure}
                    </p>
                  )}
                  <Input
                    ref={attachRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={(e) => setAttachFile(e.target.files?.[0] ?? null)}
                    disabled={attachBusy}
                  />
                  <Button onClick={handleAttach} disabled={!attachFile || attachBusy}>
                    {attachBusy ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="mr-2 h-4 w-4" />
                    )}
                    Attach PDF
                  </Button>
                </CardContent>
              </Card>
            )}

            {canEdit && isDraft && displayDocs.length > 0 && !pdfVerified && (
              <Card className="glass border-warning/40">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <ShieldCheck className="h-4 w-4 text-warning" />
                    Original PDF not verified yet
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <p className="text-sm text-muted-foreground">
                    The original PDF must pass server-side byte verification (PDF signature and
                    SHA-256) before the order can be confirmed. Confirmation is blocked until
                    verification succeeds.
                  </p>
                </CardContent>
              </Card>
            )}
          </div>

          <div ref={pdfSectionRef} id="order-pdf" className="space-y-4">
            <IncomingPoPdfViewer
              documents={displayDocs}
              title={displayDocsAreRoot ? "Original PDF (root order)" : "Order PDF"}
              emptyMessage={
                isAccounts
                  ? "No PDF is available for this confirmed order."
                  : "No PDF is registered for this draft yet."
              }
              hint={
                displayDocsAreRoot
                  ? "This revision has no PDF of its own yet. The viewer shows the original confirmed PDF from the root order; no other order or document is substituted."
                  : undefined
              }
              documentsLoading={documentsLoading}
              documentsError={documentsError}
              onEdit={canEdit && (isDraft || isConfirmed) ? handleEdit : undefined}
              editLabel={isConfirmed ? "Edit (create revision)" : "Edit details"}
              editBusy={isConfirmed ? revisionMutation.isPending : false}
            />

            {!isAccounts && (
              <Card className="glass">
                <CardHeader className="flex flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <ShieldCheck className="h-4 w-4 text-primary" />
                    Extraction review
                  </CardTitle>
                  <Button variant="ghost" size="sm" onClick={() => setRawOpen((v) => !v)}>
                    {rawOpen ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </Button>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="outline">{order.extraction_status}</Badge>
                    <Badge variant="outline">{order.extraction_source}</Badge>
                    {extractionPayload.parser && (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {extractionPayload.parser}
                      </Badge>
                    )}
                    {extractionPayload.page_count != null && (
                      <Badge variant="outline">
                        {String(extractionPayload.page_count)} page(s)
                      </Badge>
                    )}
                    {extractionPayload.scanned_likely && (
                      <Badge variant="outline" className="text-warning border-warning/40">
                        scanned / no text layer
                      </Badge>
                    )}
                  </div>

                  {extractionWarnings.length > 0 && (
                    <ul className="space-y-1 rounded-lg bg-warning/5 p-3 text-xs text-warning">
                      {extractionWarnings.map((warning, index) => (
                        <li key={index}>• {warning}</li>
                      ))}
                    </ul>
                  )}

                  <p className="text-xs text-muted-foreground">
                    Extracted values are advisory. Correct the fields and lines above before
                    confirmation. Raw extraction is preserved separately and is never overwritten.
                  </p>

                  {rawOpen && (
                    <div className="space-y-2">
                      <p className="text-xs font-medium">Raw extracted text</p>
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-background/60 p-3 text-[11px] text-muted-foreground">
                        {extractionPayload.text || "No text layer extracted."}
                      </pre>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <Card className="glass">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <History className="h-4 w-4 text-primary" />
                  Revision history
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {chain.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No history available.</p>
                ) : (
                  chain.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigate(`/incoming-production-orders/${item.id}`)}
                      className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                        item.id === order.id
                          ? "border-primary/40 bg-primary/5"
                          : "border-border/60 hover:bg-secondary/40"
                      }`}
                    >
                      <span>
                        <span className="font-medium">
                          {item.revision_of ? `Revision ${item.revision_no}` : "Original"}
                        </span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {item.po_number || "no PO number"}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        <Badge variant="outline" className={statusClass(item.status)}>
                          {statusLabel[item.status]}
                        </Badge>
                        <span className="text-[10px] text-muted-foreground">
                          {item.confirmed_at
                            ? fmtDate(item.confirmed_at)
                            : fmtDate(item.created_at)}
                        </span>
                      </span>
                    </button>
                  ))
                )}
                {rootOrder && (
                  <p className="pt-1 text-[11px] text-muted-foreground">
                    Root confirmed order:{" "}
                    <button
                      type="button"
                      className="text-primary underline-offset-2 hover:underline"
                      onClick={() => navigate(`/incoming-production-orders/${rootOrder.id}`)}
                    >
                      {rootOrder.po_number || rootOrder.id.slice(0, 8)}
                    </button>
                  </p>
                )}
              </CardContent>
            </Card>

            {!isAccounts && (
              <Card className="glass">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Clock className="h-4 w-4 text-primary" />
                    Audit trail
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {audit.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No audit entries yet.</p>
                  ) : (
                    audit.map((entry: IncomingOrderAudit) => (
                      <div key={entry.id} className="border-l-2 border-primary/30 pl-3 text-xs">
                        <p className="font-medium text-foreground">{entry.action}</p>
                        <p className="text-muted-foreground">
                          {entry.actor_name || "Unknown"}
                          {entry.actor_role ? ` · ${entry.actor_role}` : ""} ·{" "}
                          {new Date(entry.created_at).toLocaleString()}
                        </p>
                        {entry.reason && (
                          <p className="mt-1 text-destructive">Reason: {entry.reason}</p>
                        )}
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-muted-foreground">
          <span>Created {fmtDate(order.created_at)}</span>
          <span>Uploaded {fmtDate(order.uploaded_at)}</span>
          {order.last_edited_at && <span>Last edited {fmtDate(order.last_edited_at)}</span>}
          {order.confirmed_at && (
            <span>
              Confirmed {fmtDate(order.confirmed_at)}
              {order.confirmed_by ? ` · ${order.confirmed_by.slice(0, 8)}` : ""}
            </span>
          )}
          {order.rejected_at && <span>Rejected {fmtDate(order.rejected_at)}</span>}
          <span>Edits: {order.edit_count}</span>
        </div>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this draft</DialogTitle>
            <DialogDescription>
              The PDF and rejection reason are retained. Rejected orders are hidden from Accounts.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Why is this Production Order being rejected?"
            rows={4}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleReject}
              disabled={rejectMutation.isPending || !rejectReason.trim()}
            >
              {rejectMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reject draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={replaceOpen} onOpenChange={setReplaceOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Replace Production Order PDF</DialogTitle>
            <DialogDescription>
              Upload a replacement PDF. The previous document is preserved in the audit trail and,
              for confirmed orders, a new revision is created. The replacement must pass server-side
              verification before the order can be confirmed.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              ref={replaceRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => setReplaceFile(e.target.files?.[0] ?? null)}
              disabled={replaceMutation.isPending}
            />
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setReplaceOpen(false)}
                disabled={replaceMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                onClick={() => void handleReplace()}
                disabled={!replaceFile || replaceMutation.isPending}
              >
                {replaceMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="mr-2 h-4 w-4" />
                )}
                Replace PDF
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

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
