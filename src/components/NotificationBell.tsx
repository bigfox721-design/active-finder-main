import { useState, useRef, useEffect } from "react";
import { Bell, Reply, Check, Trash2 } from "lucide-react";
import { useNavigate } from "@/lib/router-shim";
import { supabase } from "@/integrations/supabase/client";
import { useRole } from "@/hooks/useRole";
import { useBranch } from "@/hooks/useBranch";
import {
  useUnreadCount,
  useNotifications,
  useMarkAsRead,
  useMarkAllAsRead,
  useClearAllNotifications,
  useDeleteNotification,
} from "@/hooks/useNotifications";
import type { Notification } from "@/hooks/useNotifications";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";

// The generated Database type does not include the BigFox workflow tables yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

const NOTIFICATION_LINKS: Record<string, string> = {
  material_transfer: "/material-transfer",
  production_completed: "/quality-checks",
  quality_check: "/quality-checks",
  quality_rejection: "/quality-checks",
  quality_passed: "/quality-status",
  quality_resubmission: "/quality-checks",
  purchase_request: "/purchase-requests",
  purchase_order: "/purchase-orders",
  purchase_approved: "/purchase-requests",
  stock_alert: "/stock",
  sales: "/bigfox-sales-orders",
  manager_exception: "/manager-dashboard",
  manager_exception_approved: "/manager-dashboard",
  manager_exception_rejected: "/manager-dashboard",
  qa_approved_billing: "/bigfox-sales-orders",
  customer_requirement_created: "/customer-requirements",
  production_required: "/daily-overview",
  requirement_fully_fulfilled: "/customer-requirements",
  requirement_partially_fulfilled: "/customer-requirements",
  material_shortage: "/raw-materials",
  production_exception: "/manager-override",
  purchase_exception: "/purchase-requests",
  billing_exception: "/bigfox-sales-orders",
  zoho_sync_failed: "/zoho-integration",
  zoho_sync_completed: "/zoho-integration",
  production_batch_ready: "/quality-checks",
  rework_completed: "/quality-checks",
  batch_pending_reinspection: "/quality-checks",
  po_approved: "/purchase-orders",
  po_confirmed: "/purchase-orders",
  goods_receipt_required: "/goods-receipt",
  qa_stock_available: "/bigfox-sales-orders",
  invoice_ready: "/bigfox-sales-orders",
  billing_blocked: "/bigfox-sales-orders",
  materials_available: "/material-transfer",
  rework_task_created: "/quality-status",
  qa_result_available: "/quality-status",
};

type InvoiceTargetOrder = {
  id: string;
  status: string;
  is_current: boolean | null;
  order_date: string | null;
  created_at: string | null;
};

type InvoiceTargetLine = {
  id: string;
  sales_order_id: string;
  ordered_qty: number | null;
  line_no: number | null;
};

type InvoiceTargetLink = {
  sales_order_line_id: string | null;
  invoiced_qty: number | null;
};

function productNameFromNotification(notification: Notification): string | null {
  const messageProduct = notification.message?.match(/Product:\s*([^\n]+)/i)?.[1]?.trim();
  if (messageProduct) return messageProduct;

  if (notification.title) {
    const dashParts = notification.title.split(/\s*[—–]\s*/);
    if (dashParts.length > 1) {
      const tail = dashParts[dashParts.length - 1].trim();
      if (tail) return tail;
    }
    if (notification.title.includes(":")) {
      const tail = notification.title.slice(notification.title.lastIndexOf(":") + 1).trim();
      if (tail) return tail;
    }
  }

  const messageLead = notification.message?.match(/^([^:]+):\s*\d+\s*units/i)?.[1]?.trim();
  return messageLead || null;
}

/**
 * Accounts clicks a QA-approved / quality-passed notification and expects the
 * linked Sales Order with the Create Invoice dialog prefilled. The notification
 * reference is a quality check or finished-goods batch, so resolve its product
 * and pick the oldest active order line with remaining (uninvoiced) quantity.
 */
async function resolveInvoiceTargetForNotification(
  notification: Notification,
  fallbackBranchId: string | null,
): Promise<{ orderId: string; lineId: string; approvedQty: number | null } | null> {
  let productId: string | null = null;
  let subProductId: string | null = null;
  let approvedQty: number | null = null;
  let branchId: string | null = notification.branch_id ?? fallbackBranchId;

  try {
    if (notification.reference_id) {
      const { data: check } = await db
        .from("quality_checks")
        .select("product_id, branch_id, passed_qty")
        .eq("id", notification.reference_id)
        .maybeSingle();
      if (check?.product_id) {
        productId = check.product_id;
        branchId = check.branch_id ?? branchId;
        const passedQty = Number(check.passed_qty ?? 0);
        if (Number.isFinite(passedQty) && passedQty > 0) approvedQty = Math.trunc(passedQty);
      } else {
        const { data: finished } = await db
          .from("finished_goods")
          .select("product_id, sub_product_id, branch_id, quantity")
          .eq("id", notification.reference_id)
          .maybeSingle();
        if (finished) {
          productId = finished.product_id ?? null;
          subProductId = finished.sub_product_id ?? null;
          branchId = finished.branch_id ?? branchId;
          const quantity = Number(finished.quantity ?? 0);
          if (Number.isFinite(quantity) && quantity > 0) approvedQty = Math.trunc(quantity);
        }
      }
    }

    if (approvedQty === null) {
      const text = `${notification.title}\n${notification.message ?? ""}`;
      const qtyMatch =
        text.match(/Passed Qty:\s*(\d+)/i) ?? text.match(/(\d+)\s*units?\s*approved/i);
      const parsedQty = qtyMatch ? Number(qtyMatch[1]) : 0;
      if (Number.isFinite(parsedQty) && parsedQty > 0) approvedQty = Math.trunc(parsedQty);
    }

    // Fallback for notifications whose reference could not be resolved.
    if (!productId && !subProductId) {
      const name = productNameFromNotification(notification);
      if (name) {
        let productQuery = db.from("products").select("id, branch_id").eq("name", name);
        if (branchId) productQuery = productQuery.eq("branch_id", branchId);
        const { data: products } = await productQuery.limit(1);
        const product = products?.[0];
        if (product?.id) {
          productId = product.id;
          branchId = product.branch_id ?? branchId;
        } else {
          const { data: subProducts } = await db
            .from("sub_products")
            .select("id, product_id")
            .eq("name", name)
            .limit(1);
          if (subProducts?.[0]?.id) subProductId = subProducts[0].id;
        }
      }
    }

    if ((!productId && !subProductId) || !branchId) return null;

    const productIds = new Set<string>();
    const subProductIds = new Set<string>();
    if (productId) productIds.add(productId);
    if (subProductId) subProductIds.add(subProductId);

    // Legacy rows may store a sub-product id in quality_checks.product_id.
    if (productId) {
      const { data: sub } = await db
        .from("sub_products")
        .select("id, product_id")
        .eq("id", productId)
        .maybeSingle();
      if (sub?.product_id) {
        productIds.add(sub.product_id);
        subProductIds.add(productId);
      }
    }

    const filters: string[] = [];
    if (productIds.size > 0) filters.push(`product_id.in.(${Array.from(productIds).join(",")})`);
    if (subProductIds.size > 0) {
      filters.push(`sub_product_id.in.(${Array.from(subProductIds).join(",")})`);
    }
    if (filters.length === 0) return null;

    const { data: linesData } = await db
      .from("bigfox_sales_order_lines")
      .select("id, sales_order_id, ordered_qty, line_no")
      .eq("branch_id", branchId)
      .or(filters.join(","));
    const lines = (linesData ?? []) as InvoiceTargetLine[];
    if (lines.length === 0) return null;

    const orderIds = Array.from(new Set(lines.map((line) => line.sales_order_id)));
    const { data: ordersData } = await db
      .from("bigfox_sales_orders")
      .select("id, status, is_current, order_date, created_at")
      .in("id", orderIds)
      .in("status", ["draft", "confirmed"]);
    const orderById = new Map<string, InvoiceTargetOrder>();
    for (const order of (ordersData ?? []) as InvoiceTargetOrder[]) {
      if (order.is_current === false) continue;
      orderById.set(order.id, order);
    }
    const validLines = lines.filter((line) => orderById.has(line.sales_order_id));
    if (validLines.length === 0) return null;

    const lineIds = validLines.map((line) => line.id);
    const { data: linksData } = await db
      .from("bigfox_sales_order_invoice_links")
      .select("sales_order_line_id, invoiced_qty")
      .in("sales_order_line_id", lineIds)
      .eq("status", "active");
    const invoicedByLine = new Map<string, number>();
    for (const link of (linksData ?? []) as InvoiceTargetLink[]) {
      if (!link.sales_order_line_id) continue;
      invoicedByLine.set(
        link.sales_order_line_id,
        (invoicedByLine.get(link.sales_order_line_id) ?? 0) + Number(link.invoiced_qty || 0),
      );
    }

    const eligible = validLines
      .map((line) => ({
        line,
        order: orderById.get(line.sales_order_id),
        remaining: Math.max(Number(line.ordered_qty || 0) - (invoicedByLine.get(line.id) ?? 0), 0),
      }))
      .filter((entry) => entry.remaining > 0 && entry.order)
      .sort((a, b) => {
        const orderDateA = a.order?.order_date ?? "";
        const orderDateB = b.order?.order_date ?? "";
        if (orderDateA !== orderDateB) return orderDateA.localeCompare(orderDateB);
        const createdA = a.order?.created_at ?? "";
        const createdB = b.order?.created_at ?? "";
        if (createdA !== createdB) return createdA.localeCompare(createdB);
        return Number(a.line.line_no || 0) - Number(b.line.line_no || 0);
      });
    const chosen = eligible[0];
    if (!chosen) return null;
    return {
      orderId: chosen.line.sales_order_id,
      lineId: chosen.line.id,
      approvedQty,
    };
  } catch (error) {
    console.error("[notification invoice deep link]", error);
    return null;
  }
}

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "bg-red-500",
  WARNING: "bg-amber-500",
  INFO: "bg-blue-500",
  SUCCESS: "bg-emerald-500",
};

const PRIORITY_LABELS: Record<string, { label: string; className: string }> = {
  URGENT: {
    label: "Action Required",
    className: "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30",
  },
  WARNING: {
    label: "Warning",
    className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
  },
  INFO: {
    label: "Information",
    className: "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30",
  },
  SUCCESS: {
    label: "Completed",
    className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
  },
};

const NOTIFICATION_COLORS: Record<string, string> = {
  quality_rejection: "bg-red-500",
  quality_passed: "bg-emerald-500",
  quality_resubmission: "bg-blue-500",
  production_completed: "bg-amber-500",
  quality_check: "bg-emerald-500",
  stock_alert: "bg-red-500",
  manager_exception: "bg-orange-500",
  manager_exception_approved: "bg-emerald-500",
  manager_exception_rejected: "bg-red-500",
  qa_approved_billing: "bg-green-500",
  customer_requirement_created: "bg-blue-500",
  production_required: "bg-amber-500",
  material_shortage: "bg-red-500",
  zoho_sync_failed: "bg-red-500",
  zoho_sync_completed: "bg-emerald-500",
  production_batch_ready: "bg-blue-500",
  rework_completed: "bg-amber-500",
  batch_pending_reinspection: "bg-orange-500",
};

export const NotificationBell = () => {
  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { branchId } = useBranch();
  const { role } = useRole();
  const userRole = role?.role;

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    if (open) document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const { data: unreadCount = 0 } = useUnreadCount();
  const { data: notifications = [] } = useNotifications();
  const markRead = useMarkAsRead();
  const markAllRead = useMarkAllAsRead();
  const clearAll = useClearAllNotifications();
  const deleteNotification = useDeleteNotification();

  // Only unread notifications are shown; marking one read makes it disappear.
  const visible = notifications.filter((n) => !n.is_read).slice(0, 20);

  const handleDelete = async (id: string) => {
    try {
      await deleteNotification.mutateAsync(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to delete notification");
    }
  };

  const handleClearAll = async () => {
    setConfirmClear(false);
    try {
      await clearAll.mutateAsync();
      toast.success("All notifications cleared");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to clear notifications");
    }
  };

  const handleReply = async (n: Notification) => {
    markRead.mutate(n.id);
    setOpen(false);
    const base =
      n.type === "goods_receipt_required" && userRole === "purchase"
        ? "/purchase-orders"
        : (NOTIFICATION_LINKS[n.type] ?? "/material-transfer");
    if (n.type === "purchase_order" && n.reference_id) {
      navigate(`/purchase-orders/${n.reference_id}`);
      return;
    }

    // Manager approval notifications for a recorded QC inspection open the
    // QC Approvals page focused on that exact inspection (reference_id is the
    // quality_checks.id for notifications created by useQualityChecks).
    // Outcome notifications created by process_qa_result keep their existing
    // routing because their reference_id is a finished_goods.id.
    if (n.type === "quality_passed" && n.reference_id && userRole === "manager") {
      const { data } = await db
        .from("quality_checks")
        .select("id")
        .eq("id", n.reference_id)
        .maybeSingle();
      if (data?.id) {
        navigate(`/qc-approvals?qc=${data.id}`);
        return;
      }
    }

    // Accounts clicks a QA-approved / quality-passed notification to raise the
    // invoice: resolve the product's Sales Order line and open its Create
    // invoice dialog prefilled.
    if (
      userRole === "accounts" &&
      (n.type === "qa_approved_billing" || n.type === "quality_passed")
    ) {
      const target = await resolveInvoiceTargetForNotification(n, branchId);
      if (target) {
        const params = new URLSearchParams({
          action: "create-invoice",
          lineId: target.lineId,
        });
        if (target.approvedQty && target.approvedQty > 0) {
          params.set("qty", String(target.approvedQty));
        }
        navigate(`/bigfox-sales-orders/${target.orderId}?${params.toString()}`);
        return;
      }
      toast.info("No sales order with a remaining quantity was found for this product.");
      navigate("/bigfox-sales-orders");
      return;
    }

    if (n.type === "production_completed" && n.reference_id) {
      const params = new URLSearchParams();
      params.set("production_entry_id", n.reference_id);
      if (n.message) {
        const match = n.message.match(/^(.+?)\s*-\s*\d+\s*units? completed/i);
        if (match) params.set("product_name", match[1].trim());
        const qtyMatch = n.message.match(/(\d+)\s*units? completed/i);
        if (qtyMatch) params.set("completed_qty", qtyMatch[1]);
        const dateMatch = n.message.match(/on\s+(\d{4}-\d{2}-\d{2})/);
        if (dateMatch) params.set("entry_date", dateMatch[1]);
      }
      navigate(`${base}?${params.toString()}`);
    } else if (
      (n.type === "quality_resubmission" ||
        n.type === "quality_rejection" ||
        n.type === "quality_passed") &&
      n.message
    ) {
      const params = new URLSearchParams();
      const nameMatch = n.message.match(/Product:\s*(.+?)(?:\n|$)/i);
      if (nameMatch) params.set("product_name", nameMatch[1].trim());
      navigate(`${base}?${params.toString()}`);
    } else {
      navigate(base);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="relative p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-smooth"
      >
        <Bell className="h-5 w-5" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 h-4 min-w-[16px] flex items-center justify-center rounded-full bg-destructive text-[10px] font-bold text-destructive-foreground px-1">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-80 bg-card border border-border rounded-xl shadow-xl overflow-hidden z-50">
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
            <span className="text-xs font-semibold">Notifications</span>
            <div className="flex items-center gap-2.5">
              {unreadCount > 0 && (
                <button
                  onClick={() => markAllRead.mutate()}
                  className="text-[10px] text-primary hover:underline"
                >
                  Mark all read
                </button>
              )}
              {visible.length > 0 && (
                <button
                  onClick={() => setConfirmClear(true)}
                  className="text-[10px] text-destructive hover:underline"
                >
                  Clear all
                </button>
              )}
            </div>
          </div>
          <div className="max-h-[70vh] overflow-y-auto">
            {visible.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-6">No notifications</p>
            ) : (
              visible.map((n) => (
                <div
                  key={n.id}
                  onClick={() => handleReply(n)}
                  className={`w-full text-left px-3 py-2.5 text-xs border-b border-border last:border-0 transition-smooth cursor-pointer ${
                    n.is_read ? "opacity-60" : "bg-primary/5 hover:bg-primary/10"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${PRIORITY_COLORS[n.priority] ?? NOTIFICATION_COLORS[n.type] ?? "bg-gray-400"}`}
                    />
                    <div className="font-medium">{n.title}</div>
                    {PRIORITY_LABELS[n.priority] && (
                      <span
                        className={`text-[9px] px-1 py-0.5 rounded border font-bold uppercase tracking-wide ${PRIORITY_LABELS[n.priority].className}`}
                      >
                        {PRIORITY_LABELS[n.priority].label}
                      </span>
                    )}
                  </div>
                  {n.message && <div className="text-muted-foreground mt-0.5">{n.message}</div>}
                  <div className="text-[10px] text-muted-foreground mt-1">
                    {new Date(n.created_at).toLocaleString()}
                  </div>
                  <div
                    className="flex items-center gap-3 mt-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => handleReply(n)}
                      className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                    >
                      <Reply className="h-3 w-3" /> View
                    </button>
                    <button
                      onClick={() => markRead.mutate(n.id)}
                      className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground hover:underline"
                    >
                      <Check className="h-3 w-3" /> Mark as read
                    </button>
                    <button
                      onClick={() => handleDelete(n.id)}
                      className="ml-auto inline-flex items-center gap-1 text-[10px] text-destructive hover:underline"
                      title="Delete notification"
                    >
                      <Trash2 className="h-3 w-3" /> Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear all notifications?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove all notifications. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleClearAll}
              className="bg-destructive text-destructive-foreground"
            >
              Clear all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
