import { randomUUID } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";
import { logProduction } from "./production-workflow.mjs";

const positive = (n) => Number.isInteger(n) && n > 0 && n <= 2147483647;
const one = async (db, sql, params) => (await db.execute(sql, params))[0][0];
async function batch(db, branch, product, id) {
  const row = await one(
    db,
    "SELECT * FROM finished_goods WHERE id=? AND branch_id=? AND product_id=? AND billable AND qa_status='passed' FOR UPDATE",
    [id, branch, product],
  );
  check(row, "A billable QA-approved batch is required.");
  return row;
}
async function draft(db, user, branch, p) {
  const {
    p_quantity: qty,
    p_product_id: product,
    p_finished_goods_id: goods,
    p_unit_price: price = 0,
    p_tax_rate: tax = 0,
  } = p;
  check(
    p.p_branch_id === branch &&
      positive(qty) &&
      [price, tax].every((n) => Number.isFinite(n) && n >= 0),
  );
  const fg = await batch(db, branch, product, goods);
  const approved = await one(
    db,
    "SELECT quantity FROM approved_stock WHERE branch_id=? AND finished_goods_id=? AND product_id=? FOR UPDATE",
    [branch, goods, product],
  );
  check(approved && approved.quantity >= qty, "Insufficient approved stock.");
  const sequence = await one(db, "SELECT COUNT(*)+1 n FROM sales_entries WHERE branch_id=?", [
    branch,
  ]);
  const ref =
    p.p_reference_no?.trim() ||
    "INV-" +
      new Date().toISOString().slice(0, 10).replaceAll("-", "") +
      "-" +
      String(sequence.n).padStart(4, "0");
  check(
    !(await one(db, "SELECT id FROM sales_entries WHERE branch_id=? AND reference_no=?", [
      branch,
      ref,
    ])),
    "Invoice reference already exists.",
  );
  const id = randomUUID();
  const amounts = await one(
    db,
    "SELECT subtotal,ROUND(subtotal*(1+CAST(? AS DECIMAL(5,2))/100),2) total FROM (SELECT CAST(? AS DECIMAL(12,2))*? subtotal) a",
    [tax, price, qty],
  );
  await db.execute(
    `INSERT INTO sales_entries(id,branch_id,product_id,finished_goods_id,batch_number,quantity,sale_date,reference_no,created_by,status,workflow_type,unit_price,tax_rate,subtotal,total_amount,customer_name)
 VALUES(?,?,?,?,?,?,COALESCE(?,CURRENT_DATE),?,?,'draft','delivery_based',?,?,?,?,?)`,
    [
      id,
      branch,
      product,
      goods,
      fg.batch_number,
      qty,
      p.p_sale_date ?? null,
      ref,
      user.id,
      price,
      tax,
      amounts.subtotal,
      amounts.total,
      p.p_customer_name ?? null,
    ],
  );
  await logProduction(db, user, branch, "INVOICE_CREATED", product, id, { quantity: qty });
  return {
    success: true,
    sale_id: id,
    invoice_number: ref,
    status: "draft",
    subtotal: Number(amounts.subtotal),
    total: Number(amounts.total),
  };
}
async function stock(db, user, sale, delta, kind, ref) {
  const { branch_id: b, product_id: p, finished_goods_id: fg } = sale;
  const previous = await one(
    db,
    "SELECT id,quantity FROM approved_stock WHERE branch_id=? AND product_id=? AND finished_goods_id=? FOR UPDATE",
    [b, p, fg],
  );
  const qty = previous?.quantity ?? 0;
  check(qty + delta >= 0, "Insufficient approved stock.");
  if (qty + delta === 0) await db.execute("DELETE FROM approved_stock WHERE id=?", [previous.id]);
  else if (previous)
    await db.execute("UPDATE approved_stock SET quantity=? WHERE id=?", [qty + delta, previous.id]);
  else
    await db.execute(
      "INSERT INTO approved_stock(branch_id,product_id,finished_goods_id,quantity) VALUES(?,?,?,?)",
      [b, p, fg, delta],
    );
  if (kind)
    await db.execute(
      "INSERT INTO inventory_logs(branch_id,product_id,change_type,quantity_change,previous_stock,new_stock,reference_id,reference_type,created_by) VALUES(?,?,?,?,?,?,?,'sale',?)",
      [b, p, kind, delta, qty, qty + delta, ref, user.id],
    );
}
async function changeInvoice(db, user, sale, name, p) {
  const { id, branch_id: b, product_id: product, finished_goods_id: fg, quantity: qty } = sale;
  const delivery = sale.workflow_type === "delivery_based";
  const confirm = name === "confirm_invoice";
  check(
    confirm ? sale.status === "draft" : ["draft", "confirmed"].includes(sale.status),
    "Invoice status does not allow this action.",
  );
  if (confirm || sale.status === "confirmed") await batch(db, b, product, fg);
  if (confirm) {
    await stock(db, user, sale, -qty, delivery ? null : "INVOICE_DEDUCTION", id);
    if (delivery)
      await db.execute(
        "INSERT INTO stock_allocations(sale_id,branch_id,product_id,finished_goods_id,allocated_qty) VALUES(?,?,?,?,?)",
        [id, b, product, fg, qty],
      );
    else {
      const [result] = await db.execute(
        "UPDATE finished_goods SET quantity=quantity-? WHERE id=? AND quantity>=?",
        [qty, fg, qty],
      );
      check(result.affectedRows === 1, "Insufficient batch stock.");
      await db.execute(
        `INSERT INTO zoho_sync_queue(branch_id,sale_id,invoice_number,customer_name,product_name,quantity,unit_price,tax_rate,total_amount)
 SELECT ?,?,?,?,name,?,?,?,? FROM products WHERE id=? AND branch_id=?`,
        [
          b,
          id,
          sale.reference_no,
          sale.customer_name,
          qty,
          sale.unit_price,
          sale.tax_rate,
          sale.total_amount,
          product,
          b,
        ],
      );
    }
    await db.execute(
      "UPDATE sales_entries SET status='confirmed',confirmed_at=UTC_TIMESTAMP(6),confirmed_by=? WHERE id=?",
      [user.id, id],
    );
  } else {
    if (sale.status === "confirmed") {
      if (delivery) {
        const allocation = await one(
          db,
          "SELECT * FROM stock_allocations WHERE sale_id=? AND branch_id=? AND finished_goods_id=? AND product_id=? FOR UPDATE",
          [id, b, fg, product],
        );
        check(allocation && allocation.allocated_qty === qty, "Review incomplete allocation.");
        const release = qty - allocation.delivered_qty - allocation.released_qty;
        if (release > 0) {
          await stock(db, user, sale, release, "ALLOCATION_RELEASE", id);
          await db.execute(
            "UPDATE stock_allocations SET status='released',released_qty=released_qty+?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
            [release, allocation.id],
          );
          await db.execute(
            "INSERT INTO cancellation_events(idempotency_key,sale_id,branch_id,released_qty,status,completed_at) VALUES(?,?,?,?,'completed',UTC_TIMESTAMP(6))",
            ["CAN-" + id, id, b, release],
          );
        }
        await db.execute(
          "UPDATE dispatches SET cancelled=1,verification_status='cancelled',cancelled_by=?,cancelled_at=UTC_TIMESTAMP(6),cancel_reason=? WHERE branch_id=? AND sale_id=? AND verification_status='pending'",
          [user.id, p.p_cancel_reason ?? null, b, id],
        );
      } else {
        check(
          await one(
            db,
            "SELECT id FROM inventory_logs WHERE reference_id=? AND branch_id=? AND product_id=? AND change_type='INVOICE_DEDUCTION' AND quantity_change=?",
            [id, b, product, -qty],
          ),
          "Review legacy invoice history before reversal.",
        );
        await stock(db, user, sale, qty, "INVOICE_CANCELLATION", id);
        await db.execute("UPDATE finished_goods SET quantity=quantity+? WHERE id=?", [qty, fg]);
      }
    }
    await db.execute(
      "UPDATE sales_entries SET status='cancelled',cancelled_at=UTC_TIMESTAMP(6),cancelled_by=?,cancel_reason=? WHERE id=?",
      [user.id, p.p_cancel_reason ?? null, id],
    );
    await db.execute(
      "UPDATE customer_fulfillments SET status='cancelled',updated_at=UTC_TIMESTAMP(6) WHERE sale_id=? AND branch_id=?",
      [id, b],
    );
  }
  const status = confirm ? "confirmed" : "cancelled";
  await logProduction(db, user, b, "INVOICE_" + status.toUpperCase(), product, id, {
    quantity: qty,
  });
  return { success: true, sale_id: id, status };
}
async function delivery(db, user, sale, name, p, dispatch) {
  const { branch_id: b, product_id: product, finished_goods_id: fg, id } = sale;
  check(sale.status === "confirmed" && sale.workflow_type === "delivery_based");
  const allocation = await one(
    db,
    "SELECT * FROM stock_allocations WHERE sale_id=? AND branch_id=? AND product_id=? AND finished_goods_id=? FOR UPDATE",
    [id, b, product, fg],
  );
  check(allocation && allocation.allocated_qty === sale.quantity);
  const remaining = allocation.allocated_qty - allocation.delivered_qty - allocation.released_qty;
  if (name === "create_account_dispatch") {
    const qty = p.p_quantity;
    check(positive(qty) && qty <= remaining, "Dispatch exceeds remaining allocation.");
    check(
      !(await one(
        db,
        "SELECT id FROM dispatches WHERE sale_id=? AND branch_id=? AND cancelled=0 AND verification_status='pending' FOR UPDATE",
        [id, b],
      )),
      "Verify the pending dispatch first.",
    );
    const ref = randomUUID();
    await db.execute(
      `INSERT INTO dispatches(id,branch_id,sale_id,product_id,finished_goods_id,customer_id,invoice_number,dispatch_quantity,dispatch_date,created_by)
 VALUES(?,?,?,?,?,?,?,?,COALESCE(?,CURRENT_DATE),?)`,
      [
        ref,
        b,
        id,
        product,
        fg,
        sale.customer_id,
        sale.reference_no,
        qty,
        p.p_dispatch_date ?? null,
        user.id,
      ],
    );
    await logProduction(db, user, b, "DISPATCH_CREATED", product, ref, {
      sale_id: id,
      quantity: qty,
    });
    return { dispatch: { id: ref }, validation: { success: true } };
  }
  check(
    dispatch &&
      dispatch.sale_id === id &&
      dispatch.product_id === product &&
      dispatch.finished_goods_id === fg &&
      !dispatch.cancelled,
  );
  const qty =
    name === "validate_dispatch_quantities" ? p.p_delivered_qty : p.p_actual_delivered_qty;
  if (name === "validate_dispatch_quantities")
    return {
      success:
        Number.isInteger(qty) && qty >= 0 && qty <= remaining && qty <= dispatch.dispatch_quantity,
      remaining_qty: remaining,
    };
  const previous = await one(
    db,
    "SELECT * FROM delivery_verification_events WHERE dispatch_id=? AND branch_id=?",
    [dispatch.id, b],
  );
  if (previous) {
    check(
      previous.total_quantity === qty && previous.status === "completed",
      "Delivery already recorded with a different quantity.",
    );
    return { success: true, status: "already_completed", delivered_qty: qty };
  }
  check(
    positive(qty) && qty <= remaining && qty <= dispatch.dispatch_quantity,
    "Delivery exceeds dispatch or remaining allocation.",
  );
  const url = p.p_signed_triplicate_invoice_url?.trim() || dispatch.signed_triplicate_invoice_url;
  check(
    typeof url === "string" && url.length <= 2000 && /^https:\/\/[^\s]+$/i.test(url),
    "A signed triplicate HTTPS link is required.",
  );
  const physical = await one(
    db,
    "SELECT * FROM inventory WHERE branch_id=? AND product_id=? FOR UPDATE",
    [b, product],
  );
  const goods = await batch(db, b, product, fg);
  check(
    physical && physical.quantity >= qty && goods.quantity >= qty,
    "Insufficient physical stock.",
  );
  const event = randomUUID(),
    next = physical.quantity - qty;
  await db.execute(
    "INSERT INTO delivery_verification_events(id,idempotency_key,dispatch_id,sale_id,branch_id,total_quantity,status,completed_at) VALUES(?,?,?,?,?,?,'completed',UTC_TIMESTAMP(6))",
    [event, p.p_idempotency_key ?? "DEL-" + dispatch.id, dispatch.id, id, b, qty],
  );
  await db.execute(
    "UPDATE stock_allocations SET delivered_qty=delivered_qty+?,status=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [qty, remaining === qty ? "fully_delivered" : "partially_delivered", allocation.id],
  );
  await db.execute(
    "UPDATE inventory SET quantity=?,updated_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [next, user.id, physical.id],
  );
  await db.execute("UPDATE finished_goods SET quantity=quantity-? WHERE id=?", [qty, fg]);
  await db.execute(
    "UPDATE dispatches SET signed_triplicate_invoice_url=?,verification_status='verified',delivery_quantity=?,verified_delivery_quantity=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [url, qty, qty, dispatch.id],
  );
  await db.execute(
    `INSERT INTO stock_movements(movement_id,event_id,dispatch_id,sale_id,branch_id,product_id,finished_goods_id,movement_type,quantity_change,previous_stock,new_stock,created_by)
 VALUES(?,?,?,?,?,?,?,'DELIVERY_DEDUCTION',?,?,?,?)`,
    [randomUUID(), event, dispatch.id, id, b, product, fg, -qty, physical.quantity, next, user.id],
  );
  await db.execute(
    `INSERT INTO inventory_logs(branch_id,product_id,change_type,quantity_change,previous_stock,new_stock,reference_id,reference_type,created_by)
 VALUES(?,?,'DELIVERY_DEDUCTION',?,?,?,?,'dispatches',?)`,
    [b, product, -qty, physical.quantity, next, dispatch.id, user.id],
  );
  await logProduction(db, user, b, "DELIVERY_VERIFIED", product, dispatch.id, {
    sale_id: id,
    quantity: qty,
  });
  return { success: true, delivered_qty: qty };
}
export async function billing(db, user, name, p) {
  const branch = activeBranch(user);
  check(branch && ["manager", "accounts"].includes(user.role));
  if (name === "record_sale_approved") return draft(db, user, branch, p);
  const dispatch = p.p_dispatch_id
    ? await one(db, "SELECT * FROM dispatches WHERE id=? AND branch_id=? FOR UPDATE", [
        p.p_dispatch_id,
        branch,
      ])
    : null;
  const sale = await one(db, "SELECT * FROM sales_entries WHERE id=? AND branch_id=? FOR UPDATE", [
    p.p_sale_id ?? dispatch?.sale_id,
    branch,
  ]);
  check(sale, "Invoice unavailable in this branch.");
  if (["confirm_invoice", "cancel_invoice"].includes(name))
    return changeInvoice(db, user, sale, name, p);
  return delivery(db, user, sale, name, p, dispatch);
}
