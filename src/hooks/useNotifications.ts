import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "./useBranch";
import { useRole } from "./useRole";

export type Notification = {
  id: string;
  branch_id: string;
  type: string;
  title: string;
  message: string | null;
  reference_id: string | null;
  is_read: boolean;
  target_role: string | null;
  priority: string;
  module: string | null;
  created_at: string;
};

const ROLE_NOTIFICATION_MAP: Record<string, string[]> = {
  quality: [
    "production_completed",
    "quality_check",
    "quality_passed",
    "quality_resubmission",
    "production_batch_ready",
    "rework_completed",
    "batch_pending_reinspection",
  ],
  purchase: [
    "purchase_request",
    "purchase_approved",
    "material_transfer",
    "material_shortage",
    "stock_alert",
    "po_approved",
    "po_confirmed",
    "goods_receipt_required",
    "purchase_order",
    "proforma_invoice",
    "payment_completed",
    "purchase_bill",
    "purchase_bill_finalized",
    "goods_receipt",
  ],
  accounts: [
    "sales",
    "purchase_request",
    "quality_rejection",
    "quality_passed",
    "qa_approved_billing",
    "requirement_partially_fulfilled",
    "customer_requirement_created",
    "qa_stock_available",
    "invoice_ready",
    "billing_blocked",
    "zoho_sync_failed",
    "zoho_sync_completed",
    "purchase_order",
    "proforma_invoice",
    "payment_approved",
    "payment_rejected",
    "payment_completed",
    "purchase_bill",
    "purchase_bill_finalized",
    "goods_receipt",
  ],
  manager: [
    "production_completed",
    "quality_check",
    "quality_rejection",
    "quality_passed",
    "quality_resubmission",
    "purchase_request",
    "purchase_approved",
    "material_transfer",
    "sales",
    "stock_alert",
    "manager_exception",
    "manager_exception_approved",
    "manager_exception_rejected",
    "qa_approved_billing",
    "customer_requirement_created",
    "production_required",
    "requirement_fully_fulfilled",
    "material_shortage",
    "production_exception",
    "purchase_exception",
    "billing_exception",
    "zoho_sync_failed",
    "purchase_order",
    "proforma_invoice",
    "payment_approval",
    "payment_approved",
    "payment_rejected",
    "payment_completed",
    "purchase_bill",
    "purchase_bill_finalized",
    "goods_receipt",
  ],
  user: [
    "production_completed",
    "quality_rejection",
    "quality_passed",
    "manager_exception_approved",
    "manager_exception_rejected",
    "production_required",
    "materials_available",
    "material_shortage",
    "rework_task_created",
    "qa_result_available",
  ],
};

export const useNotifications = () => {
  const { branchId, loading } = useBranch();
  const { role } = useRole();
  const userRole = role?.role;
  return useQuery({
    queryKey: ["notifications", branchId, userRole],
    enabled: !!branchId && !loading,
    queryFn: async () => {
      const q = (supabase as any)
        .from("notifications")
        .select("*")
        .eq("branch_id", branchId)
        .order("created_at", { ascending: false });
      const { data, error } = await q;
      if (error) throw error;
      const all = data as Notification[];
      if (!userRole) return all;
      const allowedTypes = ROLE_NOTIFICATION_MAP[userRole] ?? [];
      return all.filter((n) => {
        if (n.target_role && n.target_role !== userRole) return false;
        if (allowedTypes.length === 0) return true;
        return allowedTypes.includes(n.type);
      });
    },
    refetchInterval: 15_000,
  });
};

export const useUnreadCount = () => {
  const { branchId, loading } = useBranch();
  const { role } = useRole();
  const userRole = role?.role;
  return useQuery({
    queryKey: ["notifications", branchId, "unread", userRole],
    enabled: !!branchId && !loading,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("notifications")
        .select("*")
        .eq("branch_id", branchId)
        .eq("is_read", false);
      if (error) throw error;
      const all = data as Notification[];
      if (!userRole) return all.length;
      const allowedTypes = ROLE_NOTIFICATION_MAP[userRole] ?? [];
      return all.filter((n) => {
        if (n.target_role && n.target_role !== userRole) return false;
        if (allowedTypes.length === 0) return true;
        return allowedTypes.includes(n.type);
      }).length;
    },
    refetchInterval: 15_000,
  });
};

export const useMarkAsRead = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  return useMutation({
    mutationFn: async (id: string) => {
      if (!branchId) throw new Error("No branch selected");
      const { error } = await (supabase as any)
        .from("notifications")
        .update({ is_read: true })
        .eq("id", id)
        .eq("branch_id", branchId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
};

export const useMarkAllAsRead = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  return useMutation({
    mutationFn: async () => {
      if (!branchId) throw new Error("No branch selected");
      const { error } = await (supabase as any)
        .from("notifications")
        .update({ is_read: true })
        .eq("branch_id", branchId)
        .eq("is_read", false);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
};

export const useClearAllNotifications = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  return useMutation({
    mutationFn: async () => {
      if (!branchId) throw new Error("No branch selected");
      const { error } = await (supabase as any)
        .from("notifications")
        .delete()
        .eq("branch_id", branchId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
};

export const useDeleteNotification = () => {
  const qc = useQueryClient();
  const { branchId } = useBranch();
  return useMutation({
    mutationFn: async (id: string) => {
      if (!branchId) throw new Error("No branch selected");
      const { error } = await (supabase as any)
        .from("notifications")
        .delete()
        .eq("id", id)
        .eq("branch_id", branchId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
};
