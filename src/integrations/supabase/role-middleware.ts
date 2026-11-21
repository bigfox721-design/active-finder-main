/**
 * Helpers to verify the authenticated user's role.
 * Call these inside a server function after requireSupabaseAuth has run.
 *
 * The role is always read from public.users through the user-scoped
 * Supabase client (RLS-protected, database-authoritative). Never use
 * user_metadata or client-supplied roles here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { UserRole } from "@/lib/types";

export async function requireManagerRole(supabase: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await (supabase as any)
    .from("users")
    .select("role")
    .eq("id", userId)
    .single();

  if (error || !data) {
    throw new Error("Forbidden: User record not found");
  }

  if (data.role !== "manager") {
    throw new Error("Forbidden: Manager role required");
  }
}

/**
 * Verify the user's public.users role is one of `allowedRoles`.
 * Throws "Forbidden" when the user record is missing or the role is not allowed.
 */
export async function requireRole(
  supabase: SupabaseClient,
  userId: string,
  allowedRoles: UserRole[],
): Promise<void> {
  const { data, error } = await (supabase as any)
    .from("users")
    .select("role")
    .eq("id", userId)
    .single();

  if (error || !data) {
    throw new Error("Forbidden: User record not found");
  }

  if (!allowedRoles.includes(data.role as UserRole)) {
    throw new Error(`Forbidden: Requires role: ${allowedRoles.join(" or ")}`);
  }
}
