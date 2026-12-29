import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { passwordLogin, dashboards } from "../src/lib/account-access.ts";
import { requestUser } from "../src/lib/create-user-request.ts";
import { buildUserRequest } from "../src/lib/user-management-core.ts";

// Load the actual Deno entry point with local bindings. No real network or keys.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("https://")) {
      const source = specifier.startsWith("https://deno.land/")
        ? "export const serve = fn => globalThis.handler = fn"
        : "export const createClient = (_, key, options) => options ? globalThis.caller : globalThis.admin";
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
    }
    return next(specifier, context);
  },
});
globalThis.Deno = { env: { get: () => "mock" } };
await import("../supabase/functions/create-user/index.ts");
hooks.deregister();

const id = "11111111-1111-4111-8111-111111111111";
const email = "example@example.com";
const branch = "22222222-2222-4222-8222-222222222222";
const fields = { email, name: "Example", role: "accounts", branch_id: branch };
const restore = { ...fields, restore_user_id: id };
const create = { ...fields, password: "fixture", email: " Example@EXAMPLE.com " };

function fixture(options = {}) {
  const writes = [];
  const user = { id, email, email_confirmed_at: "2025-01-01", ...options.account };
  globalThis.caller = {
    auth: { getUser: () => ({ data: { user: { id: "caller" } } }) },
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      maybeSingle: () => ({ data: { role: options.role ?? "manager" } }),
    }),
  };
  globalThis.admin = {
    auth: {
      admin: {
        createUser: (request) => {
          if (options.fresh) options.onCreate?.(request);
          writes.push("create");
          return options.fresh
            ? { data: { user } }
            : { error: { code: "email_exists", message: "Already registered" } };
        },
        listUsers:
          options.listUsers ??
          (() => ({
            data: { users: options.noAccount ? [] : [user] },
            error: options.listError,
          })),
        getUserById: () => ({ data: { user }, error: options.authError }),
        updateUserById: () => writes.push("credentials"),
        deleteUser: () => writes.push("delete"),
      },
    },
    from(table) {
      let filterId, updated, inserted;
      return {
        select() {
          return this;
        },
        eq(key, value) {
          if (key === "id") filterId = value;
          return this;
        },
        is() {
          return this;
        },
        ilike: () => ({
          data: options.byEmail ? [options.byEmail] : [],
          error: options.emailError,
        }),
        maybeSingle: () =>
          table === "branches"
            ? { data: filterId === branch ? { id: branch } : null }
            : { data: updated ? { id, ...updated } : options.byId, error: options.idError },
        insert(row) {
          inserted = row;
          if (!options.insertError) options.onProfile?.(row);
          writes.push(["insert", row]);
          return this;
        },
        single: () => ({ data: inserted, error: options.insertError }),
        update(row) {
          writes.push(["update", row]);
          updated = row;
          options.onProfile?.({ id, ...row });
          return this;
        },
      };
    },
  };
  return writes;
}

async function submit(body, status) {
  const response = await globalThis.handler(
    new Request("https://example.invalid", {
      method: "POST",
      headers: { Authorization: "mock" },
      body: JSON.stringify(body),
    }),
  );
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

test("duplicate Auth email prompts for confirmation before credential-free restoration", async () => {
  const writes = fixture();
  const pending = await submit(create, 409);
  assert.equal(pending.code, "PROFILE_MISSING");
  assert.equal(pending.user_id, id);
  assert.deepEqual(writes, ["create"]);
  writes.length = 0;
  const result = await submit(restore, 200);
  assert.equal(result.repaired, true);
  assert.deepEqual(writes, [["insert", { ...fields, id }]]);
});

test("existing profiles are never overwritten, including stale profile emails", async () => {
  for (const options of [
    { byEmail: { ...fields, id } },
    { byId: { ...fields, id, email: "old@example.com" } },
  ]) {
    const writes = fixture(options);
    assert.equal((await submit(restore, 409)).code, "EMAIL_EXISTS");
    assert.deepEqual(writes, []);
  }
});

const failure = { message: "mock lookup failure" };
for (const [label, options, status, code] of [
  ["non-manager", { role: "user" }, 403, "FORBIDDEN"],
  ["changed email", { account: { email: "changed@example.com" } }, 409, "IDENTITY_MISMATCH"],
  ["other profile UUID", { byEmail: { ...fields, id: "other" } }, 409, "IDENTITY_MISMATCH"],
  ["changed UUID", { account: { id: "other" } }, 409, "IDENTITY_MISMATCH"],
  ["unconfirmed", { account: { email_confirmed_at: null } }, 403, "ACCOUNT_REVIEW_REQUIRED"],
  ["deleted", { account: { deleted_at: "2025-01-02" } }, 403, "ACCOUNT_REVIEW_REQUIRED"],
  ["banned", { account: { banned_until: "2099-01-01" } }, 403, "ACCOUNT_REVIEW_REQUIRED"],
  ["Auth failure", { authError: failure }, 502, "AUTH_LOOKUP_FAILED"],
  ["ID lookup failure", { idError: failure }, 500, "USER_LOOKUP_FAILED"],
  ["email lookup failure", { emailError: failure }, 500, "USER_LOOKUP_FAILED"],
]) {
  test("restore stops without writes on " + label, async () => {
    const writes = fixture(options);
    assert.equal((await submit(restore, status)).code, code);
    assert.deepEqual(writes, []);
  });
}
test("restoration rejects passwords and nonexistent branches", async () => {
  const writes = fixture();
  assert.equal((await submit({ ...restore, password: "fixture" }, 400)).code, "INVALID_RESTORE");
  assert.equal((await submit({ ...restore, branch_id: id }, 400)).code, "BRANCH_NOT_FOUND");
  assert.equal((await submit({ ...restore, branch_id: "invalid" }, 400)).code, "INVALID_BRANCH");
  assert.deepEqual(writes, []);
});
test("Auth list failure is not a duplicate or a repair", async () => {
  const writes = fixture({ listError: failure });
  assert.equal((await submit(create, 502)).code, "AUTH_LOOKUP_FAILED");
  assert.deepEqual(writes, ["create"]);
});
test("concurrent inserts and database failures never fall back to updates", async () => {
  for (const [code, status, expected] of [
    ["23505", 409, "PROFILE_CONFLICT"],
    ["23503", 500, "PROFILE_SAVE_FAILED"],
  ]) {
    const writes = fixture({ insertError: { code } });
    assert.equal((await submit(restore, status)).code, expected);
    assert.deepEqual(writes, [["insert", { ...fields, id }]]);
  }
});
test("new users still get their role on the trigger-created profile", async () => {
  const writes = fixture({ fresh: true });
  assert.equal((await submit(create, 200)).success, true);
  assert.deepEqual(writes, ["create", ["update", fields]]);
});

// Route the real Supabase JS client to a per-test in-memory Auth/REST service.
// The transport has no network fallback. Auth metadata intentionally conflicts.
function isolatedClient(state) {
  const fetch = async (url, init) => {
    const endpoint = new URL(url);
    if (
      endpoint.pathname === "/auth/v1/token" &&
      endpoint.searchParams.get("grant_type") === "password"
    ) {
      const input = JSON.parse(init.body);
      if (
        !state.credentials ||
        input.email !== state.credentials.email ||
        input.password !== state.credentials.password
      ) {
        return Response.json({ message: "Invalid credentials" }, { status: 400 });
      }
      return Response.json({
        access_token: "isolated-test",
        refresh_token: "isolated-test",
        expires_in: 3600,
        token_type: "bearer",
        user: {
          id,
          email,
          user_metadata: { role: state.profile?.role === "manager" ? "user" : "manager" },
        },
      });
    }
    if (endpoint.pathname === "/rest/v1/users") {
      assert.equal(endpoint.searchParams.get("id"), "eq." + id);
      if (state.down) return Response.json({ message: "Unavailable" }, { status: 400 });
      return Response.json(state.profile ? [state.profile] : []);
    }
    if (endpoint.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    throw Error("Unexpected isolated endpoint");
  };
  return createClient("https://erp.invalid", "test-only", {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

for (const role of ["manager", "user", "purchase", "quality", "accounts"]) {
  test("create, authenticate and select dashboard for " + role, async () => {
    const state = {};
    const writes = fixture({
      fresh: true,
      onCreate: (r) => {
        state.credentials = r;
      },
      onProfile: (r) => {
        state.profile = r;
      },
    });
    const branch_id = role === "manager" ? null : branch;
    const assignedPassword = " MixedCase-42! ";
    const result = await requestUser(
      { ...fields, email: create.email, role, branch_id, confirm_manager: role === "manager" },
      { password: assignedPassword },
      (body) =>
        globalThis.handler(
          new Request("https://example.invalid", {
            method: "POST",
            headers: { Authorization: "mock" },
            body: JSON.stringify(body),
          }),
        ),
    );
    assert.equal(result.success, true);
    assert.equal(result.user_id, id);
    assert.equal(state.credentials.email, email);
    assert.equal(state.credentials.password, assignedPassword);
    assert.equal(state.credentials.email_confirm, true);
    const client = isolatedClient(state);
    await assert.rejects(passwordLogin(client, email, "incorrect"), /Invalid credentials/);
    const account = await passwordLogin(client, create.email, assignedPassword);
    assert.equal(account.role, role);
    assert.equal(account.branch_id, branch_id);
    assert.equal(dashboards[account.role], "/" + role + "-dashboard");
    assert.deepEqual(writes, ["create", ["update", { ...fields, role, branch_id }]]);
  });
}

test("orphan keeps its original password, duplicate creates never reset it", async () => {
  const state = { credentials: { email, password: "original-test-value" } };
  const client = isolatedClient(state);
  const writes = fixture({
    onProfile: (p) => {
      state.profile = p;
    },
  });
  await assert.rejects(
    passwordLogin(client, email, state.credentials.password),
    /no application profile/,
  );
  assert.equal((await client.auth.getSession()).data.session, null);
  const prompt = await submit(create, 409);
  assert.equal(prompt.code, "PROFILE_MISSING");
  await submit({ ...fields, restore_user_id: prompt.user_id }, 200);
  assert.equal((await passwordLogin(client, email, state.credentials.password)).id, id);
  await assert.rejects(passwordLogin(client, email, create.password), /Invalid credentials/);
  assert.deepEqual(writes, ["create", ["insert", { ...fields, id }]]);
  const duplicateWrites = fixture({ byEmail: state.profile });
  assert.equal((await submit({ ...create, role: "quality" }, 409)).code, "EMAIL_EXISTS");
  assert.deepEqual(duplicateWrites, []);
});

test("no metadata fallback for unassigned, unknown, or unavailable profiles", async () => {
  for (const state of [
    { profile: { ...fields, id, branch_id: null } },
    { profile: { ...fields, id, role: "owner" } },
    { down: true },
  ]) {
    const client = isolatedClient({ ...state, credentials: createCredentials() });
    await assert.rejects(passwordLogin(client, email, create.password), /branch|role|verify/);
    assert.equal((await client.auth.getSession()).data.session, null);
  }
  function createCredentials() {
    return { email, password: create.password };
  }
});

test("manager authorization and confirmation are mandatory; all staff need a valid branch", async () => {
  for (const role of ["user", "accounts", "quality", "purchase"]) {
    const blocked = fixture({ role });
    await submit({ ...create, role: "manager", branch_id: null, confirm_manager: true }, 403);
    assert.deepEqual(blocked, []);
    const writes = fixture();
    assert.equal((await submit({ ...create, role, branch_id: null }, 400)).code, "BRANCH_REQUIRED");
    assert.equal(
      (await submit({ ...restore, role, branch_id: null }, 400)).code,
      "BRANCH_REQUIRED",
    );
    assert.deepEqual(writes, []);
  }
  const writes = fixture();
  assert.equal(
    (await submit({ ...create, role: "manager", branch_id: null }, 400)).code,
    "MANAGER_CONFIRMATION_REQUIRED",
  );
  assert.equal((await submit({ ...create, role: "other" }, 400)).code, "INVALID_ROLE");
  assert.equal((await submit({ ...create, password: "x".repeat(73) }, 400)).code, "WEAK_PASSWORD");
  assert.deepEqual(writes, []);
});

test("explicit lookup never sends a password or attempts Auth creation", async () => {
  const lookup = { ...fields, lookup_only: true };
  const found = fixture();
  const result = await submit(lookup, 409);
  assert.equal(result.code, "PROFILE_MISSING");
  assert.equal(result.user_id, id);
  assert.deepEqual(found, []);
  const missing = fixture({ noAccount: true });
  assert.equal((await submit(lookup, 404)).code, "ACCOUNT_NOT_FOUND");
  assert.equal((await submit({ ...create, lookup_only: true }, 400)).code, "INVALID_LOOKUP");
  assert.deepEqual(missing, []);
  const unauthorized = fixture({ role: "user" });
  await submit(lookup, 403);
  assert.deepEqual(unauthorized, []);
});

test("a failed assignment never deletes or changes the Auth account", async () => {
  const writes = fixture({ fresh: true, idError: failure });
  assert.equal((await submit(create, 500)).code, "PROFILE_SAVE_FAILED");
  assert.deepEqual(writes, ["create", ["update", fields]]);
});

test("Create User preserves a legacy duplicate without issuing a second request", async () => {
  for (const duplicate of [
    { error: "A user with this email address has already been registered" },
    { code: "email_exists", message: "Email exists" },
    { code: "EMAIL_EXISTS" },
    { error: "user_already_exists" },
  ]) {
    const calls = [];
    const result = await requestUser(fields, { password: "fixture" }, async (body) => {
      calls.push(body);
      return Response.json(duplicate, { status: 400 });
    });
    assert.deepEqual(calls, [{ ...fields, password: "fixture" }]);
    assert.equal(result.code, "UNVERIFIED_DUPLICATE");
    assert.equal(result.user_id, undefined);
    assert.equal(result.ok, false);
  }
});

test("Create User handles a legacy server lookup warning without retrying or claiming success", async () => {
  const warning =
    "The server could not verify this account without a password. Ask an administrator to check the deployed create-user version.";
  for (const response of [{ error: warning }, { code: "LOOKUP_UNAVAILABLE", message: warning }]) {
    const calls = [];
    const result = await requestUser(fields, { password: "fixture" }, async (body) => {
      calls.push(body);
      return Response.json(response, { status: 400 });
    });
    assert.deepEqual(calls, [{ ...fields, password: "fixture" }]);
    assert.equal(result.ok, false);
    assert.equal(result.code, "ACCOUNT_UNVERIFIED");
    assert.equal(result.user_id, undefined);
    assert.doesNotMatch(result.error, /without a password|deployed create-user/i);
  }
});

test("unsupported lookup stops without a password, retries or a restoration prompt", async () => {
  for (const error of ["email, password, name, role are required", "Already registered"]) {
    const calls = [];
    const result = await requestUser(fields, { lookup_only: true }, async (body) => {
      calls.push(body);
      return Response.json({ error }, { status: 400 });
    });
    assert.deepEqual(calls, [{ ...fields, lookup_only: true }]);
    assert.equal(result.code, "LOOKUP_UNAVAILABLE");
    assert.equal(result.user_id, undefined);
  }
});

test("a database key conflict does not imply a duplicate email or trigger a lookup", async () => {
  const calls = [];
  const result = await requestUser(fields, { password: "fixture" }, async (body) => {
    calls.push(body);
    return Response.json(
      { error: "duplicate key value violates unique constraint" },
      { status: 400 },
    );
  });
  assert.deepEqual(calls, [{ ...fields, password: "fixture" }]);
  assert.equal(result.code, "PROFILE_CONFLICT");
  assert.equal(result.ok, false);
});

test("an incomplete orphan response cannot prompt for restoration", async () => {
  await assert.rejects(
    requestUser(fields, { lookup_only: true }, async () =>
      Response.json({ code: "PROFILE_MISSING", user_id: "invalid" }, { status: 409 }),
    ),
    /could not verify/,
  );
});

test("form lookup and separate confirmation work against the local handler with no credential fields", async () => {
  const writes = fixture();
  const send = async (body) => {
    assert.equal("password" in body, false);
    return globalThis.handler(
      new Request("https://example.invalid", {
        method: "POST",
        headers: { Authorization: "mock" },
        body: JSON.stringify(body),
      }),
    );
  };
  const pending = await requestUser(create, { lookup_only: true }, send);
  assert.equal(pending.code, "PROFILE_MISSING");
  assert.deepEqual(writes, []);
  const saved = await requestUser(fields, { restore_user_id: pending.user_id }, send);
  assert.equal(saved.repaired, true);
  assert.equal(saved.user_id, id);
  assert.deepEqual(writes, [["insert", { ...fields, id }]]);
});

test("structured duplicates, authorization errors and restore collisions never retry", async () => {
  for (const [operation, result, status] of [
    [{ password: "fixture" }, { code: "EMAIL_EXISTS", existing_user: { id } }, 409],
    [{ lookup_only: true }, { code: "FORBIDDEN", error: "Forbidden" }, 403],
    [{ restore_user_id: id }, { error: "Already registered" }, 400],
  ]) {
    const calls = [];
    const reply = await requestUser(fields, operation, async (body) => {
      calls.push(body);
      return Response.json(result, { status });
    });
    assert.deepEqual(calls, [{ ...fields, ...operation }]);
    assert.equal(reply.ok, false);
    assert.notEqual(reply.code, "PROFILE_MISSING");
  }
});

test("lookup follows Auth pagination and checks the UUID for stale email profiles", async () => {
  for (const byId of [undefined, { id, ...fields, email: "old@example.com" }]) {
    const writes = fixture({
      byId,
      listUsers: ({ page }) => ({
        data:
          page === 1
            ? { users: [], nextPage: 2 }
            : { users: [{ id, email: email.toUpperCase(), email_confirmed_at: "2025-01-01" }] },
      }),
    });
    const result = await submit({ ...fields, lookup_only: true }, 409);
    assert.equal(result.code, byId ? "EMAIL_EXISTS" : "PROFILE_MISSING");
    assert.deepEqual(writes, []);
  }
});

test("Auth transport failures return a structured error without writing", async () => {
  const writes = fixture({
    listUsers: () => {
      throw new Error("offline");
    },
  });
  const result = await submit({ ...fields, lookup_only: true }, 502);
  assert.equal(result.code, "AUTH_LOOKUP_FAILED");
  assert.deepEqual(writes, []);
});
test("an existing manager's profile and credentials stay untouched", async () => {
  const existing = { ...fields, id, role: "manager", branch_id: null };
  const writes = fixture({ byEmail: existing });
  for (const request of [create, restore, { ...fields, lookup_only: true }]) {
    assert.equal((await submit(request, 409)).code, "EMAIL_EXISTS");
  }
  assert.deepEqual(writes, []);
});

test("server request builder omits absent optional keys", () => {
  const plain = buildUserRequest({ ...fields });
  assert.deepEqual(plain, fields);
  assert.equal("lookup_only" in plain, false);
  assert.equal("password" in plain, false);
  assert.equal("restore_user_id" in plain, false);

  const createRequest = buildUserRequest({ ...fields, password: "secret" });
  assert.deepEqual(createRequest, { ...fields, password: "secret" });
  assert.equal("lookup_only" in createRequest, false);
  assert.equal("restore_user_id" in createRequest, false);

  const restoreRequest = buildUserRequest({ ...fields, restore_user_id: id });
  assert.deepEqual(restoreRequest, { ...fields, restore_user_id: id });
  assert.equal("lookup_only" in restoreRequest, false);
  assert.equal("password" in restoreRequest, false);

  const managerRequest = buildUserRequest({
    email,
    name: "Example",
    role: "manager",
    branch_id: null,
    confirm_manager: true,
    password: "secret",
  });
  assert.equal(managerRequest.confirm_manager, true);
  assert.equal("lookup_only" in managerRequest, false);
});
