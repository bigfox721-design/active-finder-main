import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useBranch } from "./useBranch";

// The generated activity_logs type omits user_role.
const activityDb = supabase as unknown as SupabaseClient;

export type ActivityLog = {
  id: string;
  branch_id: string | null;
  product_id: string | null;
  action: string;
  description: string;
  user_id: string | null;
  user_name: string | null;
  user_role: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export const useActivityLogs = (
  limit = 100,
  opts?: { allBranches?: boolean; refetchInterval?: number },
) => {
  const { branchId } = useBranch();
  const allBranches = opts?.allBranches ?? false;
  return useQuery({
    queryKey: ["activity_logs", branchId, limit, allBranches ? "all" : "branch"],
    enabled: allBranches || !!branchId,
    queryFn: async () => {
      let q = activityDb
        .from("activity_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (!allBranches && branchId) q = q.or(`branch_id.eq.${branchId},branch_id.is.null`);
      const { data, error } = await q;
      if (error) throw error;
      return data as ActivityLog[];
    },
    refetchInterval: opts?.refetchInterval,
  });
};

export const useCreateActivityLog = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      branch_id?: string;
      product_id?: string;
      action: string;
      description: string;
      user_name?: string;
      metadata?: Record<string, unknown>;
    }) => {
      const user = (await supabase.auth.getUser()).data.user;
      if (!user) throw new Error("Authentication required");
      const { data: appUser, error: lookupError } = await supabase
        .from("users")
        .select("role,branch_id")
        .eq("id", user.id)
        .single();
      if (lookupError || !appUser) throw new Error("Could not verify activity author");
      const userRole = appUser.role;
      const { error } = await activityDb.from("activity_logs").insert({
        branch_id: input.branch_id ?? appUser.branch_id,
        product_id: input.product_id ?? null,
        action: input.action,
        description: input.description,
        user_id: user?.id ?? null,
        user_name: input.user_name ?? user?.email?.split("@")[0] ?? "Unknown",
        user_role: userRole ?? null,
        metadata: input.metadata ?? {},
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["activity_logs"] });
    },
  });
};
