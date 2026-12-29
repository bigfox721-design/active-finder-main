import { createContext, useContext, useRef, ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRole } from "./useRole";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toast } from "sonner";
import { useAuth } from "./useAuth";

export type Branch = { id: string; name: string };

type Ctx = {
  error: string | null;
  /**
   * The single active branch used by every branch-based page.
   *
   * This is the server-authoritative value:
   *  - manager: public.user_branch_selection.selected_branch_id (NULL if unset)
   *  - everyone else: public.users.branch_id
   *
   * There is deliberately no localStorage fallback: a missing selection must
   * fail closed instead of silently showing another branch's data.
   */
  branchId: string | null;
  /** @deprecated Kept for compatibility; identical to `branchId`. */
  authoritativeBranchId: string | null;
  authoritativeLoading: boolean;
  setBranchId: (id: string) => void;
  branches: Branch[];
  loading: boolean;
};

const BranchCtx = createContext<Ctx>({
  error: null,
  branchId: null,
  authoritativeBranchId: null,
  authoritativeLoading: true,
  setBranchId: () => {},
  branches: [],
  loading: true,
});

const STORAGE_KEY = "selected_branch_id";

/**
 * Query keys that describe the user/branch context itself. They must not be
 * invalidated when the active branch changes, otherwise the selector would
 * briefly lose its own source of truth.
 */
const CONTEXT_QUERY_KEYS = new Set(["branches", "user-branch-selection", "app-user", "profile"]);

export const BranchProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const storageKey = user?.id ? `${STORAGE_KEY}_${user.id}` : STORAGE_KEY;

  const readStored = () =>
    typeof window !== "undefined" ? window.localStorage.getItem(storageKey) : null;

  const safeSet = (id: string) => {
    if (typeof window !== "undefined") window.localStorage.setItem(storageKey, id);
  };

  const { role: account, loading: roleLoading } = useRole();
  const manager = account?.role === "manager";
  const switching = useRef(false);
  // Selection RPC and table predate the generated database types.
  const db = supabase as unknown as SupabaseClient;
  const {
    data: branches = [],
    isLoading: branchesLoading,
    error: branchError,
  } = useQuery({
    queryKey: ["branches", user?.id, account?.role, account?.branch_id],
    enabled: !!account,
    queryFn: async () => {
      // Transfers need destination names, even for a fixed-branch account.
      const { data, error } = await supabase.from("branches").select("id,name").order("name");
      if (error) throw error;
      return data as Branch[];
    },
  });

  const selectionKey = ["user-branch-selection", user?.id, branches.map((b) => b.id).join("|")];
  const selection = useQuery({
    queryKey: selectionKey,
    enabled: manager && branches.length > 0 && !branchError,
    retry: false,
    queryFn: async () => {
      const { data, error } = await db
        .from("user_branch_selection")
        .select("selected_branch_id")
        .eq("user_id", user!.id)
        .maybeSingle();
      if (error) throw error;
      const current = branches.find((b) => b.id === data?.selected_branch_id);
      if (current) return current.id;
      const candidate = branches.find((b) => b.id === readStored()) ?? branches[0];
      const result = await db.rpc("set_selected_branch", { p_branch_id: candidate.id });
      if (result.error) throw result.error;
      safeSet(candidate.id);
      return candidate.id;
    },
  });
  const setBranchId = async (id: string) => {
    if (!manager || !user || switching.current || !branches.some((b) => b.id === id)) return;
    switching.current = true;
    try {
      await queryClient.cancelQueries({ queryKey: selectionKey });
      const { error } = await db.rpc("set_selected_branch", { p_branch_id: id });
      if (error) throw error;
      if ((await supabase.auth.getSession()).data.session?.user.id !== user.id) return;
      queryClient.setQueryData(selectionKey, id);
      safeSet(id);
      await queryClient.invalidateQueries({
        predicate: (q) => !CONTEXT_QUERY_KEYS.has(String(q.queryKey[0] ?? "")),
      });
    } catch {
      toast.error("Could not switch branch. Please retry.");
      await queryClient.invalidateQueries({ queryKey: selectionKey });
    } finally {
      switching.current = false;
    }
  };

  const authoritativeLoading = roleLoading || branchesLoading || (manager && selection.isLoading);
  const candidate = manager ? selection.data : account?.branch_id;
  const authoritativeBranchId = branches.find((b) => b.id === candidate)?.id ?? null;
  const error =
    branchError || (manager && selection.error)
      ? "Could not verify your branch. Please retry."
      : account &&
          !authoritativeLoading &&
          !authoritativeBranchId &&
          (!manager || branches.length > 0)
        ? "Your assigned branch is unavailable. Ask a manager to review your access."
        : null;

  return (
    <BranchCtx.Provider
      value={{
        error,
        branchId: authoritativeBranchId,
        authoritativeBranchId,
        authoritativeLoading,
        setBranchId,
        branches,
        loading: authoritativeLoading,
      }}
    >
      {children}
    </BranchCtx.Provider>
  );
};

export const useBranch = () => useContext(BranchCtx);
