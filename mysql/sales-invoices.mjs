import { randomUUID, createHash } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";
import { refresh } from "./incoming-lifecycle.mjs";
import { transaction, identity } from "./database.mjs";

const one = async (db, sql, args) => (await db.execute(sql, args))[0][0];
const validQty = (n) => Number.isInteger(n) && n > 0 && n <= 2147483647;
const key = (value) =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const note = (value) => (typeof value === "string" ? value.trim() || null : null);
const date = (value) => {
  if (value == null) return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  check(
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      new Date(value).toISOString().slice(0, 10) === value,
  );
  return value;
};
async function load(db, user, invoiceId, orderId) {
  const branch = activeBranch(user);
  check(branch && ["manager", "accounts"].includes(user.role));
  const invoice = invoiceId
    ? await one(
        db,
        "SELECT * FROM bigfox_sales_order_invoices WHERE id=? AND branch_id=? FOR UPDATE",
        [invoiceId, branch],
      )
    : null;
  check(!invoiceId || invoice?.id === invoiceId);
  const order = await one(
    db,
    "SELECT * FROM bigfox_sales_orders WHERE id=? AND branch_id=? FOR UPDATE",
    [invoice?.sales_order_id ?? orderId, branch],
  );
  check(
    order && order.branch_id === branch && order.status !== "cancelled" && order.is_current,
    "Sales order unavailable.",
  );
  return { order, invoice, branch, user, db };
}
async function audit(ctx, action, id, metadata, entity = "invoice") {
  const { db, user, branch, order } = ctx;
  await db.execute(
    "INSERT INTO bigfox_sales_order_audit_events(sales_order_id,branch_id,entity_type,entity_id,action,actor_id,metadata) VALUES(?,?,?,?,?,?,?)",
    [order.id, branch, entity, id, action, user.id, JSON.stringify(metadata)],
  );
}
async function post(ctx, invoice, delta, kind) {
  const { db, order, branch, user } = ctx;
  const stock = await one(
    db,
    "SELECT * FROM inventory WHERE branch_id=? AND product_id=? FOR UPDATE",
    [branch, invoice.product_id],
  );
  check(stock && stock.quantity + delta >= 0, "Insufficient physical inventory.");
  const next = stock.quantity + delta;
  const ref = "BFSM-" + randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
  const movement = randomUUID();
  await db.execute(
    "UPDATE inventory SET quantity=?,updated_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [next, user.id, stock.id],
  );
  await db.execute(
    `INSERT INTO inventory_logs(branch_id,product_id,product_name,change_type,quantity_change,previous_stock,new_stock,reference_id,created_by)
 VALUES(?,?,?,?,?,?,?,?,?)`,
    [
      branch,
      invoice.product_id,
      stock.product_name,
      delta < 0 ? "sale" : "RETURN",
      delta,
      stock.quantity,
      next,
      "BFSO " + order.so_number + " / " + invoice.invoice_number + " / " + ref,
      user.id,
    ],
  );
  await db.execute(
    `INSERT INTO bigfox_sales_order_stock_movements(id,movement_id,invoice_id,sales_order_id,branch_id,product_id,product_name,inventory_id,so_number,invoice_number,previous_stock,deducted_qty,new_stock,confirmed_by,movement_kind,quantity_change)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      movement,
      ref,
      invoice.id,
      order.id,
      branch,
      invoice.product_id,
      stock.product_name,
      stock.id,
      order.so_number,
      invoice.invoice_number,
      stock.quantity,
      Math.abs(delta),
      next,
      user.id,
      kind,
      delta,
    ],
  );
  await audit(
    ctx,
    delta < 0 ? "stock_deducted" : "stock_restored",
    movement,
    { invoice_id: invoice.id, delta, ref },
    "stock_movement",
  );
}
async function receipt(ctx, p) {
  const { db, user, branch, order, invoice: i } = ctx;
  const qty = p.p_confirmed_qty,
    who = note(p.p_received_by);
  check(key(p.p_idempotency_key) && validQty(qty) && who);
  const prior = await one(
    db,
    "SELECT * FROM bigfox_sales_order_invoice_receipts WHERE idempotency_key=?",
    [p.p_idempotency_key],
  );
  if (prior) {
    check(
      prior.invoice_id === i.id &&
        prior.document_id === p.p_document_id &&
        prior.confirmed_qty === qty,
    );
    return {
      success: true,
      receipt_id: prior.id,
      receipt_reference: prior.receipt_reference,
      confirmed_qty: qty,
    };
  }
  const total = await one(
    db,
    "SELECT COALESCE(SUM(confirmed_qty),0) qty FROM bigfox_sales_order_invoice_receipts WHERE invoice_id=?",
    [i.id],
  );
  check(Number(total.qty) + qty <= i.invoiced_qty, "Confirmed quantity exceeds invoice.");
  const doc = await one(
    db,
    `SELECT d.id FROM bigfox_sales_order_invoice_documents d JOIN app_files f ON f.bucket=d.storage_bucket AND f.path=d.storage_path
 WHERE d.id=? AND d.invoice_id=? AND d.branch_id=? AND d.sales_order_id=? AND d.is_current AND d.document_type='triplicate_sealed' AND d.sha256=SHA2(f.content,256)`,
    [p.p_document_id, i.id, branch, order.id],
  );
  check(doc, "A current sealed triplicate for this invoice is required.");
  const id = randomUUID(),
    ref = "TR-" + id.replaceAll("-", "").slice(0, 12).toUpperCase();
  await db.execute(
    `INSERT INTO bigfox_sales_order_invoice_receipts(id,receipt_reference,invoice_id,sales_order_id,branch_id,document_id,received_date,received_by_name,confirmed_qty,confirmed_by,idempotency_key,notes)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      ref,
      i.id,
      order.id,
      branch,
      doc.id,
      date(p.p_received_date),
      who,
      qty,
      user.id,
      p.p_idempotency_key,
      note(p.p_notes),
    ],
  );
  await audit(ctx, "triplicate_receipt_confirmed", i.id, {
    receipt_reference: ref,
    confirmed_qty: qty,
    document_id: doc.id,
  });
  return { success: true, receipt_id: id, receipt_reference: ref, confirmed_qty: qty };
}
async function change(ctx, name, p) {
  const { db, user, order, branch, invoice: i } = ctx;
  const line = await one(
    db,
    `SELECT l.* FROM bigfox_sales_order_lines l JOIN products p ON p.id=l.product_id AND p.branch_id=l.branch_id
 WHERE l.id=? AND l.branch_id=? AND l.sales_order_id=? FOR UPDATE`,
    [i?.sales_order_line_id ?? p.p_line_id, branch, order.id],
  );
  check(line && (!i || line.product_id === i.product_id));
  let posted = 0;
  if (i) {
    check(i.status === "active");
    const net = await one(
      db,
      "SELECT COALESCE(-SUM(quantity_change),0) qty FROM bigfox_sales_order_stock_movements WHERE invoice_id=? AND branch_id=? AND product_id=?",
      [i.id, branch, i.product_id],
    );
    posted = Number(net.qty);
    check(
      posted === i.invoiced_qty || (posted === 0 && name === "cancel_bigfox_so_invoice_v2"),
      "Reconcile historical invoice stock first.",
    );
    if (name === "confirm_bigfox_invoice_triplicate_receipt") return receipt(ctx, p);
    check(
      !(await one(db, "SELECT id FROM bigfox_sales_order_invoice_receipts WHERE invoice_id=?", [
        i.id,
      ])),
      "Receipted invoices are locked.",
    );
  }
  if (name === "cancel_bigfox_so_invoice_v2") {
    const reason = note(p.p_reason);
    check(reason);
    for (const table of ["bigfox_sales_order_invoices", "bigfox_sales_order_invoice_links"]) {
      await db.execute(
        "UPDATE " +
          table +
          " SET status='cancelled',cancelled_at=UTC_TIMESTAMP(6),cancelled_by=?,cancel_reason=? WHERE id=? AND branch_id=?",
        [user.id, reason, table.endsWith("links") ? i.invoice_link_id : i.id, branch],
      );
    }
    if (posted) await post(ctx, i, posted, "invoice_cancelled");
    await audit(ctx, "invoice_cancelled", i.id, { reason });
    return { success: true, invoice_id: i.id };
  }
  const number = note(p.p_invoice_number),
    qty = p.p_qty,
    price = p.p_unit_price,
    tax = p.p_tax_rate;
  check(
    number &&
      number.length <= 255 &&
      validQty(qty) &&
      [price, tax].every((n) => Number.isFinite(n) && n >= 0 && Number(n.toFixed(2)) === n),
  );
  const issue = date(p.p_invoice_date);
  const link = i?.invoice_link_id ?? randomUUID(),
    id = i?.id ?? randomUUID();
  if (!i) {
    check(key(p.p_idempotency_key));
    const prior = await one(
      db,
      `SELECT i.* FROM bigfox_sales_order_invoice_links l JOIN bigfox_sales_order_invoices i ON i.invoice_link_id=l.id
 WHERE l.order_root_id=? AND l.line_no=? AND l.idempotency_key=?`,
      [order.root_order_id, line.line_no, p.p_idempotency_key],
    );
    if (prior) {
      check(
        prior.branch_id === branch &&
          prior.sales_order_id === order.id &&
          prior.invoice_number === number &&
          prior.invoiced_qty === qty &&
          Number(prior.unit_price) === price &&
          Number(prior.tax_rate) === tax,
      );
      return {
        success: true,
        invoice_id: prior.id,
        link_id: prior.invoice_link_id,
        total_amount: Number(prior.total_amount),
      };
    }
  }
  const used = await one(
    db,
    "SELECT COALESCE(SUM(invoiced_qty),0) qty FROM bigfox_sales_order_invoices WHERE sales_order_line_id=? AND status='active' AND id<>?",
    [line.id, id],
  );
  check(Number(used.qty) + qty <= line.ordered_qty, "Invoice exceeds ordered quantity.");
  check(
    !(await one(
      db,
      `SELECT l.id FROM processed_invoices p JOIN inventory_logs l ON l.reference_id=CONCAT('zoho-',p.invoice_id)
 WHERE LOWER(TRIM(p.invoice_number))=LOWER(?) AND l.product_id=? AND l.quantity_change<0`,
      [number, line.product_id],
    )),
    "Zoho already deducted this invoice.",
  );
  const amounts = await one(
    db,
    `SELECT subtotal,ROUND(subtotal*CAST(? AS DECIMAL(6,2))/100,2) tax FROM (SELECT ?*CAST(? AS DECIMAL(14,2)) subtotal) a`,
    [tax, qty, price],
  );
  const total = Number((Number(amounts.subtotal) + Number(amounts.tax)).toFixed(2));
  const values = [
    number,
    issue,
    qty,
    price,
    tax,
    amounts.subtotal,
    amounts.tax,
    total,
    note(p.p_notes),
  ];
  if (i) {
    await db.execute(
      "UPDATE bigfox_sales_order_invoice_links SET invoice_number=?,invoiced_qty=? WHERE id=? AND branch_id=?",
      [number, qty, link, branch],
    );
    await db.execute(
      "UPDATE bigfox_sales_order_invoices SET invoice_number=?,invoice_date=?,invoiced_qty=?,unit_price=?,tax_rate=?,subtotal=?,tax_amount=?,total_amount=?,notes=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [...values, id],
    );
  } else {
    await db.execute(
      `INSERT INTO bigfox_sales_order_invoice_links(id,sales_order_id,sales_order_line_id,branch_id,order_root_id,line_no,invoice_number,invoiced_qty,idempotency_key,created_by)
 VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        link,
        order.id,
        line.id,
        branch,
        order.root_order_id,
        line.line_no,
        number,
        qty,
        p.p_idempotency_key,
        user.id,
      ],
    );
    await db.execute(
      `INSERT INTO bigfox_sales_order_invoices(id,sales_order_id,sales_order_line_id,branch_id,invoice_link_id,product_id,sub_product_id,created_by,invoice_number,invoice_date,invoiced_qty,unit_price,tax_rate,subtotal,tax_amount,total_amount,notes)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        order.id,
        line.id,
        branch,
        link,
        line.product_id,
        line.sub_product_id,
        user.id,
        ...values,
      ],
    );
  }
  if (posted !== qty)
    await post(
      ctx,
      { id, product_id: line.product_id, invoice_number: number },
      posted - qty,
      !i ? "invoice_created" : posted < qty ? "quantity_increased" : "quantity_decreased",
    );
  await audit(ctx, i ? "invoice_updated" : "invoice_created", id, {
    invoice_number: number,
    qty,
    total_amount: total,
  });
  return { success: true, invoice_id: id, link_id: link, total_amount: total };
}
export async function salesInvoice(db, user, name, p) {
  const creating = name === "create_bigfox_so_invoice";
  check(key(creating ? p.p_order_id : p.p_invoice_id));
  const ctx = await load(db, user, creating ? null : p.p_invoice_id, p.p_order_id);
  const result = await change(ctx, name, p);
  if (ctx.order.incoming_order_id) {
    const incoming = await one(
      db,
      "SELECT * FROM incoming_production_orders WHERE id=? AND branch_id=? FOR UPDATE",
      [ctx.order.incoming_order_id, ctx.branch],
    );
    check(incoming);
    await refresh(db, user, incoming);
  }
  return result;
}

export async function salesPdf(request, token, orderDocument) {
  const invoiceId = request.headers.get("x-invoice-id"),
    type = request.headers.get("x-document-type");
  const filename = decodeURIComponent(request.headers.get("x-file-name") ?? "");
  check(
    (orderDocument
      ? key(request.headers.get("x-order-id"))
      : key(invoiceId) &&
        ["original", "duplicate", "triplicate", "triplicate_sealed", "eway_bill"].includes(type)) &&
      filename.length > 0 &&
      filename.length <= 255 &&
      request.headers.get("content-type") === "application/pdf",
  );
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.length;
    check(size <= 26214400);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  check(bytes.subarray(0, 5).toString() === "%PDF-", "Invalid PDF.");
  return transaction(async (db) => {
    const user = await identity(token, db);
    check(user);
    const ctx = await load(
      db,
      user,
      orderDocument ? null : invoiceId,
      request.headers.get("x-order-id"),
    );
    const { branch, order, invoice } = ctx;
    if (orderDocument) {
      const id = randomUUID(),
        path = branch + "/" + order.id + "/" + id + ".pdf";
      const primary = !(await one(
        db,
        "SELECT id FROM bigfox_sales_order_documents WHERE sales_order_id=? AND branch_id=? AND is_primary",
        [order.id, branch],
      ));
      await db.execute(
        "INSERT INTO app_files(bucket,path,mime,content) VALUES('bigfox-sales-orders',?,'application/pdf',?)",
        [path, bytes],
      );
      await db.execute(
        "INSERT INTO bigfox_sales_order_documents(id,sales_order_id,branch_id,storage_path,file_name,size_bytes,sha256,is_primary,uploaded_by) VALUES(?,?,?,?,?,?,?,?,?)",
        [
          id,
          order.id,
          branch,
          path,
          filename,
          size,
          createHash("sha256").update(bytes).digest("hex"),
          primary,
          user.id,
        ],
      );
      await audit(
        ctx,
        "document_registered",
        id,
        { file_name: filename, is_primary: primary },
        "document",
      );
      return { document_id: id, is_primary: primary };
    }
    check(invoice.status === "active" && order.id === request.headers.get("x-order-id"));
    const id = randomUUID(),
      path = branch + "/" + order.id + "/" + type + "-" + id + ".pdf";
    const prior = await one(
      db,
      "SELECT MAX(version) version FROM bigfox_sales_order_invoice_documents WHERE invoice_id=? AND document_type=?",
      [invoiceId, type],
    );
    const version = Number(prior.version) + 1;
    await db.execute(
      "UPDATE bigfox_sales_order_invoice_documents SET is_current=0 WHERE invoice_id=? AND branch_id=? AND document_type=?",
      [invoiceId, branch, type],
    );
    await db.execute(
      "INSERT INTO app_files(bucket,path,mime,content) VALUES('bigfox-sales-orders',?,'application/pdf',?)",
      [path, bytes],
    );
    await db.execute(
      `INSERT INTO bigfox_sales_order_invoice_documents(id,invoice_id,sales_order_id,branch_id,document_type,storage_path,file_name,size_bytes,sha256,version,uploaded_by)
 VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        invoiceId,
        order.id,
        branch,
        type,
        path,
        filename,
        size,
        createHash("sha256").update(bytes).digest("hex"),
        version,
        user.id,
      ],
    );
    await audit(
      ctx,
      "document_registered",
      id,
      { invoice_id: invoiceId, version, type },
      "document",
    );
    return { document_id: id, version, document_type: type };
  });
}
