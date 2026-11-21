import { useEffect, useRef, type ReactElement } from "react";
import { useNavigate } from "@/lib/router-shim";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRole } from "@/hooks/useRole";
import { Loader2 } from "lucide-react";

type Props = {
  children: ReactElement;
  requiredRole?:
    | "manager"
    | "user"
    | "purchase"
    | "quality"
    | "accounts"
    | ("manager" | "user" | "purchase" | "quality" | "accounts")[];
  roles?: ("manager" | "user" | "purchase" | "quality" | "accounts")[];
};

export const ProtectedRoute = ({ children, requiredRole, roles }: Props) => {
  const effectiveRole = requiredRole ?? roles;
  const { user, loading: authLoading } = useAuth();
  const { role, loading: roleLoading } = useRole();
  const navigate = useNavigate();
  const redirectedRef = useRef(false);

  useEffect(() => {
    if (authLoading) return;

    if (!user) {
      supabase.auth.getSession().then(({ data }) => {
        if (!data.session && !redirectedRef.current) {
          redirectedRef.current = true;
          navigate("/login", { replace: true });
        }
      });
      return;
    }

    if (effectiveRole && !roleLoading && role) {
      const allowedRoles = Array.isArray(effectiveRole) ? effectiveRole : [effectiveRole];
      if (!allowedRoles.includes(role.role as any)) {
        redirectedRef.current = true;
        const dashboardMap: Record<string, string> = {
          manager: "/manager-dashboard",
          user: "/user-dashboard",
          purchase: "/purchase-dashboard",
          quality: "/quality-dashboard",
          accounts: "/accounts-dashboard",
        };
        navigate(dashboardMap[role.role] ?? "/login", { replace: true });
      }
    }
  }, [user, authLoading, role, roleLoading, effectiveRole, navigate]);

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (effectiveRole && role && roleLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (effectiveRole && role) {
    const allowedRoles = Array.isArray(effectiveRole) ? effectiveRole : [effectiveRole];
    if (!allowedRoles.includes(role.role as any)) {
      return null;
    }
  }

  return children;
};
