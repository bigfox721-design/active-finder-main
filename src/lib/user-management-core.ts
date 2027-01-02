import type { SupabaseClient, User } from "@supabase/supabase-js";

export const ALLOWED_USER_ROLES = ["manager", "user", "purchase", "quality", "accounts"] as const;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CreateUserRequest = {
  email: string;
  name: string;
  role: string;
  branch_id: string | null;
  password?: string;
  confirm_manager?: boolean;
  lookup_only?: boolean;
  restore_user_id?: string;
};

export type CreateUserInput = {
  email: string;
  name: string;
  role: string;
  branch_id?: string | null;
  password?: string;
  confirm_manager?: boolean;
  lookup_only?: boolean;
  restore_user_id?: string;
};

/**
 * Converts parsed server-function input into the request shape consumed by
 * processUserRequest. Optional keys are presence-checked downstream, so do
 * not attach keys whose values are undefined.
 */
export function buildUserRequest(data: CreateUserInput): CreateUserRequest {
  const request: CreateUserRequest = {
    email: data.email,
    name: data.name,
    role: data.role,
    branch_id: data.branch_id ?? null,
  };
  if (data.password !== undefined) request.password = data.password;
  if (data.confirm_manager !== undefined) request.confirm_manager = data.confirm_manager;
  if (data.lookup_only !== undefined) request.lookup_only = data.lookup_only;
  if (data.restore_user_id !== undefined) request.restore_user_id = data.restore_user_id;
  return request;
}

export type UserOperationBody = {
  error?: string;
  code?: string;
  success?: boolean;
  repaired?: boolean;
  user_id?: string;
  existing_user?: {
    id: string;
    name: string | null;
    email: string | null;
    role: string;
    branch_id: string | null;
  };
  user?: {
    id: string;
    name: string;
    email: string;
    role: string;
    branch_id: string | null;
  };
};

export type UserOperationResult = {
  status: number;
  body: UserOperationBody;
};

type ExistingUser = {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  branch_id: string | null;
};

type ProfileInput = {
  id: string;
  name: string;
  email: string;
  role: string;
  branch_id: string | null;
};

const profileColumns = "id,name,email,role,branch_id";

function result(status: number, body: UserOperationBody): UserOperationResult {
  return { status, body };
}

function isDuplicateAuthError(error: { code?: string | null; message?: string | null }): boolean {
  const code = error.code ?? "";
  const message = error.message ?? "";
  return (
    code === "email_exists" ||
    code === "user_already_exists" ||
    /already registered|already been registered|already exists|duplicate/i.test(message)
  );
}

async function findProfileByEmail(
  admin: SupabaseClient,
  normalizedEmail: string,
): Promise<{ profile: ExistingUser | null; errorMessage: string | null }> {
  const { data, error } = await admin
    .from("users")
    .select(profileColumns)
    .ilike("email", "%" + normalizedEmail.replace(/[\\%_]/g, "\\$&") + "%");
  if (error) return { profile: null, errorMessage: error.message };
  const rows = (data ?? []) as ExistingUser[];
  const match = rows.find(
    (row) => typeof row.email === "string" && row.email.trim().toLowerCase() === normalizedEmail,
  );
  return { profile: match ?? null, errorMessage: null };
}

async function findProfileById(
  admin: SupabaseClient,
  id: string,
): Promise<{ profile: ExistingUser | null; errorMessage: string | null }> {
  const { data, error } = await admin
    .from("users")
    .select(profileColumns)
    .eq("id", id)
    .maybeSingle();
  if (error) return { profile: null, errorMessage: error.message };
  return { profile: (data as ExistingUser | null) ?? null, errorMessage: null };
}

async function findAuthUserByEmail(
  admin: SupabaseClient,
  normalizedEmail: string,
): Promise<{ user: User | null; errorMessage: string | null }> {
  const perPage = 1000;
  try {
    for (let page = 1; page <= 20; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
      if (error || !Array.isArray(data?.users)) {
        return { user: null, errorMessage: "Invalid authentication lookup response" };
      }
      const match = data.users.find(
        (candidate) => (candidate.email ?? "").trim().toLowerCase() === normalizedEmail,
      );
      if (match) return { user: match, errorMessage: null };
      if (!data.nextPage && data.users.length < perPage) {
        return { user: null, errorMessage: null };
      }
    }
  } catch {
    return { user: null, errorMessage: "Authentication lookup failed" };
  }
  return { user: null, errorMessage: "Authentication lookup limit reached" };
}

function matchesProfile(saved: ExistingUser | null, expected: ProfileInput): boolean {
  return (
    !!saved &&
    saved.id === expected.id &&
    saved.email === expected.email &&
    saved.name === expected.name &&
    saved.role === expected.role &&
    saved.branch_id === expected.branch_id
  );
}

async function saveProfile(admin: SupabaseClient, profile: ProfileInput, hasProfileTrigger:boolean): Promise<boolean> {
  if(!hasProfileTrigger){
    const inserted=await admin.from("users").insert(profile).select(profileColumns).single();
    return !inserted.error && matchesProfile((inserted.data as ExistingUser) ?? null,profile);
  }
  const { id, ...fields } = profile;
  // Complete only the newly created trigger default; a concurrent assignment wins.
  const updated = await admin
    .from("users")
    .update(fields)
    .eq("id", id)
    .eq("email", fields.email)
    .eq("role", "user")
    .is("branch_id", null)
    .select(profileColumns)
    .maybeSingle();
  if (updated.error) return false;
  if (updated.data) return matchesProfile(updated.data as ExistingUser, profile);

  // Missing trigger is recoverable. Never overwrite a concurrent profile.
  const inserted = await admin.from("users").insert(profile).select(profileColumns).single();
  return !inserted.error && matchesProfile((inserted.data as ExistingUser) ?? null, profile);
}

async function handleExistingAuth(
  admin: SupabaseClient,
  account: User | null,
  fields: Omit<ProfileInput, "id">,
  restoring: boolean,
): Promise<UserOperationResult> {
  if (!account || account.email?.trim().toLowerCase() !== fields.email) {
    return result(409, {
      error: "Account email changed. Check the account again.",
      code: "IDENTITY_MISMATCH",
    });
  }
  const lookup = await findProfileById(admin, account.id);
  if (lookup.errorMessage) {
    return result(500, {
      error: "Could not check the existing profile.",
      code: "USER_LOOKUP_FAILED",
    });
  }
  if (lookup.profile) {
    return result(409, {
      error: "This account already has a profile. Review its existing role and branch.",
      code: "EMAIL_EXISTS",
      existing_user: lookup.profile,
    });
  }
  if (
    !account.email_confirmed_at ||
    account.is_anonymous ||
    account.is_sso_user ||
    ("mfa_required" in account && account.mfa_required) ||
    ("has_password" in account && !account.has_password) ||
    account.deleted_at ||
    (account.banned_until && Date.parse(account.banned_until) > Date.now())
  ) {
    return result(403, {
      error: "This account requires administrator review before restoration.",
      code: "ACCOUNT_REVIEW_REQUIRED",
    });
  }
  if (!restoring) {
    return result(409, {
      code: "PROFILE_MISSING",
      user_id: account.id,
      error: "This email has a sign-in account but no application profile.",
    });
  }

  const profile = { ...fields, id: account.id };
  const { data, error } = await admin.from("users").insert(profile).select(profileColumns).single();
  if (error?.code === "23505") {
    return result(409, {
      error: "A profile was added concurrently. Refresh the list.",
      code: "PROFILE_CONFLICT",
    });
  }
  if (error || !matchesProfile((data as ExistingUser) ?? null, profile)) {
    return result(500, {
      error: "Could not save and verify the application profile.",
      code: "PROFILE_SAVE_FAILED",
    });
  }
  return result(200, { success: true, repaired: true, user_id: account.id, user: profile });
}

export async function processUserRequest(
  admin: SupabaseClient,
  callerRole: string | null,
  payload: CreateUserRequest,
  hasProfileTrigger=true,
): Promise<UserOperationResult> {
  try {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return result(400, { error: "Invalid request body", code: "INVALID_BODY" });
    }

    const lookupOnly = payload.lookup_only === true;
    if (
      "lookup_only" in payload &&
      (!lookupOnly || "password" in payload || "restore_user_id" in payload)
    ) {
      return result(400, { error: "Invalid account lookup", code: "INVALID_LOOKUP" });
    }

    const restoring = payload.restore_user_id !== undefined;
    const restoreId = typeof payload.restore_user_id === "string" ? payload.restore_user_id : "";
    if (restoring && (!UUID_REGEX.test(restoreId) || "password" in payload)) {
      return result(400, { error: "Invalid profile restoration request", code: "INVALID_RESTORE" });
    }

    const rawEmail = typeof payload.email === "string" ? payload.email : "";
    const rawPassword = typeof payload.password === "string" ? payload.password : "";
    const rawName = typeof payload.name === "string" ? payload.name : "";
    const rawRole = typeof payload.role === "string" ? payload.role : "";
    const rawBranchId =
      typeof payload.branch_id === "string" && payload.branch_id.trim()
        ? payload.branch_id.trim()
        : null;

    const email = rawEmail.trim().toLowerCase();
    const password = rawPassword;
    const name = rawName.trim();
    const role = rawRole.trim().toLowerCase();
    const branchId = rawBranchId;

    if (!email || (!restoring && !lookupOnly && !password) || !name || !role) {
      return result(400, {
        error: "Name, email, password and role are required",
        code: "VALIDATION_ERROR",
      });
    }
    if (email.length > 255 || !EMAIL_REGEX.test(email)) {
      return result(400, { error: "Enter a valid email address", code: "INVALID_EMAIL" });
    }
    if (!lookupOnly && !restoring && (password.length < 6 || new TextEncoder().encode(password).length > 72)) {
      return result(400, { error: "Password must be 6 to 72 characters", code: "WEAK_PASSWORD" });
    }
    if (!(ALLOWED_USER_ROLES as readonly string[]).includes(role)) {
      return result(400, {
        error: `Invalid role. Allowed roles: ${ALLOWED_USER_ROLES.join(", ")}`,
        code: "INVALID_ROLE",
      });
    }
    if (!lookupOnly && role === "manager" && payload.confirm_manager !== true) {
      return result(400, {
        error: "Confirm manager access before continuing.",
        code: "MANAGER_CONFIRMATION_REQUIRED",
      });
    }
    if (role === "manager" && payload.branch_id != null) {
      return result(400, {
        error: "Managers select their active branch after login.",
        code: "INVALID_BRANCH",
      });
    }
    if (role !== "manager" && !branchId) {
      return result(400, { error: "Select a branch for this user.", code: "BRANCH_REQUIRED" });
    }
    if (branchId && !UUID_REGEX.test(branchId)) {
      return result(400, { error: "Invalid branch selection", code: "INVALID_BRANCH" });
    }

    if (callerRole !== "manager") {
      return result(403, { error: "Only managers can create users", code: "FORBIDDEN" });
    }

    if (branchId) {
      const { data: branch, error: branchError } = await admin
        .from("branches")
        .select("id")
        .eq("id", branchId)
        .maybeSingle();
      if (branchError) {
        return result(500, {
          error: "Could not verify the selected branch.",
          code: "BRANCH_LOOKUP_FAILED",
        });
      }
      if (!branch) {
        return result(400, { error: "Selected branch was not found", code: "BRANCH_NOT_FOUND" });
      }
    }

    const existingLookup = await findProfileByEmail(admin, email);
    if (existingLookup.errorMessage) {
      return result(500, {
        error: "Could not check existing application profiles.",
        code: "USER_LOOKUP_FAILED",
      });
    }
    if (existingLookup.profile) {
      if (restoring && existingLookup.profile.id !== restoreId) {
        return result(409, {
          error: "A different profile uses this email. Review both accounts.",
          code: "IDENTITY_MISMATCH",
        });
      }
      return result(409, {
        error: `This email is already registered to ${existingLookup.profile.name || "an existing user"}. Update that user's role/branch instead, or use a different email.`,
        code: "EMAIL_EXISTS",
        existing_user: existingLookup.profile,
      });
    }

    const fields = { name, email, role, branch_id: branchId };

    if (lookupOnly) {
      const lookup = await findAuthUserByEmail(admin, email);
      if (lookup.errorMessage) {
        return result(502, {
          error: "Could not check sign-in accounts.",
          code: "AUTH_LOOKUP_FAILED",
        });
      }
      if (!lookup.user) {
        return result(404, {
          error: "No sign-in account found. Enter a password to create a new user.",
          code: "ACCOUNT_NOT_FOUND",
        });
      }
      return handleExistingAuth(admin, lookup.user, fields, false);
    }

    if (restoring) {
      const { data, error } = await admin.auth.admin.getUserById(restoreId);
      if (error) {
        return result(502, {
          error: "Could not verify the selected account.",
          code: "AUTH_LOOKUP_FAILED",
        });
      }
      if (data.user?.id !== restoreId) {
        return result(409, { error: "Account identity changed.", code: "IDENTITY_MISMATCH" });
      }
      return handleExistingAuth(admin, data.user, fields, true);
    }

    const { data: authData, error: authError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
    });

    if (authError) {
      if (isDuplicateAuthError(authError)) {
        const lookup = await findAuthUserByEmail(admin, email);
        if (lookup.errorMessage || !lookup.user) {
          return result(502, {
            error: "Could not verify the existing authentication account. No profile was restored.",
            code: "AUTH_LOOKUP_FAILED",
          });
        }
        return handleExistingAuth(admin, lookup.user, fields, false);
      }
      return result(400, { error: authError.message, code: "AUTH_CREATE_FAILED" });
    }

    const saved = await saveProfile(admin, { id: authData.user.id, ...fields },hasProfileTrigger);
    if (!saved) {
      return result(500, {
        error: hasProfileTrigger
          ? "Sign-in created, but the assigned profile could not be verified. Refresh the list and review the account before retrying."
          : "Account creation was rolled back because the profile could not be verified.",
        code: "PROFILE_SAVE_FAILED",
      });
    }

    return result(200, {
      success: true,
      user_id: authData.user.id,
      user: { id: authData.user.id, name, email, role, branch_id: branchId },
    });
  } catch (error) {
    console.error("[user-management] Unexpected account operation error:", error);
    return result(500, {
      error: "Account operation could not be verified. Refresh the list before retrying.",
      code: "INTERNAL_ERROR",
    });
  }
}
