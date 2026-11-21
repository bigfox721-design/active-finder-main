import { useState, useRef, useEffect } from "react";
import { Bell, Reply, Check, Trash2 } from "lucide-react";
import { useNavigate } from "@/lib/router-shim";
import { supabase } from "@/integrations/supabase/client";
import { useRole } from "@/hooks/useRole";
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

const NOTIFICATION_LINKS: Record<string, string> = {
  material_transfer: "/material-transfer",
  production_completed: "/quality-checks",
  quality_check: "/quality-checks",
  quality_rejection: "/quality-checks",
  quality_passed: "/quality-status",
  quality_resubmission: "/quality-checks",
  purchase_request: "/purchase-requests",
  purchase_approved: "/purchase-requests",
  stock_alert: "/stock",
  sales: "/sales",
  manager_exception: "/manager-dashboard",
  manager_exception_approved: "/manager-dashboard",
  manager_exception_rejected: "/manager-dashboard",
  qa_approved_billing: "/sales",
  customer_requirement_created: "/customer-requirements",
  production_required: "/production-order",
  requirement_fully_fulfilled: "/customer-requirements",
  requirement_partially_fulfilled: "/customer-requirements",
  material_shortage: "/raw-materials",
  production_exception: "/production-order",
  purchase_exception: "/purchase-requests",
  billing_exception: "/sales",
  zoho_sync_failed: "/zoho-integration",
  zoho_sync_completed: "/zoho-integration",
  production_batch_ready: "/quality-checks",
  rework_completed: "/quality-checks",
  batch_pending_reinspection: "/quality-checks",
  po_approved: "/purchase-orders",
  po_confirmed: "/purchase-orders",
  goods_receipt_required: "/goods-receipt",
  qa_stock_available: "/sales",
  invoice_ready: "/sales",
  billing_blocked: "/sales",
  materials_available: "/production-order",
  rework_task_created: "/production-order",
  qa_result_available: "/quality-status",
};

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
    const base = NOTIFICATION_LINKS[n.type] ?? "/material-transfer";

    // Manager approval notifications for a recorded QC inspection open the
    // QC Approvals page focused on that exact inspection (reference_id is the
    // quality_checks.id for notifications created by useQualityChecks).
    // Outcome notifications created by process_qa_result keep their existing
    // routing because their reference_id is a finished_goods.id.
    if (n.type === "quality_passed" && n.reference_id && userRole === "manager") {
      const { data } = await (supabase as any)
        .from("quality_checks")
        .select("id")
        .eq("id", n.reference_id)
        .maybeSingle();
      if (data?.id) {
        navigate(`/qc-approvals?qc=${data.id}`);
        return;
      }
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
