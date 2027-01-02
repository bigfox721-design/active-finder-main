import { randomUUID } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";
import { owned } from "./incoming-documents.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const headerColumns = [
  "customer_id",
  "customer_name_raw",
  "po_number",
  "po_date",
  "required_delivery_date",
  "currency",
  "tax_total",
  "notes",
];
const itemColumns = [
  "id",
  "product_id",
  "sub_product_id",
  "match_status",
  "match_confidence",
  "quantity",
  "unit",
  "unit_price",
  "notes",
];
const rawColumns = [
  "raw_code",
  "raw_description",
  "raw_quantity",
  "raw_unit",
  "raw_rate",
  "raw_payload",
];
const allowed = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key));
const value = (x) => (x === "" ? null : x);
const conflict = (message) => {
  throw Object.assign(new Error(message), { status: 409 });
};

async function loadOrder(db, user, id) {
  const branch = activeBranch(user);
  check(
    ["manager", "user"].includes(user.role) && branch && typeof id === "string" && uuid.test(id),
  );
  const [[order]] = await db.execute(
    "SELECT * FROM incoming_production_orders WHERE id=? AND branch_id=? FOR UPDATE",
    [id, branch],
  );
  check(
    order && order.id === id && order.branch_id === branch,
    "Order unavailable in this branch.",
  );
  return order;
}

async function customer(db, branch, id) {
  if (id === null) return;
  check(typeof id === "string" && uuid.test(id));
  const [[row]] = await db.execute(
    "SELECT id FROM customers WHERE branch_id=? AND id=? FOR UPDATE",
    [branch, id],
  );
  check(row?.id === id, "Customer is unavailable in this branch.");
}

async function product(db, branch, id, sub) {
  if (id == null) return check(sub == null, "A sub-product requires a product.");
  check(typeof id === "string" && uuid.test(id));
  const [[parent]] = await db.execute(
    "SELECT id FROM products WHERE id=? AND (branch_id IS NULL OR branch_id=?) FOR UPDATE",
    [id, branch],
  );
  check(parent?.id === id, "Product unavailable in this branch.");
  if (sub != null) {
    check(typeof sub === "string" && uuid.test(sub));
    const [[child]] = await db.execute(
      "SELECT id FROM sub_products WHERE id=? AND product_id=? FOR UPDATE",
      [sub, id],
    );
    check(child?.id === sub, "Sub-product does not belong to the selected product.");
  }
}

function decimal(input, places, positive = false) {
  if (input == null || input === "") return null;
  const text = String(input);
  check(
    ["string", "number"].includes(typeof input) &&
      new RegExp("^\\d{1," + (14 - places) + "}(?:\\.\\d{1," + places + "})?$").test(text) &&
      (!positive || Number(text) > 0),
    "Invalid quantity or amount.",
  );
  return text;
}

async function audit(db, user, order, action, before, after, reason = null, metadata = {}) {
  await db.execute(
    `INSERT INTO incoming_production_order_audit
    (branch_id,order_id,entity_id,actor_id,actor_role,action,\`before\`,\`after\`,reason,metadata)
    VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      order.branch_id,
      order.id,
      order.id,
      user.id,
      user.role,
      action,
      JSON.stringify(before),
      JSON.stringify(after),
      reason,
      JSON.stringify(metadata),
    ],
  );
}

const summary = (order) => ({
  status: order.status,
  customer_id: order.customer_id,
  po_number: order.po_number,
  po_date: order.po_date,
  required_delivery_date: order.required_delivery_date,
  subtotal: order.subtotal,
  tax_total: order.tax_total,
  grand_total: order.grand_total,
  revision_no: order.revision_no,
  edit_count: order.edit_count,
});

async function itemsFor(db, order) {
  const [items] = await db.execute(
    "SELECT * FROM incoming_production_order_items WHERE order_id=? AND branch_id=? ORDER BY line_no FOR UPDATE",
    [order.id, order.branch_id],
  );
  return items;
}

async function updateItems(db, order, items, previous) {
  check(Array.isArray(items));
  const existing = new Map(previous.map((row) => [row.id, row]));
  let line = previous.at(-1)?.line_no ?? 0;
  for (const item of items) {
    check(allowed(item, [...itemColumns, ...rawColumns]), "Unsupported line fields.");
    const old = item.id == null ? null : existing.get(item.id);
    check(item.id == null || old, "Duplicate or foreign line item.");
    if (old) {
      check(
        !rawColumns.some((name) => Object.hasOwn(item, name)),
        "Original extraction values are immutable.",
      );
      existing.delete(old.id);
    }
    const current = { ...old, ...item };
    await product(db, order.branch_id, current.product_id, current.sub_product_id);
    const match = current.match_status ?? "unknown";
    check(["matched", "ambiguous", "unknown", "manual"].includes(match));
    const confidence = decimal(current.match_confidence, 4);
    check(Number(confidence) <= 1);
    const fields = [
      current.product_id ?? null,
      current.sub_product_id ?? null,
      match,
      confidence,
      decimal(current.quantity, 3, true),
      value(current.unit ?? null),
      decimal(current.unit_price, 2) ?? "0",
      value(current.notes ?? null),
    ];
    check(
      [current.unit, current.notes, item.raw_code, item.raw_description, item.raw_unit].every(
        (x) => x == null || typeof x === "string",
      ),
    );
    if (old) {
      await db.execute(
        `UPDATE incoming_production_order_items SET product_id=?,sub_product_id=?,match_status=?,
        match_confidence=?,quantity=?,unit=?,unit_price=?,notes=?,updated_at=UTC_TIMESTAMP(6)
        WHERE id=? AND order_id=? AND branch_id=?`,
        [...fields, old.id, order.id, order.branch_id],
      );
    } else {
      await db.execute(
        `INSERT INTO incoming_production_order_items
        (id,order_id,branch_id,line_no,product_id,sub_product_id,match_status,match_confidence,
        quantity,unit,unit_price,notes,raw_code,raw_description,raw_quantity,raw_unit,raw_rate,raw_payload)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          randomUUID(),
          order.id,
          order.branch_id,
          ++line,
          ...fields,
          item.raw_code ?? null,
          item.raw_description ?? null,
          decimal(item.raw_quantity, 3),
          item.raw_unit ?? null,
          decimal(item.raw_rate, 2),
          JSON.stringify(item.raw_payload ?? item),
        ],
      );
    }
  }
  for (const id of existing.keys())
    await db.execute(
      "DELETE FROM incoming_production_order_items WHERE id=? AND order_id=? AND branch_id=?",
      [id, order.id, order.branch_id],
    );
}

async function edit(db, user, order, input) {
  check(order.status === "draft", "Only Draft orders can be edited.");
  const header = input.p_header ?? {};
  check(
    allowed(header, headerColumns) && (Object.keys(header).length || input.p_items != null),
    "Invalid draft fields.",
  );
  const current = { ...order, ...header };
  await customer(db, order.branch_id, current.customer_id);
  for (const key of [
    "po_number",
    "customer_name_raw",
    "notes",
    "currency",
    "po_date",
    "required_delivery_date",
  ])
    check(current[key] == null || typeof current[key] === "string");
  for (const key of ["po_date", "required_delivery_date"]) {
    if (current[key]) {
      const date = new Date(current[key] + "T00:00:00Z");
      check(
        !isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === current[key],
        "Invalid order date.",
      );
    }
  }
  const previous = await itemsFor(db, order);
  if (input.p_items != null) await updateItems(db, order, input.p_items, previous);
  const [[{ subtotal }]] = await db.execute(
    "SELECT ROUND(COALESCE(SUM(quantity*unit_price),0),2) AS subtotal FROM incoming_production_order_items WHERE order_id=? AND branch_id=?",
    [order.id, order.branch_id],
  );
  await db.execute(
    `UPDATE incoming_production_orders SET customer_id=?,customer_name_raw=?,po_number=?,po_date=?,
    required_delivery_date=?,currency=?,notes=?,tax_total=?,subtotal=?,grand_total=subtotal+tax_total,
    edit_count=edit_count+1,last_edited_by=?,last_edited_at=UTC_TIMESTAMP(6),updated_at=UTC_TIMESTAMP(6)
    WHERE id=? AND branch_id=?`,
    [
      current.customer_id,
      value(current.customer_name_raw),
      current.po_number?.trim() || null,
      value(current.po_date),
      value(current.required_delivery_date),
      current.currency?.trim() || "INR",
      value(current.notes),
      decimal(current.tax_total, 2) ?? "0",
      subtotal,
      user.id,
      order.id,
      order.branch_id,
    ],
  );
  const updated = await loadOrder(db, user, order.id);
  const lines = await itemsFor(db, order);
  const details = (rows) =>
    rows.map((row) => Object.fromEntries(itemColumns.map((key) => [key, row[key]])));
  await audit(
    db,
    user,
    order,
    "incoming_po_draft_saved",
    { ...summary(order), items: details(previous) },
    { ...summary(updated), items: details(lines) },
  );
  return { success: true, order_id: order.id, edit_count: updated.edit_count };
}

async function reject(db, user, order, input) {
  check(order.status === "draft", "Only Draft orders can be rejected.");
  const reason = typeof input.p_reason === "string" && input.p_reason.trim();
  check(reason, "A rejection reason is required.");
  await db.execute(
    `UPDATE incoming_production_orders SET status='rejected',rejection_reason=?,rejected_by=?,
    rejected_at=UTC_TIMESTAMP(6),last_edited_by=?,last_edited_at=UTC_TIMESTAMP(6),updated_at=UTC_TIMESTAMP(6),
    edit_count=edit_count+1 WHERE id=? AND branch_id=?`,
    [reason, user.id, user.id, order.id, order.branch_id],
  );
  await audit(
    db,
    user,
    order,
    "incoming_po_rejected",
    { status: "draft" },
    { status: "rejected" },
    reason,
  );
  return { success: true, order_id: order.id, status: "rejected" };
}

async function documents(db, order) {
  const [rows] = await db.execute(
    "SELECT * FROM incoming_production_order_documents WHERE order_id=? FOR UPDATE",
    [order.id],
  );
  for (const doc of rows) owned(doc, order);
  return rows;
}
async function revision(db, user, source) {
  check(source.status === "confirmed", "Only a legacy Confirmed order can be revised.");
  const root = source.revision_of ?? source.id;
  const original = await loadOrder(db, user, root);
  check(!original.revision_of, "Invalid revision root.");
  const [family] = await db.execute(
    "SELECT id,branch_id,status,revision_no FROM incoming_production_orders WHERE id=? OR revision_of=? FOR UPDATE",
    [root, root],
  );
  check(family.every((row) => row.branch_id === source.branch_id));
  if (family.some((row) => row.status === "draft")) conflict("A draft revision already exists.");
  const number = Math.max(...family.map((row) => row.revision_no)) + 1;
  const id = randomUUID();
  await customer(db, source.branch_id, source.customer_id);
  const items = await itemsFor(db, source);
  for (const row of items) await product(db, source.branch_id, row.product_id, row.sub_product_id);
  const docs = await documents(db, source);
  const base = docs.find((d) => d.is_primary && d.status === "active");
  if (base) {
    const [[file]] = await db.execute(
      "SELECT SHA2(content,256) AS sha FROM app_files WHERE bucket=? AND BINARY path=?",
      [base.storage_bucket, base.storage_path],
    );
    check(file?.sha === base.sha256, "Baseline PDF missing or invalid.");
  }
  await db.execute(
    `INSERT INTO incoming_production_orders
    (id,branch_id,customer_id,customer_name_raw,po_number,po_date,required_delivery_date,currency,notes,
    extraction_status,extraction_source,extraction_payload,revision_of,revision_no,revision_source_id,
    baseline_revision_no,baseline_document_id,baseline_storage_path,baseline_file_name,baseline_size_bytes,
    baseline_sha256,baseline_verified_sha256,baseline_captured_at,created_by,uploaded_by,last_edited_by,last_edited_at,
    subtotal,grand_total)
    VALUES (?,?,?,?,?,?,?,?,?,'manual','manual',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(6),?,?)`,
    [
      id,
      source.branch_id,
      source.customer_id,
      source.customer_name_raw,
      source.po_number,
      source.po_date,
      source.required_delivery_date,
      source.currency,
      source.notes,
      JSON.stringify({ parser: "revision-copy", source_order_id: source.id, revision_no: number }),
      root,
      number,
      source.id,
      source.revision_no,
      base?.id ?? null,
      base?.storage_path ?? null,
      base?.file_name ?? null,
      base?.size_bytes ?? null,
      base?.sha256 ?? null,
      base?.verified_sha256 ?? null,
      source.confirmed_at,
      user.id,
      user.id,
      user.id,
      source.subtotal,
      source.subtotal,
    ],
  );
  const fields = [...rawColumns, ...itemColumns.filter((key) => key !== "id")].join(",");
  await db.execute(
    `INSERT INTO incoming_production_order_items (id,order_id,branch_id,line_no,${fields})
    SELECT UUID(),?,branch_id,line_no,${fields} FROM incoming_production_order_items WHERE order_id=? AND branch_id=?`,
    [id, source.id, source.branch_id],
  );
  const created = await loadOrder(db, user, id);
  await audit(
    db,
    user,
    created,
    "incoming_po_revision_created",
    { source_order_id: source.id },
    summary(created),
    null,
    { baseline_document_id: base?.id ?? null },
  );
  await audit(db, user, source, "incoming_po_revision_opened", summary(source), {
    revision_id: id,
    revision_no: number,
  });
  return id;
}

async function removeOrder(db, user, order, input) {
  const [[child]] = await db.execute(
    "SELECT id FROM incoming_production_orders WHERE revision_of=? OR revision_source_id=? LIMIT 1 FOR UPDATE",
    [order.id, order.id],
  );
  check(!child, "This order is referenced by a later revision. Delete the newest revision first.");
  const docs = await documents(db, order);
  const primary = docs.find((doc) => doc.is_primary)?.id ?? null;
  if (input.p_expected_status !== order.status || input.p_expected_document_id !== primary)
    conflict("The order or PDF changed. Refresh before deleting.");
  for (const doc of docs) {
    const [[baseline]] = await db.execute(
      "SELECT id FROM incoming_production_orders WHERE id<>? AND (baseline_document_id=? OR BINARY baseline_storage_path=?) LIMIT 1 FOR UPDATE",
      [order.id, doc.id, doc.storage_path],
    );
    check(!baseline, "A revision baseline still references this document.");
  }
  const [[linked]] = await db.execute(
    "SELECT id,branch_id FROM bigfox_sales_orders WHERE incoming_order_id=? FOR UPDATE",
    [order.id],
  );
  check(!linked || linked.branch_id === order.branch_id, "Sales reference is outside this branch.");
  const items = await itemsFor(db, order);
  const snapshots = docs.map((doc) => ({
    id: doc.id,
    status: doc.status,
    sha256: doc.sha256,
    file_name: doc.file_name,
    superseded_by_document_id: doc.superseded_by_document_id,
  }));
  await audit(db, user, order, "incoming_po_deleted", summary(order), null, null, {
    documents: snapshots,
    item_count: items.length,
    revision_source_id: order.revision_source_id,
    baseline_document_id: order.baseline_document_id,
    linked_sales_order_id: linked?.id ?? null,
  });
  // The durable outbox retains paths for review. No worker deletes historical files.
  if (docs.length)
    await db.execute(
      "INSERT INTO incoming_po_deletion_jobs (order_id,branch_id,bucket,paths,status) VALUES (?,?,?,?,'pending')",
      [
        order.id,
        order.branch_id,
        "incoming-production-orders",
        JSON.stringify(docs.map((doc) => doc.storage_path)),
      ],
    );
  const [result] = await db.execute(
    "DELETE FROM incoming_production_orders WHERE id=? AND branch_id=?",
    [order.id, order.branch_id],
  );
  check(result.affectedRows === 1);
  return {
    success: true,
    found: true,
    orderDeleted: true,
    documentsDeleted: true,
    itemsDeleted: true,
    storageDeleted: false,
    partial: false,
    code: "ORDER_DELETE_SUCCESS",
    message: docs.length ? "Order deleted. PDF files retained for review." : "Order deleted.",
  };
}

// Called by trusted fulfillment handling. The caller cannot specify a status.
export async function refresh(db, user, order) {
  if (order.status === "rejected" || order.status === "confirmed") return { status: order.status };
  const [[sale]] = await db.execute(
    "SELECT * FROM bigfox_sales_orders WHERE incoming_order_id=? FOR UPDATE",
    [order.id],
  );
  check(!sale || sale.branch_id === order.branch_id, "Sales order is outside this branch.");
  let ready = false,
    latest = null;
  if (sale && sale.status !== "cancelled") {
    const [lines] = await db.execute(
      "SELECT id,ordered_qty,branch_id FROM bigfox_sales_order_lines WHERE sales_order_id=? FOR UPDATE",
      [sale.id],
    );
    const [invoices] = await db.execute(
      `SELECT i.id,i.branch_id,i.sales_order_line_id,i.invoiced_qty,r.confirmed_qty,
      r.confirmed_at,r.confirmed_by,r.branch_id AS receipt_branch,r.sales_order_id AS receipt_order
      FROM bigfox_sales_order_invoices i LEFT JOIN bigfox_sales_order_invoice_receipts r ON r.invoice_id=i.id
      WHERE i.sales_order_id=? AND i.status='active' ORDER BY r.confirmed_at DESC,r.id DESC FOR UPDATE`,
      [sale.id],
    );
    const coverage = new Map(lines.map((line) => [line.id, { invoiced: 0, received: 0 }]));
    check(lines.every((line) => line.branch_id === order.branch_id));
    ready = lines.length > 0 && invoices.length > 0;
    for (const invoice of invoices) {
      const line = coverage.get(invoice.sales_order_line_id);
      check(line && invoice.branch_id === order.branch_id);
      if (invoice.confirmed_at)
        check(invoice.receipt_branch === order.branch_id && invoice.receipt_order === sale.id);
      if (
        !invoice.confirmed_at ||
        (sale.sent_reopened_at && invoice.confirmed_at <= sale.sent_reopened_at)
      )
        ready = false;
      line.invoiced += invoice.invoiced_qty;
      line.received += invoice.confirmed_qty ?? 0;
    }
    ready =
      ready &&
      lines.every((line) => {
        const totals = coverage.get(line.id);
        return totals.invoiced >= line.ordered_qty && totals.received >= line.ordered_qty;
      });
    if (ready) latest = invoices[0];
  }
  const status = ready ? "sent" : "draft";
  const sentAt = latest?.confirmed_at ?? null;
  const sentBy = ready ? (latest.confirmed_by ?? user.id) : null;
  const reason = ready
    ? "Full fulfillment and confirmed receipts"
    : sale?.status === "cancelled"
      ? "Linked sales order cancelled"
      : sale
        ? "Fulfillment incomplete or receipts require reconfirmation"
        : "No linked sales order";
  if (sale && ((ready && sale.status !== "sent") || (!ready && sale.status === "sent"))) {
    const next = ready ? "sent" : "confirmed";
    await db.execute(
      "UPDATE bigfox_sales_orders SET status=?,sent_at=?,sent_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=? AND branch_id=?",
      [next, sentAt, sentBy, sale.id, order.branch_id],
    );
    await db.execute(
      `INSERT INTO bigfox_sales_order_audit_events
      (sales_order_id,branch_id,entity_type,entity_id,action,actor_id,before_json,after_json,reason)
      VALUES (?,?,'order',?,?,?,?,?,?)`,
      [
        sale.id,
        order.branch_id,
        sale.id,
        ready ? "sent" : "reopened",
        user.id,
        JSON.stringify({ status: sale.status }),
        JSON.stringify({ status: next }),
        reason,
      ],
    );
  }
  if (
    order.status !== status ||
    order.sent_at !== sentAt ||
    order.sent_by !== sentBy ||
    order.sales_order_id !== (sale?.id ?? null) ||
    order.sales_order_number !== (sale?.so_number ?? null)
  ) {
    await db.execute(
      `UPDATE incoming_production_orders SET status=?,sent_at=?,sent_by=?,sales_order_id=?,sales_order_number=?,
      updated_at=UTC_TIMESTAMP(6),edit_count=edit_count+1 WHERE id=? AND branch_id=?`,
      [
        status,
        sentAt,
        sentBy,
        sale?.id ?? null,
        sale?.so_number ?? null,
        order.id,
        order.branch_id,
      ],
    );
    await audit(
      db,
      user,
      order,
      order.status === status ? "incoming_po_link_updated" : "status_changed",
      { status: order.status, sales_order_id: order.sales_order_id },
      { status, sales_order_id: sale?.id ?? null },
      reason,
    );
  }
  return { status };
}

const actions = {
  save_incoming_production_order_draft: edit,
  reject_incoming_production_order: reject,
  create_incoming_production_order_revision: revision,
  delete_incoming_production_order: removeOrder,
  refresh_incoming_po_status: refresh,
};
export async function incomingLifecycle(db, user, name, input, server) {
  const handler = actions[name];
  if (handler === refresh) {
    check(server && allowed(input, ["p_incoming_order_id"]), "Fulfillment refresh is server-only.");
    return refresh(db, user, await loadOrder(db, user, input.p_incoming_order_id));
  }
  const order = await loadOrder(db, user, input.p_order_id);
  const fields =
    handler === edit
      ? ["p_header", "p_items"]
      : handler === reject
        ? ["p_reason"]
        : handler === removeOrder
          ? ["p_expected_status", "p_expected_document_id"]
          : [];
  check(
    allowed(input, ["p_order_id", "p_expected_edit_count", ...fields]),
    "Unsupported lifecycle fields.",
  );
  if (input.p_expected_edit_count !== order.edit_count)
    conflict("This order changed. Refresh and try again.");
  return handler(db, user, order, input);
}
export function isIncomingLifecycle(name) {
  return Object.hasOwn(actions, name);
}
