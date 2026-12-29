import type {
  BigfoxInvoiceDocument,
  BigfoxInvoiceReceipt,
  BigfoxSalesOrder,
  BigfoxSalesOrderAuditEvent,
  BigfoxSalesOrderInvoice,
  BigfoxSalesOrderLine,
  BigfoxStockMovement,
} from "@/lib/bigfox-sales-order";
import type { Product } from "@/lib/types";
import { currentDocument, ewayState, triplicateClass, triplicateLabel } from "@/lib/bigfox-invoice";
import { BIGFOX_STATUS_TEXT, formatDate, formatInr, formatQty } from "@/lib/bigfox-format";

export const ACTION_LABELS: Record<string, string> = {
  created: "Order created",
  updated: "Order updated",
  confirmed: "Order confirmed",
  cancelled: "Order cancelled",
  cancellation_requested: "Cancellation requested",
  cancellation_approved: "Cancellation approved",
  cancellation_rejected: "Cancellation rejected",
  revision_created: "Revision created",
  revision_superseded: "Revision superseded",
  document_registered: "Order document uploaded",
  invoice_links_migrated: "Invoice links migrated",
  invoice_recorded: "Invoice recorded",
  invoice_created: "Invoice created",
  invoice_updated: "Invoice updated",
  invoice_cancelled: "Invoice cancelled",
  document_uploaded: "Document uploaded",
  document_replaced: "Document replaced",
  eway_bill_uploaded: "E-Way Bill uploaded",
  triplicate_uploaded: "Triplicate uploaded",
  triplicate_receipt_confirmed: "Triplicate receipt confirmed",
  stock_deducted: "Stock deducted",
  stock_restored: "Stock restored",
  delivery_confirmed: "Delivery confirmed",
  partial_delivery_confirmed: "Partial delivery confirmed",
  dispatch_recorded: "Dispatch recorded",
  partial_dispatch_recorded: "Partial dispatch recorded",
  eway_bill_recorded: "E-way bill recorded",
  sales_order_created: "Sales order created",
  sales_order_updated: "Sales order updated",
  sales_order_confirmed: "Sales order confirmed",
  sales_order_cancelled: "Sales order cancelled",
  sales_order_cancellation_requested: "Cancellation requested",
  sales_order_cancellation_approved: "Cancellation approved",
  sales_order_cancellation_rejected: "Cancellation rejected",
  sales_order_revision_created: "Revision created",
  sales_order_document_registered: "Order document uploaded",
  invoice_document_registered: "Invoice document uploaded",
  invoice_document_replaced: "Invoice document replaced",
};

export function actionLabel(action: string) {
  return (
    ACTION_LABELS[action] ??
    action.replace(/_/g, " ").replace(/^\w/, (character) => character.toUpperCase())
  );
}

export function auditEventDetail(event: BigfoxSalesOrderAuditEvent) {
  const value = event.metadata ?? event.after_json ?? event.before_json;
  if (!value) return null;
  return JSON.stringify(value, null, 2);
}

export function lineDisplayName(line: BigfoxSalesOrderLine, productsById: Map<string, Product>) {
  if (line.unmatched_name || line.unmatched_code) {
    return line.unmatched_name || line.unmatched_code || "Unnamed item";
  }
  if (line.product_id) {
    const product = productsById.get(line.product_id);
    if (product) {
      return `${product.name}${product.code ? ` (${product.code})` : ""}`;
    }
    return `Product ${line.product_id.slice(0, 8)}`;
  }
  if (line.sub_product_id) return `Sub-product ${line.sub_product_id.slice(0, 8)}`;
  return "Unnamed item";
}

export function invoiceLineLabel(
  invoice: BigfoxSalesOrderInvoice,
  linesById: Map<string, BigfoxSalesOrderLine>,
  productsById: Map<string, Product>,
) {
  const line = linesById.get(invoice.sales_order_line_id);
  if (line) return lineDisplayName(line, productsById);
  if (invoice.product_id) {
    const product = productsById.get(invoice.product_id);
    return product ? product.name : `Product ${invoice.product_id.slice(0, 8)}`;
  }
  return "Unnamed item";
}

export function buildDispatchNumberMap(invoices: BigfoxSalesOrderInvoice[]) {
  const ordered = [...invoices].sort((a, b) => {
    const ad = a.invoice_date || "";
    const bd = b.invoice_date || "";
    if (ad !== bd) return ad.localeCompare(bd);
    const ac = new Date(a.created_at).getTime();
    const bc = new Date(b.created_at).getTime();
    if (ac !== bc) return ac - bc;
    return a.id.localeCompare(b.id);
  });
  return new Map(
    ordered.map((invoice, index) => [invoice.id, `D-${String(index + 1).padStart(2, "0")}`]),
  );
}

export function dispatchStatusMeta(
  invoice: BigfoxSalesOrderInvoice,
  receipt: BigfoxInvoiceReceipt | null | undefined,
  eway: ReturnType<typeof ewayState>,
) {
  if (invoice.status === "cancelled") {
    return {
      label: "Cancelled",
      className: "bg-destructive/10 text-destructive border-destructive/30",
    };
  }
  if (receipt) {
    const confirmed = Number(receipt.confirmed_qty || 0);
    const invoiced = Number(invoice.invoiced_qty || 0);
    return confirmed >= invoiced
      ? {
          label: "Delivered",
          className: "bg-success/10 text-success border-success/30",
        }
      : {
          label: "Partially Delivered",
          className: "bg-sky-500/10 text-sky-400 border-sky-500/30",
        };
  }
  if (eway === "required") {
    return {
      label: "E-Way Pending",
      className: "bg-warning/10 text-warning border-warning/30",
    };
  }
  return {
    label: "Dispatched",
    className: "bg-sky-500/10 text-sky-400 border-sky-500/30",
  };
}

export function triplicateStatusMeta(
  invoice: BigfoxSalesOrderInvoice,
  receipt: BigfoxInvoiceReceipt | null | undefined,
  sealedDoc: BigfoxInvoiceDocument | null | undefined,
) {
  const title = triplicateLabel(invoice, receipt);
  if (invoice.status === "cancelled") {
    return { label: "Cancelled", className: triplicateClass(invoice, receipt), title };
  }
  if (receipt) {
    return {
      label: receipt.confirmed_qty < invoice.invoiced_qty ? "Partial" : "Received",
      className: triplicateClass(invoice, receipt),
      title,
    };
  }
  if (sealedDoc) {
    return {
      label: "Sealed Uploaded",
      className: "bg-sky-500/10 text-sky-400 border-sky-500/30",
      title,
    };
  }
  return { label: "Pending", className: triplicateClass(invoice, receipt), title };
}

export type WorkflowStepState = "done" | "current" | "pending" | "failed" | "idle";

export type WorkflowStep = {
  title: string;
  state: WorkflowStepState;
  detail: string;
  timestamp?: string | null;
};

export function buildWorkflowSteps(input: {
  order: BigfoxSalesOrder;
  activeInvoices: BigfoxSalesOrderInvoice[];
  invoices: BigfoxSalesOrderInvoice[];
  receipts: BigfoxInvoiceReceipt[];
  invoiceDocuments: BigfoxInvoiceDocument[];
  stockMovements: BigfoxStockMovement[];
  threshold: number;
  audit: BigfoxSalesOrderAuditEvent[];
}): WorkflowStep[] {
  const {
    order,
    activeInvoices,
    invoices,
    receipts,
    invoiceDocuments,
    stockMovements,
    threshold,
    audit,
  } = input;
  const activeIds = new Set(activeInvoices.map((invoice) => invoice.id));
  const docsFor = (invoiceId: string) =>
    invoiceDocuments.filter((doc) => doc.invoice_id === invoiceId);
  const receiptFor = (invoiceId: string) =>
    receipts.find((receipt) => receipt.invoice_id === invoiceId) ?? null;
  const activeReceipts = receipts.filter((receipt) => activeIds.has(receipt.invoice_id));
  const pendingInvoices = activeInvoices.filter(
    (invoice) => (receiptFor(invoice.id)?.confirmed_qty ?? 0) < invoice.invoiced_qty,
  );
  const ewayPendingInvoices = activeInvoices.filter(
    (invoice) => ewayState(invoice, docsFor(invoice.id), threshold) === "required",
  );
  const sealedPendingInvoices = pendingInvoices.filter((invoice) => {
    const doc = currentDocument(docsFor(invoice.id), "triplicate_sealed");
    return doc && doc.id !== receiptFor(invoice.id)?.document_id;
  });

  const confirmed =
    !!order.confirmed_at ||
    [
      "confirmed",
      "sent",
      "partially_dispatched",
      "dispatched",
      "triplicate_pending",
      "triplicate_received",
      "partially_delivered",
      "delivered",
    ].includes(order.status);
  const invoiceDone = activeInvoices.length > 0;
  const dispatchDone = invoiceDone && ewayPendingInvoices.length === 0;
  const triplicateDone = invoiceDone && pendingInvoices.length === 0;
  const fullyDelivered =
    invoiceDone &&
    pendingInvoices.length === 0 &&
    activeInvoices.every((invoice) => {
      const receipt = receiptFor(invoice.id);
      return !!receipt && Number(receipt.confirmed_qty || 0) >= Number(invoice.invoiced_qty || 0);
    });
  const anyReceipt = activeReceipts.length > 0;
  const receiptConfirmedQty = activeReceipts.reduce(
    (sum, receipt) => sum + Number(receipt.confirmed_qty || 0),
    0,
  );
  const activeInvoicedQty = activeInvoices.reduce(
    (sum, invoice) => sum + Number(invoice.invoiced_qty || 0),
    0,
  );
  const stockDeductedQty = stockMovements.reduce(
    (sum, movement) => sum + (movement.previous_stock - movement.new_stock),
    0,
  );
  const stockDone = activeInvoicedQty > 0 && stockDeductedQty === activeInvoicedQty;

  const earliestInvoice =
    [...invoices].sort((a, b) => {
      const ac = new Date(a.created_at).getTime();
      const bc = new Date(b.created_at).getTime();
      if (ac !== bc) return ac - bc;
      return a.id.localeCompare(b.id);
    })[0] ?? null;

  // Audit events are stored newest first; take the oldest matching event.
  const firstAudit = (...actions: string[]) => {
    const matches = audit.filter((event) => actions.includes(event.action));
    return matches.length ? matches[matches.length - 1] : null;
  };
  const latestReceipt =
    [...activeReceipts].sort(
      (a, b) => new Date(a.confirmed_at).getTime() - new Date(b.confirmed_at).getTime(),
    )[activeReceipts.length - 1] ?? null;
  const latestSealedDoc =
    [...invoiceDocuments]
      .filter((doc) => doc.document_type === "triplicate_sealed" && doc.is_current)
      .sort((a, b) => new Date(a.uploaded_at).getTime() - new Date(b.uploaded_at).getTime())[0] ??
    null;
  const latestMovement =
    [...stockMovements].sort(
      (a, b) =>
        new Date(a.transaction_date || a.created_at).getTime() -
        new Date(b.transaction_date || b.created_at).getTime(),
    )[stockMovements.length - 1] ?? null;

  const confirmedAt =
    order.confirmed_at ?? firstAudit("confirmed", "sales_order_confirmed")?.created_at ?? null;
  const invoiceAt =
    earliestInvoice?.created_at ?? firstAudit("invoice_created")?.created_at ?? null;
  const dispatchAt = dispatchDone
    ? (earliestInvoice?.invoice_date ?? earliestInvoice?.created_at ?? null)
    : null;
  const triplicateAt = triplicateDone ? (latestReceipt?.confirmed_at ?? null) : null;
  const verificationAt =
    anyReceipt && pendingInvoices.length === 0
      ? (latestReceipt?.confirmed_at ?? null)
      : sealedPendingInvoices.length > 0
        ? (latestSealedDoc?.uploaded_at ?? null)
        : null;
  const deliveryAt = anyReceipt ? (latestReceipt?.confirmed_at ?? null) : null;
  const stockAt = stockDone
    ? (latestMovement?.transaction_date ?? latestMovement?.created_at ?? null)
    : null;

  const invoiceTotal = activeInvoices.reduce(
    (sum, invoice) => sum + Number(invoice.total_amount || 0),
    0,
  );

  let steps: WorkflowStep[] = [
    {
      title: "Sales Order Confirmed",
      state: confirmed ? "done" : "idle",
      detail: confirmed
        ? order.confirmed_at
          ? `Confirmed ${formatDate(order.confirmed_at)}`
          : "Order confirmed"
        : order.status === "cancelled"
          ? "Cancelled before confirmation"
          : "Awaiting confirmation",
      timestamp: confirmedAt,
    },
    {
      title: "Invoice Generated",
      state: invoiceDone ? "done" : confirmed && order.status !== "cancelled" ? "current" : "idle",
      detail: invoiceDone
        ? `${formatQty(activeInvoices.length)} invoice${activeInvoices.length === 1 ? "" : "s"} · ${formatInr(invoiceTotal)}`
        : "No invoices raised yet",
      timestamp: invoiceAt,
    },
    {
      title: "Stock Deduction",
      state: stockDone ? "done" : invoiceDone ? "current" : "idle",
      detail: stockDone
        ? `${formatQty(stockDeductedQty)} units deducted`
        : invoiceDone
          ? "Review invoice stock movements"
          : "No actual deduction yet",
      timestamp: stockAt,
    },
    {
      title: "Dispatch",
      state: invoiceDone ? (dispatchDone ? "done" : "pending") : "idle",
      detail: invoiceDone
        ? dispatchDone
          ? `${activeInvoices.length} dispatch record${activeInvoices.length === 1 ? "" : "s"} ready`
          : `${ewayPendingInvoices.length} awaiting E-Way Bill`
        : "No dispatch record yet",
      timestamp: dispatchAt,
    },
    {
      title: "Triplicate Pending",
      state: invoiceDone ? (pendingInvoices.length === 0 ? "done" : "pending") : "idle",
      detail: invoiceDone
        ? pendingInvoices.length === 0
          ? `All ${activeInvoices.length} triplicate${activeInvoices.length === 1 ? "" : "s"} received`
          : `${pendingInvoices.length} of ${activeInvoices.length} awaiting sealed receipt`
        : "No triplicates yet",
      timestamp: triplicateAt,
    },
    {
      title: "Accounts Verification",
      state: invoiceDone
        ? pendingInvoices.length === 0
          ? "done"
          : sealedPendingInvoices.length > 0
            ? "current"
            : "idle"
        : "idle",
      detail: invoiceDone
        ? pendingInvoices.length === 0
          ? "All sealed triplicates verified"
          : sealedPendingInvoices.length > 0
            ? `${sealedPendingInvoices.length} sealed awaiting confirmation`
            : "Awaiting sealed triplicate upload"
        : "Not started",
      timestamp: verificationAt,
    },
    {
      title: "Delivery Confirmed",
      state: fullyDelivered ? "done" : anyReceipt ? "current" : "idle",
      detail: fullyDelivered
        ? `${formatQty(receiptConfirmedQty)} units confirmed`
        : anyReceipt
          ? `${formatQty(receiptConfirmedQty)} of ${formatQty(activeInvoicedQty)} units confirmed`
          : "Awaiting delivery confirmation",
      timestamp: deliveryAt,
    },
  ];

  if (order.status === "cancelled") {
    const firstIncomplete = steps.findIndex((step) => step.state !== "done");
    if (firstIncomplete >= 0) {
      steps = steps.map((step, index) => {
        if (index === firstIncomplete) {
          return {
            ...step,
            state: "failed" as const,
            detail: order.cancel_reason ? `Cancelled – ${order.cancel_reason}` : "Order cancelled",
            timestamp: order.cancelled_at ?? step.timestamp ?? null,
          };
        }
        if (index > firstIncomplete) {
          return { ...step, state: "idle" as const, timestamp: null };
        }
        return step;
      });
    }
  }

  return steps;
}

export type ProgressStatusTone = "success" | "warning" | "active" | "idle" | "failed";

export type ProgressMilestone = {
  key: string;
  name: string;
  caption: string;
  state: WorkflowStepState;
  timestamp?: string | null;
};

export type DispatchProgressItem = {
  invoiceId: string;
  invoiceNumber: string;
  dispatchNo: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  statusTone: ProgressStatusTone;
  stages: [ProgressMilestone, ProgressMilestone, ProgressMilestone];
};

export type OrderProgressTracker = {
  orderedQty: number;
  dispatchedQty: number;
  deliveredQty: number;
  statusLabel: string;
  statusTone: ProgressStatusTone;
  stages: [ProgressMilestone, ProgressMilestone, ProgressMilestone];
  dispatches: DispatchProgressItem[];
  nextDispatch: {
    title: string;
    subtitle: string;
    description: string;
  } | null;
};

function formatMonthDay(value: string | null | undefined) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const parsed = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, { day: "numeric", month: "long" });
}

function orderStatusTone(status: BigfoxSalesOrder["status"]): ProgressStatusTone {
  switch (status) {
    case "delivered":
    case "triplicate_received":
    case "confirmed":
      return "success";
    case "triplicate_pending":
      return "warning";
    case "cancelled":
      return "failed";
    case "draft":
      return "idle";
    default:
      return "active";
  }
}

export function buildOrderProgressTracker(input: {
  order: BigfoxSalesOrder;
  activeInvoices: BigfoxSalesOrderInvoice[];
  receipts: BigfoxInvoiceReceipt[];
  linesById: Map<string, BigfoxSalesOrderLine>;
  productsById: Map<string, Product>;
  dispatchNumberById: Map<string, string>;
  totalOrdered: number;
  totalDispatched: number;
  totalDelivered: number;
}): OrderProgressTracker {
  const { order, activeInvoices, receipts, linesById, productsById, dispatchNumberById } = input;
  const orderedQty = Math.max(Number(input.totalOrdered || 0), 0);
  const dispatchedQty = Math.max(Number(input.totalDispatched || 0), 0);
  const deliveredQty = Math.max(Number(input.totalDelivered || 0), 0);
  const cancelled = order.status === "cancelled";

  const sortedInvoices = [...activeInvoices].sort((a, b) => {
    const ad = a.invoice_date || "";
    const bd = b.invoice_date || "";
    if (ad !== bd) return ad.localeCompare(bd);
    const ac = new Date(a.created_at).getTime();
    const bc = new Date(b.created_at).getTime();
    if (ac !== bc) return ac - bc;
    return a.id.localeCompare(b.id);
  });

  const dispatches: DispatchProgressItem[] = sortedInvoices.map((invoice, index) => {
    const dispatchNo =
      dispatchNumberById.get(invoice.id) ?? `D-${String(index + 1).padStart(2, "0")}`;
    const numberMatch = /\d+/.exec(dispatchNo);
    const sequence = String(numberMatch ? Number(numberMatch[0]) : index + 1).padStart(3, "0");
    const invoicedQty = Math.max(Number(invoice.invoiced_qty || 0), 0);
    const invoiceReceipts = receipts.filter((receipt) => receipt.invoice_id === invoice.id);
    const confirmedQty = invoiceReceipts.reduce(
      (sum, receipt) => sum + Math.max(Number(receipt.confirmed_qty || 0), 0),
      0,
    );
    const latestReceipt =
      [...invoiceReceipts].sort(
        (a, b) => new Date(a.confirmed_at).getTime() - new Date(b.confirmed_at).getTime(),
      )[invoiceReceipts.length - 1] ?? null;
    const line = linesById.get(invoice.sales_order_line_id);
    const productId = line?.product_id ?? invoice.product_id ?? null;
    const product = productId ? productsById.get(productId) : undefined;
    const itemLabel =
      line?.unmatched_code?.trim() || product?.code?.trim() || invoice.invoice_number;
    const dateLabel = formatMonthDay(invoice.invoice_date);
    const subtitle = [dateLabel, itemLabel, `${formatQty(invoicedQty)} units`]
      .filter(Boolean)
      .join(" · ");

    const fullyVerified = confirmedQty > 0 && confirmedQty >= invoicedQty;
    const partiallyVerified = confirmedQty > 0 && confirmedQty < invoicedQty;
    const deliveryStage: ProgressMilestone = fullyVerified
      ? {
          key: `${invoice.id}-delivery`,
          name: "Delivery",
          caption: "Verified",
          state: "done",
          timestamp: latestReceipt?.confirmed_at ?? null,
        }
      : partiallyVerified
        ? {
            key: `${invoice.id}-delivery`,
            name: "Delivery",
            caption: `${formatQty(confirmedQty)} of ${formatQty(invoicedQty)} verified`,
            state: "current",
            timestamp: latestReceipt?.confirmed_at ?? null,
          }
        : {
            key: `${invoice.id}-delivery`,
            name: "Delivery",
            caption: "Triplicate pending",
            state: "pending",
            timestamp: null,
          };

    let statusLabel = "Awaiting Triplicate";
    let statusTone: ProgressStatusTone = "warning";
    if (fullyVerified) {
      statusLabel = "Delivered";
      statusTone = "success";
    } else if (partiallyVerified) {
      statusLabel = "Partially Delivered";
      statusTone = "active";
    }

    return {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      dispatchNo,
      title: `Dispatch #${sequence}`,
      subtitle,
      statusLabel,
      statusTone,
      stages: [
        {
          key: `${invoice.id}-invoice`,
          name: "Invoice",
          caption: "Generated",
          state: "done",
          timestamp: invoice.created_at,
        },
        {
          key: `${invoice.id}-dispatch`,
          name: "Dispatch",
          caption: `${formatQty(invoicedQty)} units`,
          state: "done",
          timestamp: invoice.invoice_date,
        },
        deliveryStage,
      ],
    };
  });

  let statusLabel: string;
  let statusTone: ProgressStatusTone;
  if (cancelled) {
    statusLabel = BIGFOX_STATUS_TEXT.cancelled;
    statusTone = "failed";
  } else if (orderedQty > 0 && deliveredQty >= orderedQty) {
    statusLabel = BIGFOX_STATUS_TEXT.delivered;
    statusTone = "success";
  } else if (deliveredQty > 0) {
    statusLabel = BIGFOX_STATUS_TEXT.partially_delivered;
    statusTone = "active";
  } else if (dispatchedQty > 0) {
    statusLabel =
      orderedQty > 0 && dispatchedQty < orderedQty
        ? BIGFOX_STATUS_TEXT.partially_dispatched
        : BIGFOX_STATUS_TEXT.dispatched;
    statusTone = "active";
  } else {
    statusLabel = BIGFOX_STATUS_TEXT[order.status] ?? order.status;
    statusTone = orderStatusTone(order.status);
  }

  const dispatchComplete = orderedQty > 0 && dispatchedQty >= orderedQty;
  const dispatchStarted = dispatchedQty > 0;
  const deliveryComplete = orderedQty > 0 && deliveredQty >= orderedQty;
  const deliveryStarted = deliveredQty > 0;

  const stages: [ProgressMilestone, ProgressMilestone, ProgressMilestone] = [
    {
      key: "order-created",
      name: "Order Created",
      caption: "Completed",
      state: "done",
      timestamp: order.created_at,
    },
    {
      key: "dispatch",
      name: "Dispatch",
      caption: `${formatQty(dispatchedQty)} / ${formatQty(orderedQty)} units`,
      state: cancelled
        ? dispatchComplete
          ? "done"
          : "idle"
        : dispatchComplete
          ? "done"
          : dispatchStarted
            ? "current"
            : "idle",
    },
    {
      key: "delivery",
      name: "Delivery",
      caption: `${formatQty(deliveredQty)} / ${formatQty(orderedQty)} units`,
      state: cancelled
        ? deliveryComplete
          ? "done"
          : "idle"
        : deliveryComplete
          ? "done"
          : deliveryStarted
            ? "current"
            : dispatchStarted
              ? "pending"
              : "idle",
    },
  ];

  const remainingToDispatch = Math.max(orderedQty - dispatchedQty, 0);
  const maxSequence = dispatches.reduce((max, dispatch) => {
    const match = /\d+/.exec(dispatch.dispatchNo);
    return Math.max(max, match ? Number(match[0]) : 0);
  }, 0);
  const nextDispatch =
    !cancelled && orderedQty > 0 && remainingToDispatch > 0
      ? {
          title: `Dispatch #${String(maxSequence + 1).padStart(3, "0")}`,
          subtitle: "Further dispatch",
          description: "Its own progress tracker will appear when the dispatch is created.",
        }
      : null;

  return {
    orderedQty,
    dispatchedQty,
    deliveredQty,
    statusLabel,
    statusTone,
    stages,
    dispatches,
    nextDispatch,
  };
}

export type ActivityMilestone = {
  label: string;
  event: BigfoxSalesOrderAuditEvent | null;
  note: string;
};

export function buildActivityMilestones(audit: BigfoxSalesOrderAuditEvent[]): ActivityMilestone[] {
  // Audit events are newest first; take the oldest matching event.
  const firstEvent = (predicate: (event: BigfoxSalesOrderAuditEvent) => boolean) => {
    const matches = audit.filter(predicate);
    return matches.length ? matches[matches.length - 1] : null;
  };
  const isTriplicateUpload = (event: BigfoxSalesOrderAuditEvent) =>
    event.action === "triplicate_uploaded" ||
    ((event.action === "document_uploaded" ||
      event.action === "document_replaced" ||
      event.action === "document_registered") &&
      (event.metadata?.document_type === "triplicate" ||
        event.metadata?.document_type === "triplicate_sealed"));
  const dispatchEvent = firstEvent(
    (event) => event.action === "dispatch_recorded" || event.action === "partial_dispatch_recorded",
  );
  const deliveryEvent = firstEvent(
    (event) =>
      event.action === "delivery_confirmed" || event.action === "partial_delivery_confirmed",
  );
  const receiptEvent = firstEvent((event) => event.action === "triplicate_receipt_confirmed");

  return [
    {
      label: "Sales Order Created",
      event: firstEvent(
        (event) => event.action === "created" || event.action === "sales_order_created",
      ),
      note: "Order creation audit event",
    },
    {
      label: "Sales Order Confirmed",
      event: firstEvent(
        (event) => event.action === "confirmed" || event.action === "sales_order_confirmed",
      ),
      note: "Order confirmation audit event",
    },
    {
      label: "Invoice Generated",
      event: firstEvent((event) => event.action === "invoice_created"),
      note: "Invoice creation audit event",
    },
    {
      label: "Dispatch Created",
      event: dispatchEvent,
      note: "Dispatch audit event",
    },
    {
      label: "Triplicate Uploaded",
      event: firstEvent(isTriplicateUpload),
      note: "Triplicate document audit event",
    },
    {
      label: "Accounts Verification",
      event: receiptEvent,
      note: "Sealed triplicate receipt confirmation audit event",
    },
    {
      label: "Delivery Confirmed",
      event: deliveryEvent ?? receiptEvent,
      note: deliveryEvent
        ? "Delivery audit event"
        : receiptEvent
          ? "Confirmed via triplicate receipt audit event"
          : "Delivery audit event",
    },
    {
      label: "Stock Deduction",
      event: firstEvent((event) => event.action === "stock_deducted"),
      note: "Stock deduction audit event",
    },
  ];
}
