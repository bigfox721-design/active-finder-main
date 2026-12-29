import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import type { Session, User } from "@supabase/supabase-js";

type AuthCtx = {
  user: User | null;
  session: Session | null;
  loading: boolean;
};

const Ctx = createContext<AuthCtx>({ user: null, session: null, loading: true });

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const cache = useQueryClient();
  useEffect(() => {
    let currentId: string | undefined;
    // Supabase sends INITIAL_SESSION as well as later sign-in/sign-out events.
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (currentId !== next?.user.id || event === "SIGNED_OUT") {
        cache.clear();
        currentId = next?.user.id;
      }
      setSession(next);
      setLoading(false);
    });
    return () => sub.subscription.unsubscribe();
  }, [cache]);

  return (
    <Ctx.Provider value={{ user: session?.user ?? null, session, loading }}>
      {children}
    </Ctx.Provider>
  );
};

export const useAuth = () => useContext(Ctx);
