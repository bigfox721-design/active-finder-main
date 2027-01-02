import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { accountTransaction } from "../../mysql/api.mjs";
import { mysqlClient } from "@/integrations/supabase/mysql-client";
import {
  buildUserRequest,
  processUserRequest,
  type UserOperationResult,
} from "@/lib/user-management-core";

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
 * Account and profile changes share the authenticated manager's transaction.
 */
export const createUserAccountServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => createUserInputSchema.parse(input))
  .handler(async ({ data, context }): Promise<UserOperationResult> => {
    return accountTransaction(context.sessionToken, (local) =>
      processUserRequest(
        mysqlClient({ token: context.sessionToken, local }),
        "manager",
        buildUserRequest(data),
        false,
      ),
    );
  });
