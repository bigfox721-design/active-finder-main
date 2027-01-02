import { randomUUID, timingSafeEqual } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";
import { transaction, digest } from "./database.mjs";
import { logProduction } from "./production-workflow.mjs";

export async function outbound(db, user, name, p) {
  const branch = activeBranch(user);
  check(branch && ["accounts", "manager"].includes(user.role));
  const [[sale]] = await db.execute(
    "SELECT s.*,p.name FROM sales_entries s JOIN products p ON p.id=s.product_id AND p.branch_id=s.branch_id WHERE s.id=? AND s.branch_id=? AND s.status='confirmed' FOR UPDATE",
    [p.p_sale_id, branch],
  );
  check(sale && !sale.zoho_invoice_id && sale.zoho_sync_status !== "synced");
  const [[queue]] = await db.execute(
    "SELECT * FROM zoho_sync_queue WHERE sale_id=? AND branch_id=? FOR UPDATE",
    [sale.id, branch],
  );
  if (name === "update_zoho_sync_status") {
    check(
      p.p_status === "syncing" && (!queue || ["pending", "failed"].includes(queue.status)),
      "Invoice already claimed.",
    );
    if (!queue)
      await db.execute(
        `INSERT INTO zoho_sync_queue(branch_id,sale_id,invoice_number,customer_name,product_name,quantity,unit_price,tax_rate,total_amount)
 VALUES(?,?,?,?,?,?,?,?,?)`,
        [
          branch,
          sale.id,
          sale.reference_no,
          sale.customer_name,
          sale.name,
          sale.quantity,
          sale.unit_price,
          sale.tax_rate,
          sale.total_amount,
        ],
      );
    await db.execute(
      "UPDATE zoho_sync_queue SET status='syncing',attempt_count=attempt_count+1,last_attempt_at=UTC_TIMESTAMP(6),last_error=NULL,updated_at=UTC_TIMESTAMP(6) WHERE sale_id=?",
      [sale.id],
    );
    return { success: true, status: "syncing" };
  }
  check(queue?.status === "syncing");
  const synced = name === "mark_invoice_zoho_synced";
  const invoice = synced ? p.p_zoho_invoice_id : null;
  const reason = synced ? null : String(p.p_error_message ?? "Sync failed").slice(0, 500);
  if (synced) check(typeof invoice === "string" && invoice.length > 0 && invoice.length <= 255);
  const status = synced ? "synced" : "failed";
  await db.execute(
    `UPDATE zoho_sync_queue SET status=?,zoho_invoice_id=?,zoho_invoice_number=?,last_error=?,synced_at=IF(?='synced',UTC_TIMESTAMP(6),NULL),updated_at=UTC_TIMESTAMP(6) WHERE id=?`,
    [status, invoice, synced ? (p.p_zoho_invoice_number ?? null) : null, reason, status, queue.id],
  );
  await db.execute(
    "UPDATE sales_entries SET zoho_sync_status=?,zoho_invoice_id=?,zoho_sync_error=?,zoho_synced_at=IF(?='synced',UTC_TIMESTAMP(6),NULL) WHERE id=?",
    [status, invoice, reason, status, sale.id],
  );
  await logProduction(
    db,
    user,
    branch,
    "ZOHO_INVOICE_" + status.toUpperCase(),
    sale.product_id,
    sale.id,
    { invoice_id: invoice },
  );
  return { success: true, status };
}

async function postWebhook(db, branch, log, items) {
  check(Array.isArray(items) && items.length > 0 && items.length <= 500);
  const movements = [];
  for (const item of items) {
    const qty = item.quantity;
    check(
      typeof item.zoho_item_id === "string" &&
        item.zoho_item_id.trim() &&
        Number.isSafeInteger(qty) &&
        qty > 0 &&
        qty <= 2147483647,
    );
    const [products] = await db.execute(
      "SELECT id FROM products WHERE zoho_item_id=? AND active AND branch_id=? FOR UPDATE",
      [item.zoho_item_id, branch],
    );
    check(products.length === 1, "Missing or ambiguous product.");
    const product = products[0].id;
    const [[reserved]] = await db.execute(
      "SELECT id FROM stock_allocations WHERE product_id=? AND branch_id=? AND status IN ('active','partially_delivered') LIMIT 1",
      [product, branch],
    );
    check(!reserved, "Review active delivery reservations.");
    const [rows] = await db.execute(
      `SELECT a.* FROM approved_stock a JOIN finished_goods f ON f.id=a.finished_goods_id AND f.branch_id=a.branch_id AND f.product_id=a.product_id
 WHERE a.product_id=? AND a.branch_id=? AND f.billable AND f.qa_status='passed' ORDER BY a.approved_at,a.id FOR UPDATE`,
      [product, branch],
    );
    let remaining = qty;
    for (const row of rows) {
      const take = Math.min(row.quantity, remaining);
      if (take === row.quantity)
        await db.execute("DELETE FROM approved_stock WHERE id=?", [row.id]);
      else
        await db.execute("UPDATE approved_stock SET quantity=quantity-? WHERE id=?", [
          take,
          row.id,
        ]);
      movements.push({ product, goods: row.finished_goods_id, qty: take });
      await db.execute(
        `INSERT INTO inventory_logs(branch_id,product_id,change_type,quantity_change,previous_stock,new_stock,reference_id,reference_type,notes)
 VALUES(?,?,'ZOHO_INVOICE_SALE',?,?,?,?,'zoho_invoice',?)`,
        [
          branch,
          product,
          -take,
          row.quantity,
          row.quantity - take,
          log.zoho_invoice_id,
          row.finished_goods_id,
        ],
      );
      remaining -= take;
      if (!remaining) break;
    }
    check(!remaining, "Insufficient approved stock.");
  }
  await db.execute(
    "UPDATE zoho_webhook_log SET status='synced',raw_payload=?,products_processed=?,total_quantity_deducted=?,processed_at=UTC_TIMESTAMP(6),updated_at=UTC_TIMESTAMP(6),error_message=NULL WHERE id=?",
    [
      JSON.stringify({ items, movements }),
      items.length,
      items.reduce((n, i) => n + i.quantity, 0),
      log.id,
    ],
  );
}
async function reverse(db, branch, log) {
  if (log.status === "reversed") return { success: true, status: "reversed" };
  const payload =
    typeof log.raw_payload === "string" ? JSON.parse(log.raw_payload) : log.raw_payload;
  check(
    log.status === "synced" && payload?.movements?.length,
    "Review historical invoice allocations before reversal.",
  );
  for (const { product, goods, qty } of payload.movements) {
    const [[batch]] = await db.execute(
      "SELECT id FROM finished_goods WHERE id=? AND branch_id=? AND product_id=? AND billable AND qa_status='passed' FOR UPDATE",
      [goods, branch, product],
    );
    check(batch && Number.isSafeInteger(qty) && qty > 0);
    const [[row]] = await db.execute(
      "SELECT id,quantity FROM approved_stock WHERE finished_goods_id=? AND product_id=? AND branch_id=? FOR UPDATE",
      [goods, product, branch],
    );
    const prior = row?.quantity ?? 0;
    if (row)
      await db.execute("UPDATE approved_stock SET quantity=quantity+? WHERE id=?", [qty, row.id]);
    else
      await db.execute(
        "INSERT INTO approved_stock(branch_id,product_id,finished_goods_id,quantity) VALUES(?,?,?,?)",
        [branch, product, goods, qty],
      );
    await db.execute(
      `INSERT INTO inventory_logs(branch_id,product_id,change_type,quantity_change,previous_stock,new_stock,reference_id,reference_type,notes)
 VALUES(?,?,'ZOHO_INVOICE_REVERSAL',?,?,?,?,'zoho_invoice',?)`,
      [branch, product, qty, prior, prior + qty, log.zoho_invoice_id, goods],
    );
  }
  await db.execute(
    "UPDATE zoho_webhook_log SET status='reversed',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [log.id],
  );
  return { success: true, status: "reversed" };
}
export async function webhook(db, branch, name, p) {
  check(branch);
  const retry = name === "retry_zoho_webhook";
  const invoice = p.p_zoho_invoice_id;
  const [[log]] = await db.execute(
    retry
      ? "SELECT * FROM zoho_webhook_log WHERE id=? AND branch_id=? FOR UPDATE"
      : "SELECT * FROM zoho_webhook_log WHERE zoho_invoice_id=? AND branch_id=? FOR UPDATE",
    [retry ? p.p_log_id : invoice, branch],
  );
  if (name === "reverse_zoho_invoice") {
    check(log, "Invoice not found.");
    return reverse(db, branch, log);
  }
  if (log?.status === "synced") return { success: true, status: "synced" };
  check(!log || ["failed", "needs_attention", "pending"].includes(log.status));
  const input = retry ? log?.raw_payload : p.p_items;
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  const items = retry ? parsed?.items : parsed;
  check(Array.isArray(items) && items.length > 0 && items.length <= 500);
  const id = log?.id ?? randomUUID();
  if (!log) {
    check(typeof invoice === "string" && /^[a-zA-Z0-9_-]{1,255}$/.test(invoice));
    const [[duplicate]] = await db.execute(
      `SELECT id FROM processed_invoices WHERE invoice_id=? UNION ALL SELECT id FROM sales_entries WHERE zoho_invoice_id=? LIMIT 1`,
      [invoice, invoice],
    );
    check(!duplicate, "Already handled by a different invoice workflow.");
    await db.execute(
      `INSERT INTO zoho_webhook_log(id,branch_id,zoho_invoice_id,zoho_invoice_number,invoice_date,customer_name,invoice_total,raw_payload)
 VALUES(?,?,?,?,?,?,?,?)`,
      [
        id,
        branch,
        invoice,
        p.p_zoho_invoice_number ?? invoice,
        p.p_invoice_date ?? null,
        p.p_customer_name ?? null,
        p.p_invoice_total ?? 0,
        JSON.stringify({ items }),
      ],
    );
  } else {
    check(retry, "Use retry for a failed webhook.");
    await db.execute("UPDATE zoho_webhook_log SET retry_count=retry_count+1 WHERE id=?", [id]);
  }
  await db.query("SAVEPOINT webhook_stock");
  try {
    await postWebhook(db, branch, { id, zoho_invoice_id: log?.zoho_invoice_id ?? invoice }, items);
    return { success: true, status: "synced" };
  } catch (error) {
    if (!error.status) throw error;
    await db.query("ROLLBACK TO SAVEPOINT webhook_stock");
    await db.execute(
      "UPDATE zoho_webhook_log SET status='needs_attention',error_message=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [error.message, id],
    );
    return { success: false, status: "needs_attention", error: error.message };
  }
}
export async function receiveWebhook(request) {
  const { ZOHO_WEBHOOK_SECRET: secret, ZOHO_WEBHOOK_BRANCH_ID: branch } = process.env;
  check(
    secret &&
      branch &&
      timingSafeEqual(digest(secret), digest(request.headers.get("x-zoho-webhook-token") ?? "")),
  );
  const body = await request.json();
  const invoice = body.invoice;
  const id = invoice?.invoice_id ?? body.resource_id;
  const event = body.event ?? body.event_type ?? "invoice.created";
  check(typeof id === "string" && typeof event === "string" && event.startsWith("invoice."));
  return transaction(async (db) => {
    const [[config]] = await db.execute(
      "SELECT organization_id FROM zoho_config WHERE is_active AND organization_id IS NOT NULL",
    );
    check(
      config && String(body.organization_id) === config.organization_id,
      "Organization mismatch.",
    );
    const [[valid]] = await db.execute("SELECT id FROM branches WHERE id=?", [branch]);
    check(valid);
    if (
      ["invoice.voided", "invoice.cancelled"].includes(event) ||
      ["void", "cancelled", "draft"].includes(invoice?.status)
    )
      return webhook(db, branch, "reverse_zoho_invoice", { p_zoho_invoice_id: id });
    check(
      invoice && Array.isArray(invoice.line_items),
      "Send the full invoice with its line items.",
    );
    if (!["paid","partially_paid","closed"].includes(invoice.status))
      return {success:true,status:"ignored"};
    return webhook(db, branch, "process_zoho_invoice", {
      p_zoho_invoice_id: id,
      p_zoho_invoice_number: invoice.invoice_number,
      p_invoice_date: invoice.date,
      p_customer_name: invoice.customer_name,
      p_invoice_total: invoice.total,
      p_items: invoice.line_items.map((x) => ({ zoho_item_id: x.item_id, quantity: x.quantity })),
    });
  });
}
