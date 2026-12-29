import { createContext, useContext, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./useAuth";
import { loadAccount, type VerifiedUser } from "@/lib/account-access";

type RoleCtx = { role: VerifiedUser | null; loading: boolean; error: Error | null };
const RoleCtx = createContext<RoleCtx>({ role: null, loading: true, error: null });

export const RoleProvider = ({ children }: { children: ReactNode }) => {
  const { user, loading } = useAuth();
  const account = useQuery({
    queryKey: ["app-user", user?.id],
    enabled: !!user,
    retry: false,
    refetchOnMount: "always",
    queryFn: () => loadAccount(supabase, user!.id),
  });
  const role = user && !account.error && account.data?.id === user.id ? account.data : null;
  return (
    <RoleCtx.Provider
      value={{ role, loading: loading || (!!user && account.isPending), error: account.error }}
    >
      {children}
    </RoleCtx.Provider>
  );
};

export const useRole = () => useContext(RoleCtx);
