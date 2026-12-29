import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  buildUserRequest,
  processUserRequest,
  type UserOperationResult,
} from "@/lib/user-management-core";

const admin = supabaseAdmin as unknown as SupabaseClient;

const createUserInputSchema = z.object({
  email: z.string().max(255),
  name: z.string().max(200),
  role: z.string().max(32),
  branch_id: z.string().max(64).nullable().optional(),
  password: z.string().max(200).optional(),
  confirm_manager: z.boolean().optional(),
  lookup_only: z.boolean().optional(),
  restore_user_id: z.string().max(64).optional(),
});

/**
 * Manager-only user creation / restoration executed on the app server with
 * the service-role client. Replaces the stale Supabase edge function path so
 * profile creation, orphan recovery and duplicate handling always run the
 * current code without requiring an edge redeploy.
 */
export const createUserAccountServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => createUserInputSchema.parse(input))
  .handler(async ({ data, context }): Promise<UserOperationResult> => {
    const userDb = context.supabase as unknown as SupabaseClient;
    const { data: caller, error } = await userDb
      .from("users")
      .select("role")
      .eq("id", context.userId)
      .maybeSingle();

    if (error) {
      return {
        status: 500,
        body: { error: "Could not verify manager access", code: "CALLER_LOOKUP_FAILED" },
      };
    }

    const callerRole = (caller as { role?: string } | null)?.role ?? null;
    return processUserRequest(admin, callerRole, buildUserRequest(data));
  });
