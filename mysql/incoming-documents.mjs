import { randomUUID, randomBytes } from "node:crypto";
import { digest, identity, transaction } from "./database.mjs";
import { activeBranch, check } from "./permissions.mjs";

const bucket = "incoming-production-orders";
const mime = "application/pdf";
const maxBytes = 25 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// Both the HTTP API and the server-function bundle use this private table.
// A consumed registration ticket is removed even when the file transaction fails.
async function issue(
  db,
  session,
  kind,
  fields,
  content = null,
  key = randomBytes(32).toString("hex"),
) {
  await db.execute("DELETE FROM app_incoming_pdf_tickets WHERE expires_at <= UTC_TIMESTAMP(6)");
  const hash = digest(session);
  const [[{ count }]] = await db.execute(
    "SELECT COUNT(*) AS count FROM app_incoming_pdf_tickets WHERE session_hash=?",
    [hash],
  );
  check(Number(count) < 12, "Too many pending PDF requests. Try again shortly.");
  await db.execute(
    `INSERT INTO app_incoming_pdf_tickets (ticket_hash,session_hash,kind,metadata,content,expires_at)
     VALUES (?,?,?,?,?,UTC_TIMESTAMP(6)+INTERVAL 5 MINUTE)`,
    [digest(key), hash, kind, JSON.stringify(fields), content],
  );
  return key;
}

async function take(key, session, kind) {
  check(
    typeof key === "string" && (kind === "register" ? uuid.test(key) : /^[a-f0-9]{64}$/.test(key)),
  );
  return transaction(async (db) => {
    const hash = digest(key);
    const [[row]] = await db.execute(
      `SELECT metadata,content FROM app_incoming_pdf_tickets
       WHERE ticket_hash=? AND session_hash=? AND kind=? AND expires_at>UTC_TIMESTAMP(6) FOR UPDATE`,
      [hash, digest(session), kind],
    );
    check(row, "Invalid or expired PDF ticket.");
    await db.execute("DELETE FROM app_incoming_pdf_tickets WHERE ticket_hash=?", [hash]);
    const fields = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
    return { ...fields, bytes: row.content };
  });
}

async function authorize(db, session, orderId, write) {
  const user = await identity(session, db);
  check(
    user && (write ? ["manager", "user"] : ["manager", "user", "accounts"]).includes(user.role),
  );
  const branch = activeBranch(user);
  check(branch && uuid.test(orderId));
  const [[order]] = await db.execute(
    "SELECT id,branch_id,status FROM incoming_production_orders WHERE id=? AND branch_id=? FOR UPDATE",
    [orderId, branch],
  );
  check(order && order.id === orderId && order.branch_id === branch);
  if (write) check(order.status === "draft", "PDF changes are allowed only on Draft orders.");
  return { user, order };
}

export function owned(doc, order) {
  const parts = doc.storage_path.split("/");
  check(
    doc.order_id === order.id &&
      doc.branch_id === order.branch_id &&
      doc.storage_bucket === bucket &&
      doc.mime_type === mime &&
      parts.length === 3 &&
      parts[0] === order.branch_id &&
      parts[1] === order.id &&
      /\.pdf$/i.test(parts[2]) &&
      uuid.test(parts[2].slice(0, -4)),
    "Invalid PDF ownership.",
  );
}

async function document(db, session, input, write) {
  const access = await authorize(db, session, input.orderId, write);
  check(uuid.test(input.documentId));
  const [[doc]] = await db.execute(
    "SELECT * FROM incoming_production_order_documents WHERE id=? AND order_id=? AND branch_id=? FOR UPDATE",
    [input.documentId, access.order.id, access.order.branch_id],
  );
  check(doc && doc.id === input.documentId);
  owned(doc, access.order);
  return { ...access, doc };
}

async function audit(db, user, order, id, action, previous = []) {
  await db.execute(
    "INSERT INTO incoming_production_order_audit (branch_id,order_id,entity_type,entity_id,action,actor_id,actor_role,metadata) VALUES (?,?,'document',?,?,?,?,?)",
    [order.branch_id, order.id, id, action, user.id, user.role, JSON.stringify({ previous })],
  );
}

function result(doc) {
  return {
    success: true,
    documentId: doc.id,
    fileName: doc.file_name,
    sizeBytes: Number(doc.size_bytes),
    uploadedAt: doc.uploaded_at,
    verificationStatus: doc.verification_status,
    cleanupWarning: null,
  };
}

// The existing Create & upload PDF dialog submits a manual, empty draft.
export async function createIncomingPdfDraft(db, user, input) {
  const branch = activeBranch(user);
  check(["manager", "user"].includes(user.role) && branch && input.p_branch_id === branch);
  check(
    Array.isArray(input.p_items) &&
      input.p_items.length === 0 &&
      input.p_extraction_source === "manual" &&
      input.p_extraction_status === "manual" &&
      input.p_extraction_payload &&
      Object.keys(input.p_extraction_payload).length === 0 &&
      input.p_notes == null &&
      input.p_customer_name_raw == null,
  );
  const [[customer]] = await db.execute(
    "SELECT id FROM customers WHERE id=? AND branch_id=? FOR UPDATE",
    [input.p_customer_id, branch],
  );
  check(customer && customer.id === input.p_customer_id, "Customer is unavailable in this branch.");
  const id = randomUUID();
  await db.execute(
    `INSERT INTO incoming_production_orders
      (id,branch_id,customer_id,po_number,po_date,required_delivery_date,extraction_status,
       created_by,uploaded_by,last_edited_by,last_edited_at)
     VALUES (?,?,?,?,?,?,'manual',?,?,?,UTC_TIMESTAMP(6))`,
    [
      id,
      branch,
      customer.id,
      input.p_po_number?.trim() || null,
      input.p_po_date ?? null,
      input.p_required_delivery_date ?? null,
      user.id,
      user.id,
      user.id,
    ],
  );
  await db.execute(
    `INSERT INTO incoming_production_order_audit (branch_id,order_id,entity_id,action,actor_id,actor_role)
     VALUES (?,?,?,'incoming_po_created',?,?)`,
    [branch, id, id, user.id, user.role],
  );
  return id;
}

async function register(db, session, input, ticket) {
  const { user, order } = await authorize(db, session, input.orderId, true);
  check(
    ticket.orderId === order.id &&
      ticket.branch === order.branch_id &&
      input.fileName === ticket.fileName,
  );
  const sha = digest(ticket.bytes).toString("hex");
  const [existing] = await db.execute(
    "SELECT * FROM incoming_production_order_documents WHERE order_id=? AND branch_id=? AND status='active' FOR UPDATE",
    [order.id, order.branch_id],
  );
  for (const doc of existing) owned(doc, order);
  const [[duplicate]] = await db.execute(
    "SELECT * FROM incoming_production_order_documents WHERE branch_id=? AND sha256=?",
    [order.branch_id, sha],
  );
  if (duplicate) {
    if (duplicate.order_id === order.id) {
      if (duplicate.status === "active") return result(duplicate);
      throw Object.assign(new Error("This PDF is retained in this order's history."), {
        status: 409,
      });
    }
    const [[conflict]] = await db.execute(
      "SELECT po_number FROM incoming_production_orders WHERE id=? AND branch_id=?",
      [duplicate.order_id, order.branch_id],
    );
    const label = conflict?.po_number?.trim() || "another order";
    throw Object.assign(
      new Error(
        "This PDF is already attached to production order " +
          label +
          ". The same PDF cannot be attached to two different orders in this branch.",
      ),
      { status: 409 },
    );
  }
  // Equal content is idempotent. A different replacement must still target
  // the exact primary observed when the upload ticket was issued.
  const primary = existing.find((doc) => doc.is_primary)?.id ?? null;
  if (ticket.primary !== primary)
    throw Object.assign(new Error("The PDF changed. Refresh the order and try again."), {
      status: 409,
    });
  const id = randomUUID();
  const path = [order.branch_id, order.id, randomUUID() + ".pdf"].join("/");
  const fileName =
    ticket.fileName
      .split(/[\\/]/)
      .pop()
      .replace(/[^A-Za-z0-9._ -]/g, "_")
      .replace(/\.pdf$/i, "")
      .trim()
      .slice(0, 175) + ".pdf";
  // Release the generated unique primary key before inserting its successor.
  await db.execute(
    "UPDATE incoming_production_order_documents SET is_primary=0,status='superseded',superseded_at=UTC_TIMESTAMP(6) WHERE order_id=? AND branch_id=? AND status='active'",
    [order.id, order.branch_id],
  );
  await db.execute("INSERT INTO app_files (bucket,path,mime,content) VALUES (?,?,?,?)", [
    bucket,
    path,
    mime,
    ticket.bytes,
  ]);
  await db.execute(
    `INSERT INTO incoming_production_order_documents
      (id,order_id,branch_id,storage_path,file_name,size_bytes,sha256,uploaded_by,verification_status,verified_at,verified_by,verified_sha256)
      VALUES (?,?,?,?,?,?,?,?,'verified',UTC_TIMESTAMP(6),?,?)`,
    [id, order.id, order.branch_id, path, fileName, ticket.size, sha, user.id, user.id, sha],
  );
  for (const old of existing) {
    await db.execute(
      "UPDATE incoming_production_order_documents SET superseded_by_document_id=? WHERE id=?",
      [id, old.id],
    );
  }
  await audit(
    db,
    user,
    order,
    id,
    existing.length ? "incoming_po_document_replaced" : "incoming_po_document_uploaded",
    existing.map((doc) => doc.id),
  );
  const [[created]] = await db.execute(
    "SELECT * FROM incoming_production_order_documents WHERE id=?",
    [id],
  );
  return result(created);
}

async function remove(db, session, input) {
  const { user, order, doc } = await document(db, session, input, true);
  check(doc.status === "active");
  const [[history]] = await db.execute(
    "SELECT id FROM incoming_production_order_documents WHERE superseded_by_document_id=? LIMIT 1 FOR UPDATE",
    [doc.id],
  );
  const [[baseline]] = await db.execute(
    "SELECT id FROM incoming_production_orders WHERE baseline_document_id=? OR BINARY baseline_storage_path=? LIMIT 1 FOR UPDATE",
    [doc.id, doc.storage_path],
  );
  const retain = Boolean(history || baseline);
  if (retain) {
    await db.execute(
      "UPDATE incoming_production_order_documents SET is_primary=0,status='superseded',superseded_at=UTC_TIMESTAMP(6) WHERE id=?",
      [doc.id],
    );
  } else {
    await db.execute("DELETE FROM incoming_production_order_documents WHERE id=?", [doc.id]);
    const [deleted] = await db.execute(
      "DELETE FROM app_files WHERE bucket=? AND path=? AND NOT EXISTS (SELECT 1 FROM incoming_production_order_documents WHERE storage_bucket=? AND storage_path=?)",
      [bucket, doc.storage_path, bucket, doc.storage_path],
    );
    check(deleted.affectedRows === 1, "PDF file unavailable.");
  }
  await audit(db, user, order, doc.id, "incoming_po_document_deleted");
  return {
    success: true,
    documentId: doc.id,
    storageDeleted: !retain,
    documentDeleted: !retain,
    partial: false,
    code: "DELETED",
    message: retain ? "PDF removed from the order. Its history is retained." : "PDF deleted.",
  };
}

async function upload(request, session) {
  const ticket = await take(request.headers.get("x-upload-token"), session, "upload");
  check(request.headers.get("x-path") === ticket.ref && request.headers.get("x-bucket") === bucket);
  check(
    request.headers.get("content-type") === mime &&
      Number(request.headers.get("content-length")) <= ticket.size,
  );
  const chunks = [];
  let length = 0;
  for await (const chunk of request.body) {
    length += chunk.length;
    check(length <= ticket.size, "PDF size exceeded.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  check(
    length === ticket.size && bytes.subarray(0, 5).equals(Buffer.from("%PDF-")),
    "Invalid PDF.",
  );
  await transaction(async (db) => {
    const { order } = await authorize(db, session, ticket.orderId, true);
    check(order.branch_id === ticket.branch);
    await issue(db, session, "register", ticket, bytes, ticket.ref);
  });
  return Response.json({ path: ticket.ref });
}

export async function incomingFiles(request, action, server, session) {
  check(request.method === "POST");
  if (action === "incoming-upload") return upload(request, session);
  const input = await request.json();
  check(input.bucket === bucket);
  if (action === "incoming-read") {
    const ticket = await take(input.key, session, "read");
    return transaction(async (db) => {
      const { doc } = await document(db, session, ticket, false);
      const [[file]] = await db.execute(
        "SELECT mime,content FROM app_files WHERE bucket=? AND path=?",
        [bucket, doc.storage_path],
      );
      check(
        file?.mime === mime &&
          file.content.length === Number(doc.size_bytes) &&
          file.content.subarray(0, 5).equals(Buffer.from("%PDF-")) &&
          digest(file.content).toString("hex") === doc.sha256,
        "PDF unavailable or invalid.",
      );
      return new Response(file.content, {
        headers: {
          "content-type": mime,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    });
  }
  check(server);
  const staged =
    action === "incoming-register" ? await take(input.path, session, "register") : null;
  const data = await transaction(async (db) => {
    if (action === "incoming-ticket") {
      const { order } = await authorize(db, session, input.orderId, true);
      check(
        Number.isInteger(input.sizeBytes) &&
          input.sizeBytes > 0 &&
          input.sizeBytes <= maxBytes &&
          typeof input.fileName === "string" &&
          input.fileName.length <= 255 &&
          /\.pdf$/i.test(input.fileName),
      );
      const [[current]] = await db.execute(
        "SELECT * FROM incoming_production_order_documents WHERE order_id=? AND branch_id=? AND is_primary=1 FOR UPDATE",
        [order.id, order.branch_id],
      );
      if (current) owned(current, order);
      const primary = current?.id ?? null;
      if (input.expectedDocumentId !== undefined && input.expectedDocumentId !== primary)
        throw Object.assign(new Error("The PDF changed. Refresh the order and try again."), {
          status: 409,
        });
      const ref = randomUUID();
      const token = await issue(db, session, "upload", {
        ref,
        primary,
        orderId: order.id,
        branch: order.branch_id,
        fileName: input.fileName,
        size: input.sizeBytes,
      });
      return { path: ref, token, bucket };
    }
    if (action === "incoming-register") return register(db, session, input, staged);
    if (action === "incoming-delete") return remove(db, session, input);
    check(action === "incoming-sign");
    const { doc } = await document(db, session, input, false);
    const key = await issue(db, session, "read", { documentId: doc.id, orderId: doc.order_id });
    return { signedUrl: "/api/files/incoming-read/" + key };
  });
  return Response.json(data, { headers: { "cache-control": "no-store" } });
}
