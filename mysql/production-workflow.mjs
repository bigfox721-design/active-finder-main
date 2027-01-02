import { randomUUID } from "node:crypto";
import { check } from "./permissions.mjs";
import { branchFor, quantity, requireValue, text } from "./purchase-common.mjs";

const production = ["manager", "user"];
const inspectors = ["manager", "quality"];
const reworkers = ["manager", "user", "quality"];

export async function logProduction(db, user, branch, action, product, source, details = {}, eventId = randomUUID()) {
  await db.execute(
    `INSERT INTO activity_logs (id,branch_id,user_id,user_role,user_name,product_id,action,description,metadata)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [eventId, branch, user.id, user.role, user.id, product, action, action.replaceAll("_", " "),
      JSON.stringify({ entity_id: source, ...details })],
  );
}

export async function notifyProduction(db, branch, type, source, roles, message) {
  for (const role of roles) {
    await db.execute(
      "INSERT INTO notifications (branch_id,type,title,message,reference_id,target_role,module) VALUES (?,?,?,?,?,?,'quality')",
      [branch, type, type.replaceAll("_", " "), message, source, role],
    );
  }
}

async function batch(db, user, source, amount, notes, reinspection = false) {
  const id = reinspection ? randomUUID() : source.id;
  const batchNumber = "FG-" + id;
  const orderId = reinspection ? source.production_order_id : source.id;
  await db.execute(
    `INSERT INTO finished_goods (id,branch_id,production_order_id,product_id,sub_product_id,quantity,
       qa_status,notes,produced_by,batch_number,billable) VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
    [id, source.branch_id, orderId, source.product_id, source.sub_product_id, amount,
      reinspection ? "pending_reinspection" : "pending", notes, user.id, batchNumber],
  );
  await notifyProduction(db, source.branch_id, reinspection ? "rework_completed" : "production_batch_ready",
    id, ["quality"], batchNumber + " · " + amount + " units ready for inspection");
  return { finished_goods_id: id, batch_number: batchNumber };
}

async function orderAction(db, user, input, action) {
  const branch = branchFor(user, action === "cancel_production_order" ? ["manager"] : production, input.p_branch_id);
  const [[order]] = await db.execute(
    "SELECT * FROM production_orders WHERE id=? AND branch_id=? FOR UPDATE",
    [input.p_order_id, branch],
  );
  check(order, "Production order unavailable");
  const [issues] = await db.execute(
    `SELECT id,product_id,sub_product_id FROM material_consumption
     WHERE production_order_id=? AND branch_id=? AND cancelled_at IS NULL FOR UPDATE`,
    [order.id, branch],
  );
  if (action === "cancel_production_order") {
    requireValue(["pending", "in_progress"].includes(order.status) && order.production_status === "planned" &&
      order.material_status === "not_issued" && !issues.length, "Only unissued production orders can be cancelled");
    await db.execute(
      "UPDATE production_orders SET status='cancelled',production_status='cancelled',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [order.id],
    );
    await logProduction(db, user, branch, "PRODUCTION_CANCELLED", order.product_id, order.id);
    return { success: true, status: "cancelled" };
  }
  requireValue(order.status === "material_issued" && order.material_status === "fully_issued" &&
    issues.length && issues.every(i => i.product_id === order.product_id && i.sub_product_id === order.sub_product_id),
    "The order must have a valid material issue");
  if (action === "start_production") {
    requireValue(order.production_status === "planned", "Production has already started");
    await db.execute(
      "UPDATE production_orders SET production_status='in_production',production_started_at=UTC_TIMESTAMP(6),updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [order.id],
    );
    await logProduction(db, user, branch, "PRODUCTION_STARTED", order.product_id, order.id);
    return { success: true, order_id: order.id, production_status: "in_production" };
  }
  requireValue(order.production_status === "in_production", "Start production before completing the order");
  const actual = quantity(input.p_actual_qty);
  requireValue(actual <= order.quantity, "Actual quantity exceeds planned quantity");
  const [[existing]] = await db.execute(
    "SELECT id FROM finished_goods WHERE production_order_id=? LIMIT 1 FOR UPDATE", [order.id],
  );
  requireValue(!existing, "A batch already exists for this order");
  const created = await batch(db, user, order, actual, text(input.p_notes));
  await db.execute(
    "UPDATE production_orders SET status='completed',production_status='completed',actual_qty=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [actual, order.id],
  );
  const result = { success: true, order_id: order.id, ...created, planned_qty: order.quantity, actual_qty: actual,
    remaining_qty: order.quantity - actual, variance: actual - order.quantity,
    yield_pct: Math.round(actual * 1000 / order.quantity) / 10, billable: false };
  await logProduction(db, user, branch, "PRODUCTION_COMPLETED", order.product_id, order.id, result);
  return result;
}

async function release(db, user, fg, passed) {
  // A product lock serializes releases of different batches for the same product.
  const [[product]] = await db.execute("SELECT id,name FROM products WHERE id=? AND branch_id=? FOR UPDATE",
    [fg.product_id, fg.branch_id]);
  check(product);
  const [[previous]] = await db.execute(
    "SELECT COALESCE(SUM(quantity),0) balance FROM approved_stock WHERE branch_id=? AND product_id=?",
    [fg.branch_id, fg.product_id],
  );
  const before = Number(previous.balance);
  await db.execute(
    "INSERT INTO approved_stock (id,branch_id,product_id,finished_goods_id,quantity) VALUES (?,?,?,?,?)",
    [fg.id, fg.branch_id, fg.product_id, fg.id, passed],
  );
  await db.execute(
    `INSERT INTO inventory_logs (id,branch_id,product_id,product_name,change_type,quantity_change,
      previous_stock,new_stock,reference_type,reference_id,created_by,notes)
      VALUES (?,?,?,?,'QC_PASS',?,?,?,'approved_stock',?,?,?)`,
    [fg.id, fg.branch_id, fg.product_id, product.name, passed, before, before + passed, fg.id, user.id, fg.batch_number],
  );
}

async function inspectBatch(db, user, input, action) {
  const branch = branchFor(user, inspectors, input.p_branch_id);
  const [[fg]] = await db.execute(
    "SELECT * FROM finished_goods WHERE id=? AND branch_id=? FOR UPDATE",
    [input.p_finished_goods_id, branch],
  );
  check(fg, "Batch unavailable");
  requireValue(["pending", "pending_reinspection"].includes(fg.qa_status) && !fg.billable, "Batch already inspected");
  const rejected = action === "reject_finished_goods";
  if (!rejected && input.p_passed_qty > 0) check(fg.produced_by !== user.id, "A producer cannot approve their own batch");
  const passed = rejected ? 0 : input.p_passed_qty;
  const rework = input.p_rework_qty ?? 0;
  requireValue(Number.isSafeInteger(passed) && passed >= 0 && Number.isSafeInteger(rework) &&
    rework >= 0 && rework <= fg.quantity && (rejected || passed + rework === fg.quantity),
    "Account for the entire batch without exceeding its quantity");
  const reason = text(rejected ? input.p_reason : input.p_rework_reason);
  requireValue(!(rejected || rework) || reason, "A reason is required");
  const reinspection = fg.qa_status === "pending_reinspection";
  let cycle = 1, parent = null;
  if (reinspection) {
    const [[prior]] = await db.execute(
      "SELECT id,parent_rework_id,rework_cycle FROM rework_orders WHERE completed_finished_goods_id=? AND branch_id=? AND status='completed' FOR UPDATE",
      [fg.id, branch],
    );
    requireValue(prior, "Missing rework history");
    cycle = prior.rework_cycle + 1;
    parent = prior.parent_rework_id ?? prior.id;
  }
  await db.execute(
    "UPDATE finished_goods SET qa_status=?,billable=?,quantity=?,notes=CONCAT_WS(CHAR(10),notes,?) WHERE id=?",
    [passed ? "passed" : "rejected", !!passed, passed || fg.quantity, reason, fg.id],
  );
  if (passed) await release(db, user, fg, passed);
  if (!passed) {
    await db.execute(
      `INSERT INTO rejected_stock (id,branch_id,finished_goods_id,production_order_id,product_id,sub_product_id,
        batch_number,quantity,rejection_reason,rework_qty,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [fg.id, branch, fg.id, fg.production_order_id, fg.product_id, fg.sub_product_id, fg.batch_number,
        fg.quantity, reason, rework, user.id],
    );
  }
  if (rework) {
    await db.execute(
      `INSERT INTO rework_orders (id,branch_id,finished_goods_id,production_order_id,product_id,sub_product_id,
        original_qty,rework_qty,rework_reason,rework_cycle,parent_rework_id,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [fg.id, branch, fg.id, fg.production_order_id, fg.product_id, fg.sub_product_id, fg.quantity,
        rework, reason, cycle, parent, user.id],
    );
    await notifyProduction(db, branch, "rework_task_created", fg.id, ["user"], "Rework · " + rework + " units");
  }
  const result = { success: true, finished_goods_id: fg.id, original_qty: fg.quantity, passed_qty: passed,
    rejected_qty: passed ? 0 : fg.quantity, rework_qty: rework, rework_order_id: rework ? fg.id : null,
    rework_cycle: cycle, billable: !!passed, is_reinspection: reinspection };
  await logProduction(db, user, branch, passed ? "QA_PASSED" : "QA_REJECTED", fg.product_id, fg.id, { ...result, reason });
  await notifyProduction(db, branch, passed ? "quality_passed" : "quality_rejection", fg.id,
    ["manager", "user", "accounts"], fg.batch_number + " · " + passed + " passed");
  return result;
}

async function reworkAction(db, user, input, action) {
  const branch = branchFor(user, reworkers, input.p_branch_id);
  const [[task]] = await db.execute(
    "SELECT * FROM rework_orders WHERE id=? AND branch_id=? FOR UPDATE", [input.p_rework_order_id, branch],
  );
  check(task, "Rework unavailable");
  if (action === "start_rework") {
    requireValue(task.status === "pending", "Rework is no longer pending");
    await db.execute("UPDATE rework_orders SET status='in_progress' WHERE id=?", [task.id]);
    await logProduction(db, user, branch, "REWORK_STARTED", task.product_id, task.id);
    return { success: true, status: "in_progress" };
  }
  requireValue(["pending", "in_progress"].includes(task.status) && !task.completed_finished_goods_id, "Rework is no longer active");
  const actual = quantity(input.p_actual_qty ?? input.p_quantity ?? task.rework_qty);
  requireValue(actual <= task.rework_qty, "Quantity exceeds assigned rework");
  const created = await batch(db, user, task, actual, text(input.p_notes) ?? "Reason: " + task.rework_reason, true);
  await db.execute(
    "UPDATE rework_orders SET status='completed',completed_finished_goods_id=?,completed_by=?,completed_at=UTC_TIMESTAMP(6) WHERE id=?",
    [created.finished_goods_id, user.id, task.id],
  );
  await logProduction(db, user, branch, "REWORK_COMPLETED", task.product_id, task.id, { ...created, actual_qty: actual });
  return { success: true, ...created, actual_qty: actual };
}

async function review(db, user, input) {
  const branch = branchFor(user, ["manager"], input.p_branch_id);
  const [[row]] = await db.execute("SELECT * FROM rejected_stock WHERE id=? AND branch_id=? FOR UPDATE",
    [input.p_rejected_stock_id, branch]);
  check(row, "Rejected stock unavailable");
  requireValue(row.status === "pending", "Already reviewed");
  const decision = input.p_decision;
  requireValue(["approved_for_rework", "disposed"].includes(decision), "Invalid review decision");
  await db.execute(
    "UPDATE rejected_stock SET status='reviewed',manager_decision=?,manager_notes=?,reviewed_by=?,reviewed_at=UTC_TIMESTAMP(6) WHERE id=?",
    [decision, text(input.p_notes), user.id, row.id],
  );
  await logProduction(db, user, branch, "REJECTED_STOCK_REVIEWED", row.product_id, row.id, { decision });
  await notifyProduction(db, branch, "quality_rejection", row.id, ["user"], "Rejected stock reviewed · " + decision);
  return { success: true, status: "reviewed", decision };
}

const handlers = {
  start_production: orderAction,
  complete_production_order: orderAction,
  cancel_production_order: orderAction,
  process_qa_result: inspectBatch,
  reject_finished_goods: inspectBatch,
  start_rework: reworkAction,
  complete_rework: reworkAction,
  review_rejected_stock: review,
};
export function productionRpc(db, user, name, input) {
  if (Object.hasOwn(handlers, name)) return handlers[name](db, user, input, name);
}
