import type { AppUser, UserRole } from "./types";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";

export const dashboards = {
  manager: "/manager-dashboard",
  user: "/user-dashboard",
  purchase: "/purchase-dashboard",
  quality: "/quality-dashboard",
  accounts: "/accounts-dashboard",
} as const satisfies Record<UserRole, string>;

export type VerifiedUser = AppUser & { branch_id: string | null };
export function validRole(role: unknown): role is UserRole {
  return typeof role === "string" && Object.hasOwn(dashboards, role);
}

export async function loadAccount(
  client: SupabaseClient<Database>,
  id: string,
): Promise<VerifiedUser> {
  const { data, error } = await client
    .from("users")
    .select("id,name,email,role,branch_id")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("Could not verify your application profile. Please retry.");
  if (!data || data.id !== id)
    throw new Error(
      "Your sign-in account has no application profile. Ask a manager to restore access.",
    );
  if (!validRole(data.role)) throw new Error("Ask a manager to check your assigned role.");
  if (data.role !== "manager" && !data.branch_id)
    throw new Error("Ask a manager to assign your branch before signing in.");
  return { ...data, role: data.role };
}

export async function passwordLogin(
  client: SupabaseClient<Database>,
  email: string,
  password: string,
) {
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw error;
  try {
    return await loadAccount(client, data.user.id);
  } catch (problem) {
    await client.auth.signOut({ scope: "local" });
    throw problem;
  }
}

export function canOpen(role: UserRole, allowed?: UserRole | UserRole[]) {
  return (
    validRole(role) &&
    (!allowed || (Array.isArray(allowed) ? allowed.includes(role) : allowed === role))
  );
}
