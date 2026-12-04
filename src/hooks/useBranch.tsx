import { createContext, useContext, useEffect, useRef, ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./useAuth";

export type Branch = { id: string; name: string };

type Ctx = {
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
const CONTEXT_QUERY_KEYS = new Set([
  "branches",
  "user-role",
  "user-branch-id",
  "user-branch-selection",
  "app-user",
  "profile",
]);

export const BranchProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const storageKey = user?.id ? `${STORAGE_KEY}_${user.id}` : STORAGE_KEY;

  const readStored = () =>
    typeof window !== "undefined" ? window.localStorage.getItem(storageKey) : null;

  const safeSet = (id: string) => {
    if (typeof window !== "undefined") window.localStorage.setItem(storageKey, id);
  };

  const autoSelectedRef = useRef<string | null>(null);

  const { data: branches = [], isLoading: branchesLoading } = useQuery({
    queryKey: ["branches"],
    queryFn: async () => {
      const { data, error } = await supabase.from("branches").select("*").order("name");
      if (error) throw error;
      return data as Branch[];
    },
  });

  // A new signed-in user, or a changed set of visible branches (for example
  // after the selected branch was deleted), must get a fresh default selection.
  const branchSignature = branches.map((branch) => branch.id).join("|");
  useEffect(() => {
    autoSelectedRef.current = null;
  }, [user?.id, branchSignature]);

  const { data: userRole, isLoading: roleLoading } = useQuery({
    queryKey: ["user-role", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data } = await supabase.from("users").select("role").eq("id", user!.id).single();
      return (data?.role as string | null) ?? null;
    },
  });

  const { data: dbBranchId, isLoading: dbBranchLoading } = useQuery({
    queryKey: ["user-branch-id", user?.id],
    enabled: !!user?.id && !!userRole && userRole !== "manager",
    queryFn: async () => {
      const { data } = await supabase.from("users").select("branch_id").eq("id", user!.id).single();
      return (data?.branch_id as string | null) ?? null;
    },
  });

  const { data: serverSelection, isLoading: selectionLoading } = useQuery({
    queryKey: ["user-branch-selection", user?.id],
    enabled: !!user?.id && userRole === "manager",
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await (supabase as any)
        .from("user_branch_selection")
        .select("selected_branch_id")
        .eq("user_id", user!.id)
        .maybeSingle();
      if (error) throw error;
      return (data?.selected_branch_id as string | null) ?? null;
    },
  });

  // Managers must always have a server-side selection. If none exists (or the
  // stored selection is no longer visible/authorised), mirror the existing UI
  // preference or the first visible branch into the server table.
  //
  // The optimistic cache write keeps every page on the same branch while the
  // RPC is in flight; a failure drops the optimistic value so the real server
  // row wins and the app fails closed.
  useEffect(() => {
    if (userRole !== "manager" || selectionLoading || !user?.id || !branches.length) return;
    if (autoSelectedRef.current === user.id) return;
    autoSelectedRef.current = user.id;

    const visibleSelection =
      serverSelection && branches.some((branch) => branch.id === serverSelection)
        ? serverSelection
        : null;

    if (visibleSelection) {
      safeSet(visibleSelection);
      return;
    }

    const stored = readStored();
    const candidate = branches.find((branch) => branch.id === stored)?.id ?? branches[0].id;

    safeSet(candidate);
    queryClient.setQueryData(["user-branch-selection", user.id], candidate);

    (supabase as any)
      .rpc("set_selected_branch", { p_branch_id: candidate })
      .then(({ error }: { error: any }) => {
        if (error) {
          console.warn(
            "[branch] Could not persist the server-side branch selection:",
            error.message,
          );
          queryClient.invalidateQueries({ queryKey: ["user-branch-selection", user.id] });
          return;
        }
        queryClient.setQueryData(["user-branch-selection", user.id], candidate);
      })
      .catch((error: any) => {
        console.warn("[branch] Branch selection RPC failed:", error?.message);
        queryClient.invalidateQueries({ queryKey: ["user-branch-selection", user.id] });
      });
  }, [userRole, selectionLoading, serverSelection, user?.id, branches, queryClient]);

  const setBranchId = (id: string) => {
    // Never allow a branch the current user cannot see/select.
    if (!branches.some((branch) => branch.id === id)) return;

    safeSet(id);

    if (userRole === "manager" && user?.id) {
      // Optimistic: the selector must not snap back while the RPC is in flight.
      queryClient.setQueryData(["user-branch-selection", user.id], id);

      (supabase as any)
        .rpc("set_selected_branch", { p_branch_id: id })
        .then(({ error }: { error: any }) => {
          if (error) {
            console.warn("[branch] Could not persist the branch selection:", error.message);
            // Drop the optimistic value; the real server row wins.
            queryClient.invalidateQueries({ queryKey: ["user-branch-selection", user.id] });
          }
        })
        .catch((error: any) => {
          console.warn("[branch] Branch selection RPC failed:", error?.message);
          queryClient.invalidateQueries({ queryKey: ["user-branch-selection", user.id] });
        });
    }

    // Every branch-scoped query is now stale. Context queries are excluded so
    // the branch selector and role/profile lookups keep their own source of
    // truth and do not flicker.
    queryClient.invalidateQueries({
      predicate: (query) => !CONTEXT_QUERY_KEYS.has(String(query.queryKey[0] ?? "")),
    });
  };

  // Server-authoritative active branch. No localStorage fallback.
  const authoritativeBranchId =
    userRole === "manager" ? (serverSelection ?? null) : (dbBranchId ?? null);

  // A manager with branches but no server selection is about to be given the
  // default branch by the effect above. Treat that moment as loading so pages
  // never flash a "no branch" state before the selection is established.
  const managerSelectionPending =
    userRole === "manager" &&
    !serverSelection &&
    branches.length > 0 &&
    autoSelectedRef.current !== user?.id;

  const authoritativeLoading =
    branchesLoading ||
    roleLoading ||
    (userRole === "manager"
      ? selectionLoading || managerSelectionPending
      : !!userRole && dbBranchLoading);

  return (
    <BranchCtx.Provider
      value={{
        branchId: authoritativeBranchId,
        authoritativeBranchId,
        authoritativeLoading,
        setBranchId,
        branches,
        loading: branchesLoading,
      }}
    >
      {children}
    </BranchCtx.Provider>
  );
};

export const useBranch = () => useContext(BranchCtx);
