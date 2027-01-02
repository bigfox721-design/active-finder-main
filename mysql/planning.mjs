import { randomUUID } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";
import { logProduction } from "./production-workflow.mjs";

const positive = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;

async function calculateWeeks(db, user, branch, { p_year: year, p_month: month }) {
  check(
    user.role === "manager" &&
      positive(year) &&
      year >= 2020 &&
      year <= 2100 &&
      positive(month) &&
      month <= 12,
  );
  const [targets] = await db.execute(
    "SELECT * FROM monthly_targets WHERE branch_id=? AND year=? AND month=? FOR UPDATE",
    [branch, year, month],
  );
  let count = 0;
  for (const target of targets) {
    check(target.target_qty >= 0);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const first = new Date(Date.UTC(year, month - 1, 1));
    const offset = (first.getUTCDay() + 6) % 7;
    // The source divides by full weeks. Cap that share when a month spans six ISO weeks.
    const share = Math.floor(
      target.target_qty / Math.max(Math.floor(days / 7), Math.ceil((days + offset) / 7) - 1),
    );
    let remaining = target.target_qty;
    for (let day = 1 - offset; day <= days; day += 7) {
      const start = new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(year, month - 1, day + 6)).toISOString().slice(0, 10);
      const qty = day + 6 >= days ? remaining : share;
      await db.execute(
        `INSERT INTO weekly_targets (branch_id,product_id,sub_product_id,year,month,week_number,week_start,week_end,target_qty,created_by)
        VALUES (?,?,?,?,?,WEEK(?,3),?,?,?,?)
        ON DUPLICATE KEY UPDATE target_qty=VALUES(target_qty),week_start=VALUES(week_start),week_end=VALUES(week_end),updated_at=UTC_TIMESTAMP(6)`,
        [
          branch,
          target.product_id,
          target.sub_product_id,
          year,
          month,
          start,
          start,
          end,
          qty,
          target.created_by,
        ],
      );
      remaining -= qty;
      count++;
    }
  }
  return { success: true, total_weeks_created: count };
}

async function available(db, branch, product) {
  const [rows] = await db.execute(
    "SELECT quantity FROM approved_stock WHERE branch_id=? AND product_id=? FOR UPDATE",
    [branch, product],
  );
  return rows.reduce((sum, row) => sum + row.quantity, 0);
}

async function create(db, user, branch, input) {
  const {
    p_customer_id: customer,
    p_product_id: product,
    p_sub_product_id: sub = null,
    p_required_qty: qty,
    p_requirement_month: month,
    p_requirement_year: year,
  } = input;
  check(
    positive(qty) &&
      positive(month) &&
      month <= 12 &&
      positive(year) &&
      year >= 2020 &&
      year <= 2100,
  );
  const [[details]] = await db.execute(
    `SELECT c.name customer_name,p.name product_name FROM customers c JOIN products p ON p.branch_id=c.branch_id
     WHERE c.id=? AND p.id=? AND c.branch_id=? AND (? IS NULL OR EXISTS
     (SELECT 1 FROM sub_products WHERE id=? AND product_id=p.id)) FOR UPDATE`,
    [customer, product, branch, sub, sub],
  );
  check(details, "Invalid customer, product or component for this branch.");
  const stock = await available(db, branch, product);
  const required = Math.max(0, qty - stock);
  const id = randomUUID();
  await db.execute(
    `INSERT INTO customer_requirements (id,branch_id,customer_id,product_id,sub_product_id,required_qty,requirement_month,requirement_year,remaining_qty,production_required,approved_stock_snapshot,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, branch, customer, product, sub, qty, month, year, qty, required, stock, user.id],
  );
  await logProduction(db, user, branch, "CUSTOMER_REQUIREMENT_CREATED", product, id, {
    quantity: qty,
    customer_id: customer,
  });
  const notify = (type, title, role, quantity) =>
    db.execute(
      "INSERT INTO notifications (branch_id,type,title,message,reference_id,target_role) VALUES (?,?,?,?,?,?)",
      [
        branch,
        type,
        title,
        details.customer_name + " needs " + quantity + " units of " + details.product_name,
        id,
        role,
      ],
    );
  await notify("customer_requirement_created", "Customer Requirement Created", "manager", qty);
  if (required) await notify("production_required", "Production Required", "user", required);
  return {
    success: true,
    requirement_id: id,
    ...details,
    required_qty: qty,
    approved_stock: stock,
    production_required: required,
  };
}

export async function planning(db, user, name, input) {
  const branch = activeBranch(user);
  check(branch && ["manager", "accounts"].includes(user.role));
  if (name === "calculate_all_weekly_targets") return calculateWeeks(db, user, branch, input);
  if (name === "create_customer_requirement") return create(db, user, branch, input);
  const [[req]] = await db.execute(
    "SELECT * FROM customer_requirements WHERE id=? AND branch_id=? AND status IN ('pending','partially_fulfilled') FOR UPDATE",
    [input.p_requirement_id, branch],
  );
  check(req, "Requirement is unavailable or closed.");
  if (name === "cancel_customer_requirement") {
    await db.execute(
      "UPDATE customer_requirements SET status='cancelled',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [req.id],
    );
    await db.execute(
      "UPDATE customer_fulfillments SET status='cancelled',updated_at=UTC_TIMESTAMP(6) WHERE requirement_id=? AND branch_id=? AND status IN ('pending','confirmed')",
      [req.id, branch],
    );
    await logProduction(db, user, branch, "CUSTOMER_REQUIREMENT_CANCELLED", req.product_id, req.id);
    return { success: true, requirement_id: req.id };
  }
  const {
    p_fulfilled_qty: qty,
    p_batch_number: batch = null,
    p_invoice_number: invoice = null,
    p_sale_id: sale = null,
    p_finished_goods_id: goods = null,
  } = input;
  check(positive(qty));
  const [[pending]] = await db.execute(
    "SELECT COALESCE(SUM(fulfilled_qty),0) AS qty FROM customer_fulfillments WHERE requirement_id=? AND status='pending'",
    [req.id],
  );
  const remaining = req.remaining_qty - Number(pending.qty);
  check(
    qty <= remaining && qty <= (await available(db, branch, req.product_id)),
    "Quantity exceeds remaining demand or approved stock.",
  );
  if (sale) {
    const [[valid]] = await db.execute(
      "SELECT id FROM sales_entries WHERE id=? AND branch_id=? AND product_id=? AND status<>'cancelled' AND NOT EXISTS (SELECT 1 FROM customer_fulfillments WHERE sale_id=? AND status<>'cancelled') FOR UPDATE",
      [sale, branch, req.product_id, sale],
    );
    check(valid, "Invalid or already linked sale.");
  }
  if (goods) {
    const [[valid]] = await db.execute(
      "SELECT id FROM approved_stock WHERE finished_goods_id=? AND branch_id=? AND product_id=? AND quantity>=?",
      [goods, branch, req.product_id, qty],
    );
    check(valid);
  }
  const id = randomUUID();
  await db.execute(
    `INSERT INTO customer_fulfillments (id,branch_id,requirement_id,customer_id,product_id,fulfilled_qty,batch_number,invoice_number,sale_id,finished_goods_id,fulfilled_by,fulfilled_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(6))`,
    [
      id,
      branch,
      req.id,
      req.customer_id,
      req.product_id,
      qty,
      batch,
      invoice,
      sale,
      goods,
      user.id,
    ],
  );
  await logProduction(db, user, branch, "FULFILLMENT_CREATED", req.product_id, id, {
    quantity: qty,
    requirement_id: req.id,
  });
  return {
    success: true,
    fulfillment_id: id,
    requirement_id: req.id,
    fulfilled_qty: qty,
    remaining_qty: remaining - qty,
    status: "pending",
  };
}
