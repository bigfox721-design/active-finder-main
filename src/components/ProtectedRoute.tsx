import { useEffect, type ReactElement } from "react";
import { useNavigate } from "@/lib/router-shim";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRole } from "@/hooks/useRole";
import { useBranch } from "@/hooks/useBranch";
import { canOpen, dashboards } from "@/lib/account-access";
import type { UserRole } from "@/lib/types";
import { Loader2 } from "lucide-react";

type Props = { children: ReactElement; requiredRole?: UserRole | UserRole[]; roles?: UserRole[] };

export const ProtectedRoute = ({ children, requiredRole, roles }: Props) => {
  const { user, loading: authLoading } = useAuth();
  const { role, loading, error } = useRole();
  const { authoritativeLoading, branchId, error: branchError } = useBranch();
  const navigate = useNavigate();
  const pending = authLoading || loading || (!!role && authoritativeLoading);
  const denied = !pending && role && !canOpen(role.role, requiredRole ?? roles);
  useEffect(() => {
    if (!authLoading && !user) navigate("/login", { replace: true });
    else if (denied && role) navigate(dashboards[role.role], { replace: true });
  }, [authLoading, user, denied, role, navigate]);

  if (pending || !user || denied)
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 aria-label="Checking access" className="h-8 w-8 animate-spin" />
      </div>
    );
  if (
    error ||
    !role ||
    role.id !== user.id ||
    branchError ||
    (role.role !== "manager" && (!branchId || branchId !== role.branch_id))
  ) {
    return (
      <main className="mx-auto max-w-md py-24 space-y-4">
        <p role="alert">
          {error?.message ??
            branchError ??
            "Access could not be verified. Ask your manager to check your account."}
        </p>
        <button className="underline mr-4" onClick={() => window.location.reload()}>
          Retry
        </button>
        <button
          className="underline"
          onClick={() => void supabase.auth.signOut({ scope: "local" })}
        >
          Sign out
        </button>
      </main>
    );
  }
  return children;
};
