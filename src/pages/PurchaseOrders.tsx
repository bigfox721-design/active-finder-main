import { useMemo, useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import { toast } from "sonner";
import type {
  PurchaseOrder,
  PaymentStatus,
  PaymentMethod,
  PurchaseBill,
  PurchaseBillStatus,
} from "@/lib/types";
import type { Supplier } from "@/lib/types";
import {
  FileText,
  Loader2,
  Send,
  CheckCircle2,
  XCircle,
  Package,
  AlertTriangle,
  Filter,
  Plus,
  Eye,
  Truck,
  Upload,
  Download,
  CreditCard,
  FileCheck,
  Clock,
  CircleDollarSign,
  Check,
  Ban,
  Receipt,
  Landmark,
} from "lucide-react";

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  draft: { label: "Draft", color: "bg-gray-500/10 text-gray-500 border-gray-200", icon: FileText },
  sent: { label: "Sent", color: "bg-blue-500/10 text-blue-500 border-blue-200", icon: Send },
  proforma_uploaded: {
    label: "PI Uploaded",
    color: "bg-indigo-500/10 text-indigo-500 border-indigo-200",
    icon: FileCheck,
  },
  confirmed: {
    label: "Confirmed",
    color: "bg-purple-500/10 text-purple-500 border-purple-200",
    icon: CheckCircle2,
  },
  partially_received: {
    label: "Partially Received",
    color: "bg-orange-500/10 text-orange-500 border-orange-200",
    icon: AlertTriangle,
  },
  fully_received: {
    label: "Fully Received",
    color: "bg-green-500/10 text-green-600 border-green-200",
    icon: Package,
  },
  cancelled: {
    label: "Cancelled",
    color: "bg-red-500/10 text-red-500 border-red-200",
    icon: XCircle,
  },
};

const PAYMENT_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  pending: {
    label: "Payment Pending",
    color: "bg-gray-500/10 text-gray-500 border-gray-200",
    icon: Clock,
  },
  submitted: {
    label: "Payment Submitted",
    color: "bg-yellow-500/10 text-yellow-600 border-yellow-200",
    icon: CreditCard,
  },
  approved: {
    label: "Payment Approved",
    color: "bg-green-500/10 text-green-600 border-green-200",
    icon: CheckCircle2,
  },
  rejected: {
    label: "Payment Rejected",
    color: "bg-red-500/10 text-red-500 border-red-200",
    icon: XCircle,
  },
  completed: {
    label: "Payment Completed",
    color: "bg-emerald-500/10 text-emerald-600 border-emerald-200",
    icon: CheckCircle2,
  },
};

type PurchaseOrderRow = PurchaseOrder & {
  supplier?: { name: string; phone: string | null } | null;
  raw_material?: { name: string; unit: string | null } | null;
  purchase_request?: { quantity: number; status: string } | null;
};

type EligiblePR = {
  id: string;
  quantity: number;
  unit: string;
  received_qty: number;
  status: string;
  raw_material_id: string;
  product_id: string | null;
  branch_id: string;
  raw_material?: { name: string; unit: string | null } | null;
  product?: { name: string } | null;
};

export default function PurchaseOrdersPage() {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  const { role } = useRole();
  const isPurchaseOrManager = role?.role === "purchase" || role?.role === "manager";
  const isPurchase = role?.role === "purchase";
  const isAccounts = role?.role === "accounts";
  const isManager = role?.role === "manager";

  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Create PO dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedPrId, setSelectedPrId] = useState("");
  const [selectedSupplierId, setSelectedSupplierId] = useState("");
  const [poQty, setPoQty] = useState("");
  const [poNotes, setPoNotes] = useState("");

  // View PO dialog
  const [viewOpen, setViewOpen] = useState(false);
  const [viewingOrder, setViewingOrder] = useState<PurchaseOrderRow | null>(null);

  // Receive goods dialog
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receivingOrder, setReceivingOrder] = useState<PurchaseOrderRow | null>(null);
  const [receiveQty, setReceiveQty] = useState("");
  const [receiveNotes, setReceiveNotes] = useState("");

  // Upload PI dialog
  const [piUploadOpen, setPiUploadOpen] = useState(false);
  const [piPoId, setPiPoId] = useState("");
  const [piNumber, setPiNumber] = useState("");
  const [piDate, setPiDate] = useState("");
  const [piUnitPrice, setPiUnitPrice] = useState("");
  const [piTax, setPiTax] = useState("0");
  const [piDeliveryDate, setPiDeliveryDate] = useState("");
  const [piNotes, setPiNotes] = useState("");
  const [piFile, setPiFile] = useState<File | null>(null);
  const piFileRef = useRef<HTMLInputElement>(null);

  // Payment approval dialog
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const [paymentAction, setPaymentAction] = useState<"approve" | "reject">("approve");
  const [paymentPoId, setPaymentPoId] = useState("");
  const [paymentNotes, setPaymentNotes] = useState("");

  // Record payment dialog
  const [recordPaymentOpen, setRecordPaymentOpen] = useState(false);
  const [recordPoId, setRecordPoId] = useState("");
  const [recordAmount, setRecordAmount] = useState("");
  const [recordDate, setRecordDate] = useState("");
  const [recordMethod, setRecordMethod] = useState<PaymentMethod>("bank_transfer");
  const [recordReference, setRecordReference] = useState("");
  const [recordPaymentNotes, setRecordPaymentNotes] = useState("");

  // Purchase Bill dialog
  const [billDialogOpen, setBillDialogOpen] = useState(false);
  const [billPoId, setBillPoId] = useState("");
  const [billGrId, setBillGrId] = useState("");
  const [billInvoiceNumber, setBillInvoiceNumber] = useState("");
  const [billInvoiceDate, setBillInvoiceDate] = useState("");
  const [billInvoiceAmount, setBillInvoiceAmount] = useState("");
  const [billTaxPercent, setBillTaxPercent] = useState("0");
  const [billTotalAmount, setBillTotalAmount] = useState("");
  const [billDueDate, setBillDueDate] = useState("");
  const [billInvoicedQty, setBillInvoicedQty] = useState("");
  const [billPaymentReference, setBillPaymentReference] = useState("");
  const [billPaymentNotes, setBillPaymentNotes] = useState("");
  const [billNotes, setBillNotes] = useState("");
  const [billFile, setBillFile] = useState<File | null>(null);
  const billFileRef = useRef<HTMLInputElement>(null);

  // ── Queries ──────────────────────────────────────────────

  const { data: orders = [], isLoading } = useQuery({
    queryKey: ["purchase_orders", branchId, statusFilter],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("purchase_orders")
        .select(
          "*, supplier:suppliers(name, phone), raw_material:raw_materials(name, unit), purchase_request:purchase_requests(quantity, status)",
        )
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      if (statusFilter !== "all") q = q.eq("status", statusFilter);
      const { data, error } = await q;
      if (error) throw error;
      return data as PurchaseOrderRow[];
    },
  });

  const { data: eligiblePRs = [] } = useQuery({
    queryKey: ["eligible_prs_for_po", branchId],
    enabled: createOpen && !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("purchase_requests")
        .select(
          "id, quantity, unit, received_qty, status, raw_material_id, product_id, branch_id, raw_material:raw_material_id(name, unit), product:product_id(name)",
        )
        .eq("branch_id", branchId!)
        .in("status", ["approved", "purchased"])
        .order("created_at", { ascending: false });
      if (error) throw error;
      const rows = (data ?? []) as EligiblePR[];

      // Fetch active PO counts for each PR to calculate remaining to order
      const prIds = rows.map((r) => r.id);
      if (prIds.length === 0) return [];

      const { data: poData } = await (supabase as any)
        .from("purchase_orders")
        .select("purchase_request_id, quantity")
        .in("purchase_request_id", prIds)
        .not("status", "eq", "cancelled");

      const poQtyByPr: Record<string, number> = {};
      (poData ?? []).forEach((po: any) => {
        poQtyByPr[po.purchase_request_id] = (poQtyByPr[po.purchase_request_id] ?? 0) + po.quantity;
      });

      return rows.filter((r) => {
        const totalOrdered = poQtyByPr[r.id] ?? 0;
        return r.quantity - totalOrdered > 0;
      });
    },
  });

  const { data: suppliers = [] } = useQuery({
    queryKey: ["suppliers"],
    enabled: createOpen,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("suppliers")
        .select("*")
        .eq("status", "active")
        .order("name");
      if (error) throw error;
      return data as Supplier[];
    },
  });

  // ── Mutations ────────────────────────────────────────────

  const updateStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { data, error } = await (supabase as any).rpc("update_po_status", {
        p_po_id: id,
        p_new_status: status,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("PO status updated");
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      qc.invalidateQueries({ queryKey: ["purchase_requests"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to update status"),
  });

  const createPoMutation = useMutation({
    mutationFn: async () => {
      if (!selectedPrId) throw new Error("Select a purchase request");
      if (!selectedSupplierId) throw new Error("Select a supplier");
      const qty = Number(poQty);
      if (!qty || qty <= 0) throw new Error("Quantity must be greater than 0");

      const pr = eligiblePRs.find((r) => r.id === selectedPrId);
      if (!pr) throw new Error("Purchase request not found");

      // Calculate remaining to order (quantity - total ordered across active POs)
      const { data: activePOs } = await (supabase as any)
        .from("purchase_orders")
        .select("quantity")
        .eq("purchase_request_id", selectedPrId)
        .not("status", "eq", "cancelled");
      const totalOrdered = (activePOs ?? []).reduce(
        (sum: number, po: any) => sum + (po.quantity ?? 0),
        0,
      );
      const remaining = pr.quantity - totalOrdered;

      if (qty > remaining) {
        throw new Error(`Quantity ${qty} exceeds remaining ${remaining} ${pr.unit}`);
      }

      const { data, error } = await (supabase as any).rpc("create_purchase_order", {
        p_purchase_request_id: selectedPrId,
        p_supplier_id: selectedSupplierId,
        p_quantity: qty,
        p_notes: poNotes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data: any) => {
      const poId = typeof data === "string" ? data : data?.po_id;
      const poNumber = data?.po_number ?? "Unknown";

      try {
        const pr = eligiblePRs.find((r) => r.id === selectedPrId);
        const materialName = pr?.raw_material?.name ?? "Unknown Material";
        const productName = pr?.product?.name ?? "N/A";
        const supplier = suppliers.find((s) => s.id === selectedSupplierId);
        const supplierName = supplier?.name ?? "Unknown Supplier";
        const prUnit = pr?.unit ?? "units";
        const poBranchId = pr?.branch_id ?? branchId;

        await (supabase as any).rpc("create_notification", {
          p_branch_id: poBranchId,
          p_type: "purchase_order",
          p_title: "New Purchase Order",
          p_message: `PO ${poNumber} created for ${materialName} — ${poQty} ${prUnit} — Supplier: ${supplierName}`,
          p_reference_id: poId,
          p_target_role: "purchase",
          p_priority: "INFO",
          p_module: "purchase",
        });

        await (supabase as any).rpc("create_notification", {
          p_branch_id: poBranchId,
          p_type: "purchase_order",
          p_title: "New Purchase Order Created",
          p_message: `PO ${poNumber} created for ${materialName} — ${poQty} ${prUnit} — Supplier: ${supplierName}. Proforma Invoice required for payment processing.`,
          p_reference_id: poId,
          p_target_role: "accounts",
          p_priority: "INFO",
          p_module: "purchase",
        });

        if (supplier?.phone) {
          const waMessage = [
            `📦 *New Purchase Order*`,
            ``,
            `PO Number: ${poNumber}`,
            `Material: ${materialName}${productName !== "N/A" ? ` (${productName})` : ""}`,
            `Quantity: ${poQty} ${prUnit}`,
            supplierName ? `Supplier: ${supplierName}` : "",
            poNotes ? `Notes: ${poNotes}` : "",
            ``,
            `Please share your Proforma Invoice at the earliest.`,
          ]
            .filter(Boolean)
            .join("\n");

          const { error: queueError } = await (supabase as any).from("whatsapp_queue").insert({
            recipient_phone: supplier.phone,
            recipient_name: supplierName,
            message_type: "purchase_order",
            message_content: waMessage,
            template_name: "purchase_order_to_supplier",
            template_params: {
              po_id: poId,
              po_number: poNumber,
              material: materialName,
              quantity: poQty,
            },
            branch_id: poBranchId,
            reference_id: poId,
            status: "pending",
          });

          if (queueError) {
            console.error("Supplier WhatsApp queue insert failed:", queueError);
            toast.warning(
              "Purchase Order created, but supplier WhatsApp notification could not be queued.",
            );
          }
        } else {
          toast.warning(
            "Purchase Order created, but this supplier has no WhatsApp number configured.",
          );
        }
      } catch (err) {
        console.error("PO post-creation notification error:", err);
      }

      toast.success(`Purchase Order ${poNumber} created successfully`);
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      qc.invalidateQueries({ queryKey: ["purchase_requests"] });
      qc.invalidateQueries({ queryKey: ["eligible_prs_for_po"] });
      qc.invalidateQueries({ queryKey: ["whatsapp_queue"] });
      setCreateOpen(false);
      resetCreateForm();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to create purchase order"),
  });

  const receiveGoodsMutation = useMutation({
    mutationFn: async () => {
      if (!receivingOrder) throw new Error("No order selected");
      const qty = Number(receiveQty);
      if (!qty || qty <= 0) throw new Error("Quantity must be greater than 0");
      const remaining = receivingOrder.quantity - receivingOrder.received_qty;
      if (qty > remaining) {
        throw new Error(`Quantity ${qty} exceeds remaining ${remaining} ${receivingOrder.unit}`);
      }

      let receiptId: string | null = null;
      const { data, error } = await (supabase as any).rpc("receive_po_goods", {
        p_po_id: receivingOrder.id,
        p_quantity: qty,
        p_notes: receiveNotes || null,
      });
      if (error) throw error;
      receiptId = typeof data === "string" ? data : data?.receipt_id;

      if (!receiptId) throw new Error("Failed to create receipt");

      const { error: confirmErr } = await (supabase as any).rpc("confirm_receipt", {
        p_receipt_id: receiptId,
      });
      if (confirmErr) throw confirmErr;

      return { receiptId };
    },
    onSuccess: () => {
      toast.success("Goods received — stock updated");
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      qc.invalidateQueries({ queryKey: ["purchase_requests"] });
      qc.invalidateQueries({ queryKey: ["raw_material_stock"] });
      setReceiveOpen(false);
      setReceivingOrder(null);
      setReceiveQty("");
      setReceiveNotes("");
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to receive goods"),
  });

  // ── Proforma Invoice Upload Mutation ──────────────────────

  const uploadPiMutation = useMutation({
    mutationFn: async () => {
      if (!piPoId) throw new Error("No Purchase Order selected");
      if (!piNumber.trim()) throw new Error("Proforma Invoice number is required");
      if (!piDate) throw new Error("Proforma Invoice date is required");
      const up = Number(piUnitPrice);
      if (!up || up <= 0) throw new Error("Unit Price must be greater than 0");
      const tax = Number(piTax) || 0;

      let piUrl: string | null = null;

      // Upload file if provided
      if (piFile) {
        const ext = piFile.name.split(".").pop() ?? "pdf";
        const filePath = `proforma-invoices/${piPoId}/pi-${Date.now()}.${ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("proforma-invoices")
          .upload(filePath, piFile, { contentType: piFile.type });
        if (uploadErr) throw new Error(`File upload failed: ${uploadErr.message}`);

        const { data: urlData } = supabase.storage.from("proforma-invoices").getPublicUrl(filePath);
        piUrl = urlData?.publicUrl ?? null;
      }

      const { data, error } = await (supabase as any).rpc("upload_proforma_invoice", {
        p_po_id: piPoId,
        p_proforma_number: piNumber.trim(),
        p_proforma_date: piDate,
        p_unit_price: up,
        p_tax_percent: tax,
        p_expected_delivery_date: piDeliveryDate || null,
        p_proforma_url: piUrl,
        p_notes: piNotes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      const isReplacement = data?.is_replacement;
      toast.success(isReplacement ? "Proforma Invoice updated" : "Proforma Invoice uploaded");
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      setPiUploadOpen(false);
      resetPiForm();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to upload Proforma Invoice"),
  });

  // ── Payment Submit Mutation ───────────────────────────────

  const submitPaymentMutation = useMutation({
    mutationFn: async ({ poId, notes }: { poId: string; notes?: string }) => {
      const { data, error } = await (supabase as any).rpc("submit_payment_request", {
        p_po_id: poId,
        p_notes: notes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Payment request submitted to Manager");
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to submit payment request"),
  });

  // ── Payment Approve/Reject Mutation ───────────────────────

  const approvePaymentMutation = useMutation({
    mutationFn: async ({
      poId,
      approve,
      notes,
    }: {
      poId: string;
      approve: boolean;
      notes?: string;
    }) => {
      const { data, error } = await (supabase as any).rpc("approve_payment", {
        p_po_id: poId,
        p_approve: approve,
        p_notes: notes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      const status = data?.payment_status;
      toast.success(status === "approved" ? "Payment approved" : "Payment rejected");
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      setPaymentDialogOpen(false);
      setPaymentNotes("");
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to process payment"),
  });

  // ── Record Payment Mutation ────────────────────────────────

  const recordPaymentMutation = useMutation({
    mutationFn: async () => {
      if (!recordPoId) throw new Error("No Purchase Order selected");
      const amount = Number(recordAmount);
      if (!amount || amount <= 0) throw new Error("Payment amount must be greater than 0");
      if (!recordDate) throw new Error("Payment date is required");

      const { data, error } = await (supabase as any).rpc("record_payment", {
        p_po_id: recordPoId,
        p_payment_amount: amount,
        p_payment_date: recordDate,
        p_payment_method: recordMethod,
        p_payment_reference: recordReference || null,
        p_payment_notes: recordPaymentNotes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Payment recorded successfully");
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      setRecordPaymentOpen(false);
      resetRecordPaymentForm();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to record payment"),
  });

  // ── Purchase Bills Query ──────────────────────────────────

  const { data: purchaseBills = [] } = useQuery({
    queryKey: ["purchase_bills", viewingOrder?.id],
    enabled: !!viewingOrder?.id,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("purchase_bills")
        .select("*")
        .eq("purchase_order_id", viewingOrder!.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as PurchaseBill[];
    },
  });

  // ── Goods Receipts for PO (for bill creation) ─────────────

  const { data: poReceipts = [] } = useQuery({
    queryKey: ["raw_material_receipts", "for_bill", viewingOrder?.id],
    enabled: !!viewingOrder?.id && billDialogOpen,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("raw_material_receipts")
        .select("id, receipt_number, quantity_received, created_at, status")
        .eq("purchase_order_id", viewingOrder!.id)
        .eq("status", "confirmed")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as {
        id: string;
        receipt_number: string | null;
        quantity_received: number;
        created_at: string;
        status: string;
      }[];
    },
  });

  // ── Create Purchase Bill Mutation ─────────────────────────

  const createBillMutation = useMutation({
    mutationFn: async () => {
      if (!billPoId) throw new Error("No Purchase Order selected");
      if (!billInvoiceNumber.trim()) throw new Error("Supplier invoice number is required");
      if (!billInvoiceDate) throw new Error("Invoice date is required");
      const invoiceAmt = Number(billInvoiceAmount);
      if (!invoiceAmt || invoiceAmt < 0)
        throw new Error("Invoice amount must be a valid positive number");
      const totalAmt = Number(billTotalAmount);
      if (!totalAmt || totalAmt < 0)
        throw new Error("Total amount must be a valid positive number");

      // Upload document if provided
      let docUrl = null;
      if (billFile) {
        const ext = billFile.name.split(".").pop() ?? "pdf";
        const path = `supplier-invoices/${billPoId}/${Date.now()}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from("supplier-invoices")
          .upload(path, billFile, { contentType: billFile.type, upsert: false });
        if (uploadError) throw new Error(`Document upload failed: ${uploadError.message}`);
        const { data: urlData } = supabase.storage.from("supplier-invoices").getPublicUrl(path);
        docUrl = urlData?.publicUrl ?? path;
      }

      const { data, error } = await (supabase as any).rpc("create_purchase_bill", {
        p_purchase_order_id: billPoId,
        p_goods_receipt_id: billGrId || null,
        p_supplier_invoice_number: billInvoiceNumber.trim(),
        p_supplier_invoice_date: billInvoiceDate,
        p_invoice_amount: invoiceAmt,
        p_tax_percent: Number(billTaxPercent) || 0,
        p_total_amount: totalAmt,
        p_due_date: billDueDate || null,
        p_invoiced_qty: billInvoicedQty ? Number(billInvoicedQty) : null,
        p_payment_reference: billPaymentReference || null,
        p_payment_notes: billPaymentNotes || null,
        p_invoice_document_url: docUrl,
        p_notes: billNotes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      if (data?.quantity_mismatch) {
        toast.warning(
          `Bill created with quantity mismatch! Invoiced qty differs from received qty.`,
        );
      } else {
        toast.success(`Purchase Bill ${data?.bill_number} created as draft.`);
      }
      qc.invalidateQueries({ queryKey: ["purchase_bills"] });
      qc.invalidateQueries({ queryKey: ["purchase_orders"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      setBillDialogOpen(false);
      resetBillForm();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to create purchase bill"),
  });

  // ── Finalize Purchase Bill Mutation ───────────────────────

  const finalizeBillMutation = useMutation({
    mutationFn: async (billId: string) => {
      const { data, error } = await (supabase as any).rpc("finalize_purchase_bill", {
        p_bill_id: billId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      toast.success(`Purchase Bill ${data?.bill_number} finalized.`);
      qc.invalidateQueries({ queryKey: ["purchase_bills"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to finalize purchase bill"),
  });

  // ── Helpers ──────────────────────────────────────────────

  const resetCreateForm = () => {
    setSelectedPrId("");
    setSelectedSupplierId("");
    setPoQty("");
    setPoNotes("");
  };

  const resetPiForm = () => {
    setPiPoId("");
    setPiNumber("");
    setPiDate("");
    setPiUnitPrice("");
    setPiTax("0");
    setPiDeliveryDate("");
    setPiNotes("");
    setPiFile(null);
    if (piFileRef.current) piFileRef.current.value = "";
  };

  const openCreateDialog = () => {
    resetCreateForm();
    setCreateOpen(true);
  };

  const openReceiveDialog = (order: PurchaseOrderRow) => {
    setReceivingOrder(order);
    setReceiveQty(String(order.quantity - order.received_qty));
    setReceiveNotes("");
    setReceiveOpen(true);
  };

  const openPiUploadDialog = (order: PurchaseOrderRow) => {
    setPiPoId(order.id);
    // Pre-fill from existing PI if replacing
    setPiNumber(order.proforma_invoice_number ?? "");
    setPiDate(order.proforma_invoice_date ?? "");
    setPiUnitPrice(order.unit_price > 0 ? String(order.unit_price) : "");
    setPiTax(order.tax_percent > 0 ? String(order.tax_percent) : "0");
    setPiDeliveryDate(order.expected_delivery_date ?? "");
    setPiNotes("");
    setPiFile(null);
    if (piFileRef.current) piFileRef.current.value = "";
    setPiUploadOpen(true);
  };

  const openPaymentDialog = (poId: string, action: "approve" | "reject") => {
    setPaymentPoId(poId);
    setPaymentAction(action);
    setPaymentNotes("");
    setPaymentDialogOpen(true);
  };

  const resetRecordPaymentForm = () => {
    setRecordPoId("");
    setRecordAmount("");
    setRecordDate("");
    setRecordMethod("bank_transfer");
    setRecordReference("");
    setRecordPaymentNotes("");
  };

  const openRecordPaymentDialog = (order: PurchaseOrderRow) => {
    setRecordPoId(order.id);
    setRecordAmount(order.total_amount > 0 ? String(order.total_amount) : "");
    setRecordDate(new Date().toISOString().split("T")[0]);
    setRecordMethod("bank_transfer");
    setRecordReference("");
    setRecordPaymentNotes("");
    setRecordPaymentOpen(true);
  };

  const handlePaymentSubmit = () => {
    if (paymentAction === "approve") {
      approvePaymentMutation.mutate({
        poId: paymentPoId,
        approve: true,
        notes: paymentNotes || undefined,
      });
    } else {
      approvePaymentMutation.mutate({
        poId: paymentPoId,
        approve: false,
        notes: paymentNotes || undefined,
      });
    }
  };

  const resetBillForm = () => {
    setBillPoId("");
    setBillGrId("");
    setBillInvoiceNumber("");
    setBillInvoiceDate("");
    setBillInvoiceAmount("");
    setBillTaxPercent("0");
    setBillTotalAmount("");
    setBillDueDate("");
    setBillInvoicedQty("");
    setBillPaymentReference("");
    setBillPaymentNotes("");
    setBillNotes("");
    setBillFile(null);
    if (billFileRef.current) billFileRef.current.value = "";
  };

  const openBillDialog = (order: PurchaseOrderRow) => {
    setBillPoId(order.id);
    setBillGrId("");
    setBillInvoiceNumber("");
    setBillInvoiceDate(new Date().toISOString().split("T")[0]);
    setBillInvoiceAmount(order.total_amount > 0 ? String(order.total_amount) : "");
    setBillTaxPercent(order.tax_percent > 0 ? String(order.tax_percent) : "0");
    setBillTotalAmount(order.total_amount > 0 ? String(order.total_amount) : "");
    setBillDueDate("");
    setBillInvoicedQty(String(order.received_qty ?? order.quantity));
    setBillPaymentReference("");
    setBillPaymentNotes("");
    setBillNotes("");
    setBillFile(null);
    if (billFileRef.current) billFileRef.current.value = "";
    setBillDialogOpen(true);
  };

  const selectedPR = eligiblePRs.find((r) => r.id === selectedPrId);
  const prRemaining = selectedPR ? selectedPR.quantity - (selectedPR.received_qty ?? 0) : 0;

  const stats = useMemo(() => {
    const draft = orders.filter((o) => o.status === "draft").length;
    const sent = orders.filter((o) => o.status === "sent").length;
    const piUploaded = orders.filter((o) => o.status === "proforma_uploaded").length;
    const confirmed = orders.filter((o) => o.status === "confirmed").length;
    const partial = orders.filter((o) => o.status === "partially_received").length;
    const fully = orders.filter((o) => o.status === "fully_received").length;
    const cancelled = orders.filter((o) => o.status === "cancelled").length;
    return { draft, sent, piUploaded, confirmed, partial, fully, cancelled, total: orders.length };
  }, [orders]);

  // ── Render ───────────────────────────────────────────────

  return (
    <AppShell>
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
            <FileText className="h-5 w-5" />
          </div>
          <div>
            <PageTitle>
              Purchase <span className="text-gradient">Orders</span>
            </PageTitle>
            <p className="text-sm text-muted-foreground">Manage purchase orders lifecycle</p>
          </div>
        </div>
        {isPurchase && (
          <Button onClick={openCreateDialog} className="gap-2">
            <Plus className="h-4 w-4" />
            Create Purchase Order
          </Button>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-4 md:grid-cols-7 gap-3 mb-6">
        <Card className="p-3 text-center">
          <p className="text-xl font-bold">{stats.draft}</p>
          <p className="text-xs text-muted-foreground">Draft</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-xl font-bold text-blue-600">{stats.sent}</p>
          <p className="text-xs text-muted-foreground">Sent</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-xl font-bold text-indigo-600">{stats.piUploaded}</p>
          <p className="text-xs text-muted-foreground">PI Uploaded</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-xl font-bold text-purple-600">{stats.confirmed}</p>
          <p className="text-xs text-muted-foreground">Confirmed</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-xl font-bold text-orange-600">{stats.partial}</p>
          <p className="text-xs text-muted-foreground">Partial</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-xl font-bold text-green-600">{stats.fully}</p>
          <p className="text-xs text-muted-foreground">Fully Received</p>
        </Card>
        <Card className="p-3 text-center">
          <p className="text-xl font-bold text-red-600">{stats.cancelled}</p>
          <p className="text-xs text-muted-foreground">Cancelled</p>
        </Card>
      </div>

      {/* Filter */}
      <Card className="p-5 mb-6">
        <div className="flex items-center gap-4">
          <Filter className="h-4 w-4 text-muted-foreground" />
          <div className="w-48">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="sent">Sent</SelectItem>
                <SelectItem value="proforma_uploaded">PI Uploaded</SelectItem>
                <SelectItem value="confirmed">Confirmed</SelectItem>
                <SelectItem value="partially_received">Partially Received</SelectItem>
                <SelectItem value="fully_received">Fully Received</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="text-sm text-muted-foreground">{orders.length} order(s)</div>
        </div>
      </Card>

      {/* Orders Table */}
      <Card className="p-5">
        {isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>PO Number</TableHead>
                  <TableHead>Material</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead>PO Status</TableHead>
                  <TableHead>Payment</TableHead>
                  {isPurchaseOrManager && <TableHead className="text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((order) => {
                  const st = STATUS_CONFIG[order.status] ?? STATUS_CONFIG.draft;
                  const StatusIcon = st.icon;
                  const pst =
                    PAYMENT_CONFIG[order.payment_status ?? "pending"] ?? PAYMENT_CONFIG.pending;
                  const PaymentIcon = pst.icon;
                  const rem = order.quantity - order.received_qty;
                  return (
                    <TableRow key={order.id}>
                      <TableCell className="font-mono font-semibold">{order.po_number}</TableCell>
                      <TableCell className="font-medium">
                        {order.raw_material?.name ?? "Unknown"}
                      </TableCell>
                      <TableCell>{order.supplier?.name ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {order.quantity} {order.unit}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {order.received_qty} {order.unit}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span
                          className={rem > 0 ? "font-semibold text-orange-600" : "text-emerald-600"}
                        >
                          {rem} {order.unit}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={st.color}>
                          <StatusIcon className="h-3 w-3 mr-1" />
                          {st.label}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {order.status !== "draft" && order.status !== "cancelled" ? (
                          <Badge variant="outline" className={pst.color}>
                            <PaymentIcon className="h-3 w-3 mr-1" />
                            {pst.label}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      {isPurchaseOrManager && (
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1 flex-wrap">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs"
                              onClick={() => {
                                setViewingOrder(order);
                                setViewOpen(true);
                              }}
                            >
                              <Eye className="h-3 w-3 mr-1" />
                              View
                            </Button>

                            {order.status === "draft" && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  disabled={updateStatusMutation.isPending}
                                  onClick={() =>
                                    updateStatusMutation.mutate({
                                      id: order.id,
                                      status: "sent",
                                    })
                                  }
                                >
                                  <Send className="h-3 w-3 mr-1" />
                                  Send
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs text-red-500"
                                  disabled={updateStatusMutation.isPending}
                                  onClick={() =>
                                    updateStatusMutation.mutate({
                                      id: order.id,
                                      status: "cancelled",
                                    })
                                  }
                                >
                                  Cancel
                                </Button>
                              </>
                            )}

                            {order.status === "sent" && (
                              <>
                                {(role?.role === "purchase" || role?.role === "manager") && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    onClick={() => openPiUploadDialog(order)}
                                  >
                                    <Upload className="h-3 w-3 mr-1" />
                                    Upload PI
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs text-red-500"
                                  disabled={updateStatusMutation.isPending}
                                  onClick={() =>
                                    updateStatusMutation.mutate({
                                      id: order.id,
                                      status: "cancelled",
                                    })
                                  }
                                >
                                  Cancel
                                </Button>
                              </>
                            )}

                            {order.status === "proforma_uploaded" && (
                              <>
                                {(role?.role === "purchase" || role?.role === "manager") && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    onClick={() => openPiUploadDialog(order)}
                                  >
                                    <Upload className="h-3 w-3 mr-1" />
                                    Replace PI
                                  </Button>
                                )}
                                {role?.role === "manager" && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    disabled={updateStatusMutation.isPending}
                                    onClick={() =>
                                      updateStatusMutation.mutate({
                                        id: order.id,
                                        status: "confirmed",
                                      })
                                    }
                                  >
                                    <CheckCircle2 className="h-3 w-3 mr-1" />
                                    Confirm
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs text-red-500"
                                  disabled={updateStatusMutation.isPending}
                                  onClick={() =>
                                    updateStatusMutation.mutate({
                                      id: order.id,
                                      status: "cancelled",
                                    })
                                  }
                                >
                                  Cancel
                                </Button>
                              </>
                            )}

                            {order.status === "confirmed" &&
                              order.payment_status === "completed" && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => openReceiveDialog(order)}
                                >
                                  <Truck className="h-3 w-3 mr-1" />
                                  Receive
                                </Button>
                              )}

                            {order.status === "partially_received" &&
                              order.payment_status === "completed" && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    onClick={() => openReceiveDialog(order)}
                                  >
                                    <Truck className="h-3 w-3 mr-1" />
                                    Receive
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs text-red-500"
                                    disabled={updateStatusMutation.isPending}
                                    onClick={() =>
                                      updateStatusMutation.mutate({
                                        id: order.id,
                                        status: "cancelled",
                                      })
                                    }
                                  >
                                    Cancel
                                  </Button>
                                </>
                              )}
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
                {orders.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={isPurchaseOrManager ? 9 : 8}
                      className="text-center py-8 text-muted-foreground"
                    >
                      No purchase orders found.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {/* ─── Create PO Dialog ──────────────────────────── */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) resetCreateForm();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Create Purchase Order</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-2">
            <div className="col-span-2">
              <Label className="mb-1.5 block">Purchase Request *</Label>
              <Select
                value={selectedPrId}
                onValueChange={async (val) => {
                  setSelectedPrId(val);
                  const pr = eligiblePRs.find((r) => r.id === val);
                  if (pr) {
                    // Calculate remaining to order
                    const { data: activePOs } = await (supabase as any)
                      .from("purchase_orders")
                      .select("quantity")
                      .eq("purchase_request_id", val)
                      .not("status", "eq", "cancelled");
                    const totalOrdered = (activePOs ?? []).reduce(
                      (sum: number, po: any) => sum + (po.quantity ?? 0),
                      0,
                    );
                    setPoQty(String(pr.quantity - totalOrdered));
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select an approved purchase request" />
                </SelectTrigger>
                <SelectContent>
                  {eligiblePRs.length === 0 && (
                    <SelectItem value="__none" disabled>
                      No eligible requests
                    </SelectItem>
                  )}
                  {eligiblePRs.map((pr) => {
                    const rem = pr.quantity - (pr.received_qty ?? 0);
                    return (
                      <SelectItem key={pr.id} value={pr.id}>
                        {pr.raw_material?.name ?? "Unknown"} — {rem} {pr.unit} remaining
                        {pr.product?.name ? ` (${pr.product.name})` : ""}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {eligiblePRs.length === 0 && (
                <p className="text-xs text-muted-foreground mt-1">
                  No eligible purchase requests.{" "}
                  <a href="/purchase-requests" className="text-primary underline">
                    Go to Purchase Requests
                  </a>
                </p>
              )}
            </div>

            {selectedPR && (
              <div className="col-span-2">
                <Label className="mb-1.5 block">Material</Label>
                <Input
                  value={`${selectedPR.raw_material?.name ?? "Unknown"}${selectedPR.product?.name ? ` (${selectedPR.product.name})` : ""}`}
                  disabled
                  className="bg-muted"
                />
              </div>
            )}

            <div className="col-span-2">
              <Label className="mb-1.5 block">Supplier *</Label>
              <Select value={selectedSupplierId} onValueChange={setSelectedSupplierId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a supplier" />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name} {s.contact_person ? `(${s.contact_person})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {suppliers.length === 0 && (
                <p className="text-xs text-muted-foreground mt-1">
                  No active suppliers.{" "}
                  <a href="/suppliers" className="text-primary underline">
                    Create one
                  </a>
                </p>
              )}
            </div>

            <div>
              <Label className="mb-1.5 block">Order Quantity *</Label>
              <Input
                type="number"
                min={1}
                value={poQty}
                onChange={(e) => setPoQty(e.target.value)}
                placeholder={
                  prRemaining ? `1 – ${prRemaining} ${selectedPR?.unit ?? ""}` : "Enter quantity"
                }
              />
              {selectedPR && (
                <p className="text-xs text-muted-foreground mt-1">
                  Remaining: {prRemaining} {selectedPR.unit}
                </p>
              )}
            </div>

            <div className="col-span-2">
              <Label className="mb-1.5 block">Notes</Label>
              <Input
                value={poNotes}
                onChange={(e) => setPoNotes(e.target.value)}
                placeholder="Additional notes"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => createPoMutation.mutate()}
              disabled={
                !selectedPrId || !selectedSupplierId || !poQty || createPoMutation.isPending
              }
            >
              {createPoMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
              Create Purchase Order
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── View PO Dialog ────────────────────────────── */}
      <Dialog open={viewOpen} onOpenChange={setViewOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Purchase Order Details</DialogTitle>
          </DialogHeader>
          {viewingOrder && (
            <div className="space-y-4 text-sm">
              {/* PO Info */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-muted-foreground">PO Number</p>
                  <p className="font-mono font-semibold">{viewingOrder.po_number}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Status</p>
                  <Badge
                    variant="outline"
                    className={(STATUS_CONFIG[viewingOrder.status] ?? STATUS_CONFIG.draft).color}
                  >
                    {(() => {
                      const Icon = (STATUS_CONFIG[viewingOrder.status] ?? STATUS_CONFIG.draft).icon;
                      return <Icon className="h-3 w-3 mr-1" />;
                    })()}
                    {(STATUS_CONFIG[viewingOrder.status] ?? STATUS_CONFIG.draft).label}
                  </Badge>
                </div>
                <div>
                  <p className="text-muted-foreground">Material</p>
                  <p className="font-medium">{viewingOrder.raw_material?.name ?? "Unknown"}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Supplier</p>
                  <p>{viewingOrder.supplier?.name ?? "—"}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Ordered</p>
                  <p>
                    {viewingOrder.quantity} {viewingOrder.unit}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Received</p>
                  <p>
                    {viewingOrder.received_qty} {viewingOrder.unit}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Remaining</p>
                  <p
                    className={
                      viewingOrder.quantity - viewingOrder.received_qty > 0
                        ? "text-orange-600 font-semibold"
                        : "text-emerald-600"
                    }
                  >
                    {viewingOrder.quantity - viewingOrder.received_qty} {viewingOrder.unit}
                  </p>
                </div>
                {viewingOrder.notes && (
                  <div className="col-span-2">
                    <p className="text-muted-foreground">Notes</p>
                    <p>{viewingOrder.notes}</p>
                  </div>
                )}
              </div>

              {/* ─── Proforma Invoice Section ──────────────── */}
              {viewingOrder.status !== "draft" && viewingOrder.status !== "cancelled" && (
                <div className="border rounded-lg p-4 space-y-3 bg-muted/30">
                  <div className="flex items-center justify-between">
                    <h4 className="font-semibold flex items-center gap-2">
                      <FileCheck className="h-4 w-4 text-indigo-500" />
                      Proforma Invoice
                    </h4>
                    {!viewingOrder.proforma_invoice_url &&
                      (role?.role === "purchase" || role?.role === "manager") && (
                        <Button
                          size="sm"
                          onClick={() => {
                            setViewOpen(false);
                            openPiUploadDialog(viewingOrder);
                          }}
                        >
                          <Upload className="h-3 w-3 mr-1" />
                          Upload PI
                        </Button>
                      )}
                    {viewingOrder.proforma_invoice_url &&
                      (role?.role === "purchase" || role?.role === "manager") && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setViewOpen(false);
                            openPiUploadDialog(viewingOrder);
                          }}
                        >
                          <Upload className="h-3 w-3 mr-1" />
                          Replace PI
                        </Button>
                      )}
                  </div>

                  {!viewingOrder.proforma_invoice_url ? (
                    <div className="text-center py-4 text-muted-foreground">
                      <Clock className="h-8 w-8 mx-auto mb-2 opacity-50" />
                      <p>Proforma Invoice Pending</p>
                      <p className="text-xs mt-1">Waiting for supplier to send Proforma Invoice</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <p className="text-muted-foreground">PI Number</p>
                        <p className="font-medium">{viewingOrder.proforma_invoice_number ?? "—"}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">PI Date</p>
                        <p>{viewingOrder.proforma_invoice_date ?? "—"}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Unit Price</p>
                        <p className="font-medium">₹{Number(viewingOrder.unit_price).toFixed(2)}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Tax</p>
                        <p>{Number(viewingOrder.tax_percent)}%</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Total Amount</p>
                        <p className="font-semibold text-lg">
                          ₹{Number(viewingOrder.total_amount).toFixed(2)}
                        </p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Expected Delivery</p>
                        <p>{viewingOrder.expected_delivery_date ?? "—"}</p>
                      </div>
                      <div className="col-span-2">
                        <p className="text-muted-foreground">Document</p>
                        <a
                          href={viewingOrder.proforma_invoice_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          <Download className="h-3 w-3" />
                          View / Download Proforma Invoice
                        </a>
                      </div>
                    </div>
                  )}

                  {/* ─── Payment Status Section ─────────────── */}
                  {viewingOrder.proforma_invoice_url && (
                    <div className="border-t pt-3 mt-3 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="font-semibold flex items-center gap-2">
                          <CircleDollarSign className="h-4 w-4 text-green-500" />
                          Payment Status
                        </h4>
                        <Badge
                          variant="outline"
                          className={
                            (
                              PAYMENT_CONFIG[viewingOrder.payment_status ?? "pending"] ??
                              PAYMENT_CONFIG.pending
                            ).color
                          }
                        >
                          {(() => {
                            const PIcon = (
                              PAYMENT_CONFIG[viewingOrder.payment_status ?? "pending"] ??
                              PAYMENT_CONFIG.pending
                            ).icon;
                            return <PIcon className="h-3 w-3 mr-1" />;
                          })()}
                          {
                            (
                              PAYMENT_CONFIG[viewingOrder.payment_status ?? "pending"] ??
                              PAYMENT_CONFIG.pending
                            ).label
                          }
                        </Badge>
                      </div>

                      {/* Accounts: Submit Payment */}
                      {viewingOrder.payment_status === "pending" &&
                        (role?.role === "accounts" || role?.role === "manager") && (
                          <Button
                            size="sm"
                            onClick={() => {
                              submitPaymentMutation.mutate({
                                poId: viewingOrder.id,
                              });
                            }}
                            disabled={submitPaymentMutation.isPending}
                          >
                            {submitPaymentMutation.isPending ? (
                              <Loader2 className="h-3 w-3 animate-spin mr-1" />
                            ) : (
                              <CreditCard className="h-3 w-3 mr-1" />
                            )}
                            Submit Payment for Approval
                          </Button>
                        )}

                      {/* Manager: Approve/Reject */}
                      {viewingOrder.payment_status === "submitted" && role?.role === "manager" && (
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            className="bg-green-600 hover:bg-green-700"
                            onClick={() => openPaymentDialog(viewingOrder.id, "approve")}
                          >
                            <Check className="h-3 w-3 mr-1" />
                            Approve Payment
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-red-500"
                            onClick={() => openPaymentDialog(viewingOrder.id, "reject")}
                          >
                            <Ban className="h-3 w-3 mr-1" />
                            Reject Payment
                          </Button>
                        </div>
                      )}

                      {/* Show rejection reason */}
                      {viewingOrder.payment_status === "rejected" &&
                        viewingOrder.payment_rejection_reason && (
                          <div className="bg-red-50 border border-red-200 rounded p-2 text-sm">
                            <p className="text-red-600 font-medium">Rejection Reason:</p>
                            <p className="text-red-500">{viewingOrder.payment_rejection_reason}</p>
                          </div>
                        )}

                      {/* Resubmit after rejection */}
                      {viewingOrder.payment_status === "rejected" &&
                        (role?.role === "accounts" || role?.role === "manager") && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              submitPaymentMutation.mutate({
                                poId: viewingOrder.id,
                              });
                            }}
                            disabled={submitPaymentMutation.isPending}
                          >
                            {submitPaymentMutation.isPending ? (
                              <Loader2 className="h-3 w-3 animate-spin mr-1" />
                            ) : (
                              <CreditCard className="h-3 w-3 mr-1" />
                            )}
                            Resubmit for Approval
                          </Button>
                        )}

                      {/* Accounts: Record Payment after approval */}
                      {viewingOrder.payment_status === "approved" &&
                        (role?.role === "accounts" || role?.role === "manager") && (
                          <Button
                            size="sm"
                            className="bg-emerald-600 hover:bg-emerald-700"
                            onClick={() => {
                              setViewOpen(false);
                              openRecordPaymentDialog(viewingOrder);
                            }}
                          >
                            <Receipt className="h-3 w-3 mr-1" />
                            Record Payment
                          </Button>
                        )}

                      {/* Payment completed details */}
                      {viewingOrder.payment_status === "completed" && (
                        <div className="bg-emerald-50 border border-emerald-200 rounded p-3 space-y-2 text-sm">
                          <p className="font-medium text-emerald-700 flex items-center gap-1">
                            <CheckCircle2 className="h-4 w-4" />
                            Payment Completed
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            {viewingOrder.payment_amount != null && (
                              <div>
                                <p className="text-muted-foreground">Amount Paid</p>
                                <p className="font-semibold">
                                  ₹{Number(viewingOrder.payment_amount).toFixed(2)}
                                </p>
                              </div>
                            )}
                            {viewingOrder.payment_date && (
                              <div>
                                <p className="text-muted-foreground">Payment Date</p>
                                <p>{viewingOrder.payment_date}</p>
                              </div>
                            )}
                            {viewingOrder.payment_method && (
                              <div>
                                <p className="text-muted-foreground">Method</p>
                                <p className="capitalize">
                                  {viewingOrder.payment_method.replace("_", " ")}
                                </p>
                              </div>
                            )}
                            {viewingOrder.payment_reference && (
                              <div>
                                <p className="text-muted-foreground">Reference</p>
                                <p>{viewingOrder.payment_reference}</p>
                              </div>
                            )}
                            {viewingOrder.payment_recorded_at && (
                              <div>
                                <p className="text-muted-foreground">Recorded At</p>
                                <p>{new Date(viewingOrder.payment_recorded_at).toLocaleString()}</p>
                              </div>
                            )}
                            {viewingOrder.payment_notes && (
                              <div className="col-span-2">
                                <p className="text-muted-foreground">Notes</p>
                                <p>{viewingOrder.payment_notes}</p>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {viewingOrder.payment_submitted_at && (
                        <p className="text-xs text-muted-foreground">
                          Submitted: {new Date(viewingOrder.payment_submitted_at).toLocaleString()}
                        </p>
                      )}
                      {viewingOrder.payment_approved_at && (
                        <p className="text-xs text-muted-foreground">
                          {viewingOrder.payment_status === "approved" ? "Approved" : "Rejected"}:{" "}
                          {new Date(viewingOrder.payment_approved_at).toLocaleString()}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Payment required notice for receiving */}
                  {viewingOrder.payment_status !== "completed" &&
                    (viewingOrder.status === "confirmed" ||
                      viewingOrder.status === "partially_received") && (
                      <div className="bg-amber-50 border border-amber-200 rounded p-3 text-sm">
                        <p className="font-medium text-amber-700 flex items-center gap-1">
                          <AlertTriangle className="h-4 w-4" />
                          Payment Required Before Receiving Goods
                        </p>
                        <p className="text-xs text-amber-600 mt-1">
                          Goods can only be received after payment is completed. Current status:{" "}
                          {
                            (
                              PAYMENT_CONFIG[viewingOrder.payment_status ?? "pending"] ??
                              PAYMENT_CONFIG.pending
                            ).label
                          }
                        </p>
                      </div>
                    )}
                </div>
              )}

              {/* ─── Purchase Bill Section ──────────────── */}
              {(viewingOrder.status === "partially_received" ||
                viewingOrder.status === "fully_received" ||
                purchaseBills.length > 0) && (
                <div className="border rounded-lg p-4 space-y-3 bg-muted/30">
                  <div className="flex items-center justify-between">
                    <h4 className="font-semibold flex items-center gap-2">
                      <Landmark className="h-4 w-4 text-teal-500" />
                      Purchase Bill
                    </h4>
                    {role?.role === "accounts" && purchaseBills.length === 0 && (
                      <Button
                        size="sm"
                        onClick={() => {
                          setViewOpen(false);
                          openBillDialog(viewingOrder);
                        }}
                      >
                        <Plus className="h-3 w-3 mr-1" />
                        Create Purchase Bill
                      </Button>
                    )}
                    {role?.role === "accounts" &&
                      purchaseBills.some((b) => b.status === "draft") && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setViewOpen(false);
                            openBillDialog(viewingOrder);
                          }}
                        >
                          <Plus className="h-3 w-3 mr-1" />
                          Continue Editing
                        </Button>
                      )}
                  </div>

                  {purchaseBills.length === 0 ? (
                    <div className="text-center py-4 text-muted-foreground">
                      <Landmark className="h-8 w-8 mx-auto mb-2 opacity-50" />
                      <p>No Purchase Bill Created</p>
                      <p className="text-xs mt-1">
                        {role?.role === "accounts"
                          ? "Create a Purchase Bill after receiving the supplier's actual invoice."
                          : "Waiting for Accounts to create the Purchase Bill."}
                      </p>
                    </div>
                  ) : (
                    purchaseBills.map((bill) => {
                      const BILL_STATUS: Record<string, { label: string; color: string }> = {
                        draft: {
                          label: "Draft",
                          color: "bg-yellow-500/10 text-yellow-600 border-yellow-200",
                        },
                        finalized: {
                          label: "Finalized",
                          color: "bg-green-500/10 text-green-600 border-green-200",
                        },
                        paid: {
                          label: "Paid",
                          color: "bg-blue-500/10 text-blue-600 border-blue-200",
                        },
                      };
                      const bs = BILL_STATUS[bill.status] ?? BILL_STATUS.draft;
                      return (
                        <div key={bill.id} className="border rounded p-3 space-y-2 text-sm">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold">{bill.bill_number}</span>
                              <Badge variant="outline" className={bs.color}>
                                {bs.label}
                              </Badge>
                              {bill.quantity_mismatch && (
                                <Badge
                                  variant="outline"
                                  className="bg-amber-500/10 text-amber-600 border-amber-200"
                                >
                                  Qty Mismatch
                                </Badge>
                              )}
                            </div>
                            {role?.role === "accounts" && bill.status === "draft" && (
                              <Button
                                size="sm"
                                className="h-7 text-xs bg-green-600 hover:bg-green-700"
                                disabled={finalizeBillMutation.isPending}
                                onClick={() => finalizeBillMutation.mutate(bill.id)}
                              >
                                {finalizeBillMutation.isPending ? (
                                  <Loader2 className="h-3 w-3 animate-spin mr-1" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3 mr-1" />
                                )}
                                Finalize
                              </Button>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <p className="text-muted-foreground">Supplier Invoice #</p>
                              <p className="font-medium">{bill.supplier_invoice_number}</p>
                            </div>
                            <div>
                              <p className="text-muted-foreground">Invoice Date</p>
                              <p>{bill.supplier_invoice_date}</p>
                            </div>
                            <div>
                              <p className="text-muted-foreground">Invoice Amount</p>
                              <p>₹{Number(bill.invoice_amount).toFixed(2)}</p>
                            </div>
                            <div>
                              <p className="text-muted-foreground">Tax</p>
                              <p>{Number(bill.tax_percent)}%</p>
                            </div>
                            <div>
                              <p className="text-muted-foreground font-semibold">Total Amount</p>
                              <p className="font-semibold text-lg">
                                ₹{Number(bill.total_amount).toFixed(2)}
                              </p>
                            </div>
                            {bill.invoiced_qty != null && (
                              <div>
                                <p className="text-muted-foreground">Invoiced Qty</p>
                                <p>{bill.invoiced_qty}</p>
                              </div>
                            )}
                            {bill.due_date && (
                              <div>
                                <p className="text-muted-foreground">Due Date</p>
                                <p>{bill.due_date}</p>
                              </div>
                            )}
                            {bill.invoice_document_url && (
                              <div className="col-span-2">
                                <p className="text-muted-foreground">Document</p>
                                <a
                                  href={bill.invoice_document_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-primary hover:underline"
                                >
                                  <Download className="h-3 w-3" />
                                  View / Download Invoice
                                </a>
                              </div>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Created: {new Date(bill.created_at).toLocaleString()}
                            {bill.finalized_at &&
                              ` | Finalized: ${new Date(bill.finalized_at).toLocaleString()}`}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Upload PI Dialog ──────────────────────────── */}
      <Dialog
        open={piUploadOpen}
        onOpenChange={(open) => {
          setPiUploadOpen(open);
          if (!open) resetPiForm();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {piUnitPrice && Number(piUnitPrice) > 0
                ? "Replace Proforma Invoice"
                : "Upload Proforma Invoice"}
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-2">
            <div className="col-span-2">
              <Label className="mb-1.5 block">Proforma Invoice Number *</Label>
              <Input
                value={piNumber}
                onChange={(e) => setPiNumber(e.target.value)}
                placeholder="e.g. PI-2026-001"
              />
            </div>
            <div>
              <Label className="mb-1.5 block">Invoice Date *</Label>
              <Input type="date" value={piDate} onChange={(e) => setPiDate(e.target.value)} />
            </div>
            <div>
              <Label className="mb-1.5 block">Expected Delivery Date</Label>
              <Input
                type="date"
                value={piDeliveryDate}
                onChange={(e) => setPiDeliveryDate(e.target.value)}
              />
            </div>
            <div>
              <Label className="mb-1.5 block">Unit Price (₹) *</Label>
              <Input
                type="number"
                min={0}
                step={0.01}
                value={piUnitPrice}
                onChange={(e) => setPiUnitPrice(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <Label className="mb-1.5 block">Tax (%)</Label>
              <Input
                type="number"
                min={0}
                max={100}
                step={0.01}
                value={piTax}
                onChange={(e) => setPiTax(e.target.value)}
                placeholder="0"
              />
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Proforma Invoice Document</Label>
              <Input
                ref={piFileRef}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
                onChange={(e) => setPiFile(e.target.files?.[0] ?? null)}
                className="file:mr-3 file:py-1 file:px-3 file:rounded-md file:border-0 file:text-sm file:bg-primary/10 file:text-primary hover:file:bg-primary/20"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Supported: PDF, JPG, PNG, DOC, DOCX. Max 10MB.
              </p>
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Notes</Label>
              <Textarea
                value={piNotes}
                onChange={(e) => setPiNotes(e.target.value)}
                placeholder="Additional notes (optional)"
                rows={2}
              />
            </div>
            {/* Total preview */}
            {Number(piUnitPrice) > 0 && (
              <div className="col-span-2 text-sm text-muted-foreground bg-muted/50 rounded p-2">
                Total: ₹
                {(
                  (viewingOrder?.quantity ?? 0) *
                  Number(piUnitPrice) *
                  (1 + Number(piTax) / 100)
                ).toFixed(2)}
                {Number(piTax) > 0 && ` (incl. ${piTax}% tax)`}
                {viewingOrder && ` for ${viewingOrder.quantity} ${viewingOrder.unit}`}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPiUploadOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => uploadPiMutation.mutate()}
              disabled={!piNumber || !piDate || !piUnitPrice || uploadPiMutation.isPending}
            >
              {uploadPiMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
              Upload Proforma Invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Payment Approve/Reject Dialog ─────────────── */}
      <Dialog
        open={paymentDialogOpen}
        onOpenChange={(open) => {
          setPaymentDialogOpen(open);
          if (!open) setPaymentNotes("");
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {paymentAction === "approve" ? "Approve Payment" : "Reject Payment"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {paymentAction === "approve"
                ? "Are you sure you want to approve this payment?"
                : "Please provide a reason for rejecting this payment."}
            </p>
            {paymentAction === "reject" && (
              <div>
                <Label className="mb-1.5 block">Rejection Reason *</Label>
                <Textarea
                  value={paymentNotes}
                  onChange={(e) => setPaymentNotes(e.target.value)}
                  placeholder="Reason for rejection"
                  rows={3}
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPaymentDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant={paymentAction === "approve" ? "default" : "destructive"}
              onClick={handlePaymentSubmit}
              disabled={
                approvePaymentMutation.isPending ||
                (paymentAction === "reject" && !paymentNotes.trim())
              }
            >
              {approvePaymentMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
              )}
              {paymentAction === "approve" ? "Approve" : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Record Payment Dialog ─────────────────────── */}
      <Dialog
        open={recordPaymentOpen}
        onOpenChange={(open) => {
          setRecordPaymentOpen(open);
          if (!open) resetRecordPaymentForm();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Receipt className="h-5 w-5" />
              Record Payment
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-2">
            <div>
              <Label className="mb-1.5 block">Payment Amount (₹) *</Label>
              <Input
                type="number"
                min={0}
                step={0.01}
                value={recordAmount}
                onChange={(e) => setRecordAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <Label className="mb-1.5 block">Payment Date *</Label>
              <Input
                type="date"
                value={recordDate}
                onChange={(e) => setRecordDate(e.target.value)}
              />
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Payment Method *</Label>
              <Select
                value={recordMethod}
                onValueChange={(val) => setRecordMethod(val as PaymentMethod)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select payment method" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bank_transfer">Bank Transfer (NEFT/RTGS)</SelectItem>
                  <SelectItem value="cheque">Cheque</SelectItem>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="upi">UPI</SelectItem>
                  <SelectItem value="rtgs">RTGS</SelectItem>
                  <SelectItem value="neft">NEFT</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Transaction Reference</Label>
              <Input
                value={recordReference}
                onChange={(e) => setRecordReference(e.target.value)}
                placeholder="e.g. UTR number, Cheque number, Transaction ID"
              />
            </div>
            <div className="col-span-2">
              <Label className="mb-1.5 block">Payment Notes</Label>
              <Textarea
                value={recordPaymentNotes}
                onChange={(e) => setRecordPaymentNotes(e.target.value)}
                placeholder="Additional notes about this payment (optional)"
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecordPaymentOpen(false)}>
              Cancel
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700"
              onClick={() => recordPaymentMutation.mutate()}
              disabled={
                !recordAmount || !recordDate || !recordMethod || recordPaymentMutation.isPending
              }
            >
              {recordPaymentMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
              )}
              Record Payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Receive Goods Dialog ──────────────────────── */}
      <Dialog
        open={receiveOpen}
        onOpenChange={(open) => {
          setReceiveOpen(open);
          if (!open) {
            setReceivingOrder(null);
            setReceiveQty("");
            setReceiveNotes("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Receive Goods</DialogTitle>
          </DialogHeader>
          {receivingOrder && (
            <div className="space-y-4">
              <div className="text-sm space-y-1">
                <p>
                  <span className="text-muted-foreground">PO: </span>
                  <span className="font-mono font-semibold">{receivingOrder.po_number}</span>
                </p>
                <p>
                  <span className="text-muted-foreground">Material: </span>
                  {receivingOrder.raw_material?.name ?? "Unknown"}
                </p>
                <p>
                  <span className="text-muted-foreground">Ordered: </span>
                  {receivingOrder.quantity} {receivingOrder.unit}
                </p>
                <p>
                  <span className="text-muted-foreground">Received: </span>
                  {receivingOrder.received_qty} {receivingOrder.unit}
                </p>
                <p>
                  <span className="text-muted-foreground font-semibold">Remaining: </span>
                  <span className="font-semibold text-orange-600">
                    {receivingOrder.quantity - receivingOrder.received_qty} {receivingOrder.unit}
                  </span>
                </p>
              </div>
              <div>
                <Label className="mb-1.5 block">Quantity to Receive *</Label>
                <Input
                  type="number"
                  min={1}
                  max={receivingOrder.quantity - receivingOrder.received_qty}
                  value={receiveQty}
                  onChange={(e) => setReceiveQty(e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Notes</Label>
                <Input
                  value={receiveNotes}
                  onChange={(e) => setReceiveNotes(e.target.value)}
                  placeholder="Receipt notes (optional)"
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReceiveOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => receiveGoodsMutation.mutate()}
              disabled={!receiveQty || Number(receiveQty) <= 0 || receiveGoodsMutation.isPending}
            >
              {receiveGoodsMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
              )}
              Confirm Receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Create Purchase Bill Dialog ──────────────────────── */}
      <Dialog
        open={billDialogOpen}
        onOpenChange={(open) => {
          setBillDialogOpen(open);
          if (!open) resetBillForm();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Create Purchase Bill</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <p className="text-muted-foreground">
              Record the supplier's actual invoice after goods have been received.
              <span className="text-amber-600 font-medium ml-1">This does NOT affect stock.</span>
            </p>
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <Label className="mb-1.5 block">Supplier Invoice Number *</Label>
                <Input
                  value={billInvoiceNumber}
                  onChange={(e) => setBillInvoiceNumber(e.target.value)}
                  placeholder="e.g. INV-2026-001"
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Invoice Date *</Label>
                <Input
                  type="date"
                  value={billInvoiceDate}
                  onChange={(e) => setBillInvoiceDate(e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Due Date</Label>
                <Input
                  type="date"
                  value={billDueDate}
                  onChange={(e) => setBillDueDate(e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Invoice Amount (₹) *</Label>
                <Input
                  type="number"
                  min={0}
                  step={0.01}
                  value={billInvoiceAmount}
                  onChange={(e) => {
                    setBillInvoiceAmount(e.target.value);
                    const amt = Number(e.target.value);
                    const tax = Number(billTaxPercent) || 0;
                    setBillTotalAmount(String(amt + (amt * tax) / 100));
                  }}
                  placeholder="0.00"
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Tax (%)</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={0.01}
                  value={billTaxPercent}
                  onChange={(e) => {
                    setBillTaxPercent(e.target.value);
                    const amt = Number(billInvoiceAmount) || 0;
                    const tax = Number(e.target.value) || 0;
                    setBillTotalAmount(String(amt + (amt * tax) / 100));
                  }}
                  placeholder="0"
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Total Amount (₹) *</Label>
                <Input
                  type="number"
                  min={0}
                  step={0.01}
                  value={billTotalAmount}
                  onChange={(e) => setBillTotalAmount(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div>
                <Label className="mb-1.5 block">Invoiced Quantity</Label>
                <Input
                  type="number"
                  min={1}
                  value={billInvoicedQty}
                  onChange={(e) => setBillInvoicedQty(e.target.value)}
                  placeholder="Qty from invoice"
                />
              </div>
              <div className="col-span-2">
                <Label className="mb-1.5 block">Goods Receipt</Label>
                <Select value={billGrId} onValueChange={setBillGrId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a goods receipt (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">None</SelectItem>
                    {poReceipts.map((gr) => (
                      <SelectItem key={gr.id} value={gr.id}>
                        {gr.receipt_number ?? "—"} — {gr.quantity_received} pcs —{" "}
                        {new Date(gr.created_at).toLocaleDateString()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-2">
                <Label className="mb-1.5 block">Supplier Invoice Document</Label>
                <Input
                  ref={billFileRef}
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
                  onChange={(e) => setBillFile(e.target.files?.[0] ?? null)}
                />
              </div>
              <div className="col-span-2">
                <Label className="mb-1.5 block">Payment Reference</Label>
                <Input
                  value={billPaymentReference}
                  onChange={(e) => setBillPaymentReference(e.target.value)}
                  placeholder="e.g. Payment transaction reference"
                />
              </div>
              <div className="col-span-2">
                <Label className="mb-1.5 block">Payment Notes</Label>
                <Input
                  value={billPaymentNotes}
                  onChange={(e) => setBillPaymentNotes(e.target.value)}
                  placeholder="Notes about payment (optional)"
                />
              </div>
              <div className="col-span-2">
                <Label className="mb-1.5 block">Notes</Label>
                <Textarea
                  value={billNotes}
                  onChange={(e) => setBillNotes(e.target.value)}
                  placeholder="Additional notes (optional)"
                  rows={2}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBillDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              className="bg-teal-600 hover:bg-teal-700"
              onClick={() => createBillMutation.mutate()}
              disabled={
                !billInvoiceNumber.trim() ||
                !billInvoiceDate ||
                !billInvoiceAmount ||
                !billTotalAmount ||
                createBillMutation.isPending
              }
            >
              {createBillMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
              Create Purchase Bill
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
