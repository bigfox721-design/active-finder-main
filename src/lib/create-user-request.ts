type Fields = {
  email: string;
  name: string;
  role: string;
  branch_id: string | null;
  confirm_manager?: boolean;
};

type Operation = { lookup_only: true } | { restore_user_id: string } | { password: string };

type Reply = {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  user_id?: string;
  success?: boolean;
  repaired?: boolean;
  existing_user?: { id?: string; role?: string };
};

// Older deployments pass through GoTrue errors without checking public.users.
// Only an explicit PROFILE_MISSING response can authorize a confirmation prompt.
export async function requestUser(
  fields: Fields,
  action: Operation,
  send: (body: Fields & Operation) => Promise<Response>,
): Promise<Reply> {
  const { name, email, role, branch_id, confirm_manager } = fields;
  const payload =
    "lookup_only" in action
      ? { lookup_only: true as const }
      : "restore_user_id" in action
        ? { restore_user_id: action.restore_user_id }
        : { password: action.password };
  const response = await send({
    name,
    email,
    role,
    branch_id,
    ...(confirm_manager !== undefined && { confirm_manager }),
    ...payload,
  });
  const { status, ok } = response;
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Invalid create-user response. Refresh the user list before retrying.");
  }
  const code = typeof body.code === "string" ? body.code : undefined;
  const error =
    typeof body.error === "string"
      ? body.error
      : !ok && typeof body.message === "string"
        ? body.message
        : undefined;
  // A legacy endpoint may return its own lookup warning on a creation request.
  // The outcome is unknown. Refresh the directory without resubmitting credentials.
  if (
    "password" in action &&
    status !== 401 &&
    status !== 403 &&
    (code === "LOOKUP_UNAVAILABLE" ||
      /could not verify this account without a password/i.test(error ?? ""))
  ) {
    return {
      ok: false,
      status,
      code: "ACCOUNT_UNVERIFIED",
      error:
        "Creation could not be confirmed. Ask an administrator to check this email in Supabase Authentication and User Management before retrying.",
    };
  }
  const userId =
    typeof body.user_id === "string" &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(body.user_id)
      ? body.user_id
      : undefined;
  if (code === "PROFILE_MISSING" && (status !== 409 || !userId || body.existing_user)) {
    throw new Error(
      "The server could not verify the missing profile. Ask an administrator to review the account.",
    );
  }
  if (status !== 401 && status !== 403 && !code && /duplicate key/i.test(error ?? "")) {
    return {
      ok: false,
      status,
      code: "PROFILE_CONFLICT",
      error:
        "A database conflict prevented profile verification. Check the refreshed user list before retrying.",
    };
  }
  const ambiguous =
    !body.existing_user &&
    (code === "EMAIL_EXISTS" ||
      code === "email_exists" ||
      code === "user_already_exists" ||
      (!code &&
        /already (?:been )?registered|already exists|email_exists|user_already_exists/i.test(
          error ?? "",
        )));
  const duplicate = status !== 401 && status !== 403 && ambiguous;
  if ("lookup_only" in action && (duplicate || (status === 400 && /password/i.test(error ?? "")))) {
    return {
      ok: false,
      status,
      code: "LOOKUP_UNAVAILABLE",
      error: "Account lookup is unavailable.",
    };
  }
  if (duplicate) {
    return {
      ok: false,
      status,
      code: "UNVERIFIED_DUPLICATE",
      error:
        "The server reported this email as registered. Ask an administrator to check the existing account, or use a different email for a new user.",
    };
  }
  return {
    error,
    code,
    status,
    ok,
    user_id: userId,
    existing_user: body.existing_user,
    success: body.success === true,
    repaired: body.repaired === true,
  };
}
