import { randomUUID, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { limitAuth, limitSeconds, resetPassword, sendReset, recoveryMailer } from "./auth.mjs";
import { identity, login, pool, transaction, digest } from "./database.mjs";
import { query } from "./queries.mjs";
import { salesPdf } from "./sales-invoices.mjs";
import { receiveWebhook } from "./zoho-integration.mjs";
import { incomingFiles } from "./incoming-documents.mjs";
import { maintenance } from "./maintenance.mjs";
import { uploadQcPhoto, qcPhotoPath } from "./qc-photos.mjs";

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const fail = (message = "Forbidden", status = 403) =>
  json({ message, code: "DENIED", details: null, hint: null }, status);
const tickets = new Map();
async function files(request, action, user, server, token) {
  if (request.method === "GET") {
    const ticket = tickets.get(action);
    if (!ticket || ticket.expires < Date.now()) return fail();
    return fileResponse(ticket.bucket, ticket.path, ticket.download);
  }
  if (action === "upload") {
    const bucket = request.headers.get("x-bucket");
    const path = decodeURIComponent(request.headers.get("x-path") ?? "");
    const mime = request.headers.get("content-type");
    if (bucket === "qc-photos") {
      return json(await uploadQcPhoto(request, user, token, path, mime));
    }
    if (
      !server &&
      (bucket !== "avatars" ||
        !path.startsWith(user.id + "/") ||
        path.split("/").length !== 2 ||
        !/^image\/(png|jpeg|webp|gif)$/.test(mime))
    )
      return fail();
    if (server) await filePermission(user, bucket, path, action);
    const content = Buffer.from(await request.arrayBuffer());
    if (!path || !content.length || content.length > 26214400) return fail("Invalid file", 400);
    await transaction(db => db.execute("INSERT INTO app_files VALUES (?,?,?,?)", [bucket, path, mime, content]));
    return json({ path });
  }
  const { bucket, path, paths, dir } = await request.json();
  if (bucket === "qc-photos") {
    if (!["read", "download"].includes(action)) return fail();
    return fileResponse(bucket, await qcPhotoPath(pool, user, path), action === "download");
  }
  const purchaseFile =
    ["supplier-invoices", "proforma-invoices"].includes(bucket) &&
    ["read", "sign", "download"].includes(action);
  if (
    !server &&
    !purchaseFile &&
    (bucket !== "avatars" ||
      (action === "list" && dir !== user.id) ||
      (action === "remove" && paths.some((p) => !p.startsWith(user.id + "/"))) ||
      !["list", "remove"].includes(action))
  )
    return fail();
  if (server || purchaseFile) {
    if (action === "list") return fail();
    if (action === "remove") {
      if (!Array.isArray(paths)) return fail();
      for (const key of paths) await filePermission(user, bucket, key, action);
    } else {
      await filePermission(user, bucket, path, action);
    }
  }
  if (action === "list") {
    const [rows] = await pool.execute(
      "SELECT path AS name FROM app_files WHERE bucket=? AND LEFT(path,?)=?",
      [bucket, dir.length + 1, dir + "/"],
    );
    return json(rows.map((row) => ({ name: row.name.slice(dir.length + 1) })));
  }
  if (action === "remove") {
    await transaction(async (db) => {
      for (const key of paths)
        await db.execute("DELETE FROM app_files WHERE bucket=? AND path=?", [bucket, key]);
    });
    return json([]);
  }
  if (action === "sign") {
    const token = randomBytes(32).toString("hex");
    tickets.set(token, { bucket, path, expires: Date.now() + 300000 });
    setTimeout(() => tickets.delete(token), 300000).unref();
    return json({ signedUrl: "/api/files/" + token });
  }
  if (action === "read" || action === "download")
    return fileResponse(bucket, path, action === "download");
  return fail();
}
async function fileResponse(bucket, path, download = false) {
  const [[file]] = await pool.execute(
    "SELECT mime,content FROM app_files WHERE bucket=? AND path=?",
    [bucket, path],
  );
  if (!file) return fail("File unavailable", 404);
  return new Response(file.content, {
    headers: {
      "Content-Type": file.mime,
      ...(download
        ? {
            "Content-Disposition":
              'attachment; filename="' +
              path
                .split("/")
                .pop()
                .replace(/[^\w.-]/g, "_") +
              '"',
          }
        : {}),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
    },
  });
}
async function filePermission(user, bucket, path, action) {
  const branch = user.role === "manager" ? user.selected_branch_id : user.branch_id;
  const deny = () => {
    throw Object.assign(Error("Forbidden"), { status: 403 });
  };
  if (
    !branch ||
    typeof path !== "string" ||
    path.split("/").some((p) => !p || p === "." || p === "..")
  )
    deny();
  const read = ["read", "sign", "download"].includes(action);
  if (
    bucket === "proforma-invoices" &&
    read &&
    ["manager", "purchase", "accounts"].includes(user.role)
  ) {
    const [[document]] = await pool.execute(
      `SELECT id FROM purchase_proformas WHERE branch_id=? AND document_path=?
      UNION ALL SELECT id FROM purchase_orders WHERE branch_id=? AND proforma_invoice_url=? LIMIT 1`,
      [branch, path, branch, path],
    );
    if (document) return;
  }
  if (bucket === "supplier-invoices" && ["manager", "purchase", "accounts"].includes(user.role)) {
    if (read) {
      const [[bill]] = await pool.execute(
        "SELECT id FROM purchase_bills WHERE branch_id=? AND invoice_document_url=?",
        [branch, path],
      );
      if (bill) return;
    }
  }

  if (bucket === "bigfox-sales-orders" && read && ["manager", "accounts"].includes(user.role)) {
    for (const table of ["bigfox_sales_order_documents", "bigfox_sales_order_invoice_documents"]) {
      const [[doc]] = await pool.execute(
        "SELECT id FROM " + table + " WHERE branch_id=? AND storage_bucket='bigfox-sales-orders' AND BINARY storage_path=? AND storage_path LIKE CONCAT(branch_id,'/',sales_order_id,'/%')",
        [branch, path],
      );
      if (doc) return;
    }
  }
  deny();
}
const accountFields =
  "id,email,email_confirmed_at,banned_until,deleted_at,is_anonymous,is_sso_user,mfa_required,(password_hash IS NOT NULL) AS has_password";
async function accounts(db, action, body) {
  if (action === "list") {
    const [users] = await db.execute(
      "SELECT " + accountFields + " FROM app_accounts ORDER BY id LIMIT 1000 OFFSET ?",
      [(body.page - 1) * 1000],
    );
    return json({ users, nextPage: users.length === 1000 ? body.page + 1 : null });
  }
  if (action === "get") {
    const [[user]] = await db.execute(
      "SELECT " + accountFields + " FROM app_accounts WHERE id=? FOR UPDATE",
      [body.id],
    );
    return json({ user });
  }
  if (action === "create") {
    const id = randomUUID(),
      email = body.email.trim().toLowerCase();
    if (Buffer.byteLength(body.password) > 72) return fail("Password exceeds 72 bytes", 400);
    await db.execute(
      "INSERT INTO app_accounts (id,email,password_hash,email_confirmed_at) VALUES (?,?,?,UTC_TIMESTAMP(6))",
      [id, email, await bcrypt.hash(body.password, 12)],
    );
    return json({ user: { id, email, email_confirmed_at: new Date().toISOString() } });
  }
  return fail();
}
async function handle(request, server, peer, accountDb) {
  const url = new URL(request.url);
  const [, api, group, action] = url.pathname.split("/");
  if (api !== "api") return fail();
  if (!server && group==="zoho" && action==="webhook" && request.method==="POST")
    return json(await receiveWebhook(request));
  const token = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!server && ["login", "reset", "password"].includes(group) && request.method === "POST") {
    const { email, password, key } = await request.json();
    if (!(await limitAuth(group, email, peer)))
      return Response.json(
        { message: "Too many attempts. Try again later." },
        {
          status: 429,
          headers: { "Retry-After": String(limitSeconds), "Cache-Control": "no-store" },
        },
      );
    if (group === "reset") {
      const mailer = await recoveryMailer();
      if (!mailer) return fail(process.env.BIGFOX_LOCAL_RECOVERY === "1"
        ? "Ask your manager to save a valid Gmail App Password in Settings → Email Configuration."
        : "Password recovery is unavailable", 503);
      if (typeof email === "string" && email.length <= 255) {
        try {
          await sendReset(email, mailer);
        } catch {
          console.error("Password reset delivery failed");
        }
      }
      return json({});
    }
    if (group === "password")
      return (await resetPassword(key, password))
        ? json({})
        : fail("Invalid or expired reset link", 400);
    const session = await login(email, password);
    return session ? json(session) : fail("Invalid credentials", 401);
  }
  if (!server && group === "files" && request.method === "GET") return files(request, action, null);
  const user = await identity(token, accountDb ?? pool);
  if (!user) return fail("Sign in required", 401);
  if (group === "user") return json({ user: { id: user.id, email: user.email } });
  if (group === "maintenance") {
    if (request.method !== "POST" || accountDb || user.role !== "manager") return fail();
    return json(await maintenance(action, token, await request.json()));
  }
  if (group === "logout") {
    if (request.method !== "POST") return fail();
    await transaction(db => db.execute("DELETE FROM app_sessions WHERE token_hash=?", [digest(token)]), "session");
    return json({});
  }
  if (group === "accounts" && accountDb && user.role === "manager")
    return accounts(accountDb, action, await request.json());
  if (group === "files" && action?.startsWith("incoming-"))
    return incomingFiles(request, action, server, token);
  if (group === "files" && ["invoice-pdf","sales-order-pdf"].includes(action)) {
    if (request.method !== "POST" || !["manager","accounts"].includes(user.role)) return fail();
    return json(await salesPdf(request,token,action==="sales-order-pdf"));
  }
  if (group === "files") return files(request, action, user, server, token);
  if (group !== "data") return fail("Service unavailable", 501);
  const result = await query(request, user, server, accountDb, token);
  const single = request.headers.get("accept")?.includes("vnd.pgrst.object");
  if (single && Array.isArray(result)) {
    if (result.length !== 1) return fail("Expected one record", 406);
    return json(result[0]);
  }
  return json(result);
}
async function dispatch(input, init, server, peer, accountDb) {
  try {
    return await handle(new Request(input, init), server, peer, accountDb);
  } catch (error) {
    if (error.status) return fail(error.message, error.status);
    if (error.code === "ER_ROW_IS_REFERENCED_2")
      return json({ code: "23503", message: "Material is in use" }, 409);
    if (error.code === "ER_DUP_ENTRY")
      return json({ code: "23505", message: "Duplicate record" }, 409);
    if (error.message.startsWith("MySQL procedure unavailable")) return fail(error.message, 501);
    return fail("Database request rejected", 400);
  }
}
export const internalRequest = (input, init) => dispatch(input, init, true, "internal");
export const authenticatedRequest = (input, init, peer = "local") =>
  dispatch(input, init, false, peer);

// The account adapter exists only inside the manager's transaction.
export async function accountTransaction(token, run) {
  let result;
  const abort = Symbol("rollback");
  try {
    return await transaction(async (db) => {
      const actor = await identity(token, db);
      if (actor?.role !== "manager")
        return {
          status: 403,
          body: { code: "FORBIDDEN", error: "Only managers can manage accounts" },
        };
      const local = (input, init) => dispatch(input, init, true, "internal", db);
      result = await run(local);
      if (result.status !== 200) throw abort;
      return result;
    });
  } catch (error) {
    if (error === abort) return result;
    throw error;
  }
}
