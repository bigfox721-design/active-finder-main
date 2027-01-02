import { randomUUID } from "node:crypto";
import { activeBranch, check, validateReferences } from "./permissions.mjs";
import { refresh } from "./incoming-lifecycle.mjs";

const normalize = (value) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
async function updateReference(db, user, order, raw) {
  const branch = order.branch_id;
  check(typeof raw === "string" && raw.length <= 255);
  const reference = raw.trim() || null;
  const key = reference ? normalize(reference) : null;
  check(!reference || key, "Invalid customer PO reference.");
  const [matches] = key
    ? await db.execute(
        `SELECT o.* FROM incoming_production_orders o
 WHERE o.branch_id=? AND o.status<>'rejected' AND (o.customer_id IS NULL OR ? IS NULL OR o.customer_id=?)
 AND NOT EXISTS(SELECT 1 FROM bigfox_sales_orders s WHERE s.incoming_order_id=o.id AND s.id<>?)
 FOR UPDATE`,
        [branch, order.customer_id, order.customer_id, order.id],
      )
    : [[]];
  const candidates = matches.filter((o) => normalize(o.po_number) === key);
  const incoming = candidates.length === 1 ? candidates[0] : null;
  await db.execute(
    `UPDATE bigfox_sales_orders SET customer_po_number=?,po_number_key=?,incoming_order_id=?,updated_at=UTC_TIMESTAMP(6)
 WHERE id=? AND branch_id=?`,
    [reference, key, incoming?.id ?? null, order.id, branch],
  );
  if (order.incoming_order_id && order.incoming_order_id !== incoming?.id) {
    const [[old]] = await db.execute(
      "SELECT * FROM incoming_production_orders WHERE id=? AND branch_id=? FOR UPDATE",
      [order.incoming_order_id, branch],
    );
    check(old);
    await refresh(db, user, old);
  }
  if (incoming) await refresh(db, user, incoming);
  return {
    sales_order_id: order.id,
    customer_po_number: reference,
    incoming_order_id: incoming?.id ?? null,
    linked: !!incoming,
  };
}
async function replaceLines(db, branch, id, lines) {
  check(Array.isArray(lines) && lines.length <= 500);
  const [[existing]] = await db.execute(
    "SELECT id FROM bigfox_sales_order_invoices WHERE sales_order_id=? FOR UPDATE",
    [id],
  );
  check(!existing, "Invoiced order lines are locked.");
  await db.execute("DELETE FROM bigfox_sales_order_lines WHERE sales_order_id=? AND branch_id=?", [
    id,
    branch,
  ]);
  for (const [index, line] of lines.entries()) {
    const {
      product_id = null,
      sub_product_id = null,
      ordered_qty,
      original_requested_qty = 0,
      line_no = index + 1,
      unit_price = 0,
      tax_rate = 0,
      line_subtotal = 0,
      line_total = 0,
    } = line;
    check(!("batches" in line), "Batch allocation requires separate reconciliation.");
    check(
      [line_no, ordered_qty, original_requested_qty].every(Number.isSafeInteger) &&
        line_no > 0 &&
        ordered_qty > 0 &&
        original_requested_qty >= 0,
    );
    check(
      [unit_price, tax_rate, line_subtotal, line_total].every((n) => Number.isFinite(n) && n >= 0),
    );
    check(!sub_product_id || product_id);
    await validateReferences(
      db,
      "bigfox_sales_order_lines",
      { product_id, sub_product_id },
      branch,
    );
    await db.execute(
      `INSERT INTO bigfox_sales_order_lines(sales_order_id,branch_id,line_no,product_id,sub_product_id,unmatched_code,unmatched_name,original_requested_qty,ordered_qty,unit_price,tax_rate,line_subtotal,line_total)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        branch,
        line_no,
        product_id,
        sub_product_id,
        line.unmatched_code ?? null,
        line.unmatched_name ?? null,
        original_requested_qty,
        ordered_qty,
        unit_price,
        tax_rate,
        line_subtotal,
        line_total,
      ],
    );
  }
}
export async function salesDraft(db, user, name, p) {
  const branch = activeBranch(user),
    creating = name === "create_bigfox_sales_order";
  check(branch && ["manager", "accounts"].includes(user.role));
  const id = creating ? randomUUID() : p.p_order_id;
  let result = { success: true, sales_order_id: id },
    action = "created";
  if (creating) {
    check(
      user.role === "accounts" &&
        p.p_branch_id === branch &&
        typeof p.p_so_number === "string" &&
        p.p_so_number.trim() &&
        p.p_so_number.length <= 255,
    );
    if (p.p_customer_id) {
      const [[customer]] = await db.execute(
        "SELECT id FROM customers WHERE id=? AND branch_id=? AND status='active' FOR UPDATE",
        [p.p_customer_id, branch],
      );
      check(customer);
    }
    await db.execute(
      `INSERT INTO bigfox_sales_orders(id,root_order_id,branch_id,customer_id,customer_name,customer_gstin,so_number,order_date,notes,extracted_payload,created_by)
 VALUES(?,?,?,?,?,?,?,COALESCE(?,CURRENT_DATE),?,?,?)`,
      [
        id,
        id,
        branch,
        p.p_customer_id ?? null,
        p.p_customer_name ?? null,
        p.p_customer_gstin ?? null,
        p.p_so_number.trim(),
        p.p_order_date ?? null,
        p.p_notes ?? null,
        JSON.stringify(p.p_extracted_payload ?? null),
        user.id,
      ],
    );
  } else {
    const [[order]] = await db.execute(
      "SELECT * FROM bigfox_sales_orders WHERE id=? AND branch_id=? FOR UPDATE",
      [id, branch],
    );
    check(order && order.is_current && order.status !== "cancelled");
    if (name === "cancel_bigfox_sales_order") {
      const reason = p.p_reason?.trim();
      check(reason && (order.status === "draft" || user.role === "manager"));
      const [[links]] = await db.execute(
        "SELECT COUNT(*) n,COALESCE(SUM(invoiced_qty),0) qty FROM bigfox_sales_order_invoice_links WHERE sales_order_id=? AND branch_id=? AND status='active'",
        [id, branch],
      );
      await db.execute(
        "UPDATE bigfox_sales_orders SET status='cancelled',cancel_reason=?,cancelled_by=?,cancelled_at=UTC_TIMESTAMP(6),updated_at=UTC_TIMESTAMP(6) WHERE id=?",
        [reason, user.id, id],
      );
      if (order.incoming_order_id) {
        const [[incoming]] = await db.execute(
          "SELECT * FROM incoming_production_orders WHERE id=? AND branch_id=? FOR UPDATE",
          [order.incoming_order_id, branch],
        );
        check(incoming);
        await refresh(db, user, incoming);
      }
      await db.execute(
        "INSERT INTO bigfox_sales_order_audit_events(sales_order_id,branch_id,entity_type,entity_id,action,actor_id,reason,metadata) VALUES(?,?,'order',?,'cancelled',?,?,?)",
        [
          id,
          branch,
          id,
          user.id,
          reason,
          JSON.stringify({
            previous_status: order.status,
            preserved_active_invoice_links: links.n,
            preserved_active_invoiced_qty: links.qty,
          }),
        ],
      );
      return result;
    }
    if (name === "set_bigfox_sales_order_po_reference") {
      action = "po_reference_set";
      result = await updateReference(db, user, order, p.p_reference);
    } else {
      check(order.status === "draft");
      action = "updated";
      const header = p.p_header ?? {};
      check(
        Object.keys(header).every((k) => ["subtotal", "tax_total", "grand_total"].includes(k)) &&
          Object.values(header).every((n) => Number.isFinite(n) && n >= 0),
      );
      await db.execute(
        "UPDATE bigfox_sales_orders SET subtotal=?,tax_total=?,grand_total=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
        [
          header.subtotal ?? order.subtotal,
          header.tax_total ?? order.tax_total,
          header.grand_total ?? order.grand_total,
          id,
        ],
      );
    }
  }
  if (action !== "po_reference_set") await replaceLines(db, branch, id, p.p_lines ?? []);
  await db.execute(
    "INSERT INTO bigfox_sales_order_audit_events(sales_order_id,branch_id,entity_type,entity_id,action,actor_id,after_json) VALUES(?,?,'order',?,?,?,?)",
    [id, branch, id, action, user.id, JSON.stringify(result)],
  );
  return result;
}
