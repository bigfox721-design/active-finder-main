import { createPurchaseOrder, orderStatus, updateOrder, writeRequest } from "./purchases.mjs";
import { receiveGoods, confirmReceipt, cancelReceipt, postItems } from "./receipts.mjs";
import { registerBill, changeBill, payment, uploadProforma } from "./purchase-finance.mjs";
import { adjustStock, materialIssue, transfer } from "./raw-stock.mjs";
import { branchFor, buyers, once, requireValue, lockOrder, cents } from "./purchase-common.mjs";
import { check } from "./permissions.mjs";

const handlers = {
  create_purchase_request: (db, user, input) =>
    writeRequest(db, user, {
      branch_id: input.p_branch_id,
      raw_material_id: input.p_raw_material_id,
      product_id: input.p_product_id,
      supplier_id: input.p_supplier_id,
      unit: input.p_unit,
      week_start: input.p_week_start,
      week_end: input.p_week_end,
      quantity: input.p_quantity,
      priority: input.p_priority,
      notes: input.p_notes,
    }),
  update_purchase_request: (db, user, input) => {
    const patch = { id: input.p_request_id, branch_id: input.p_branch_id };
    for (const name of [
      "raw_material_id",
      "product_id",
      "supplier_id",
      "unit",
      "week_start",
      "week_end",
      "quantity",
      "priority",
      "notes",
    ])
      if (Object.hasOwn(input, "p_" + name)) patch[name] = input["p_" + name];
    return writeRequest(db, user, patch, "edit");
  },
  cancel_purchase_request: (db, user, input) =>
    writeRequest(
      db,
      user,
      { id: input.p_request_id, branch_id: input.p_branch_id, reason: input.p_reason },
      "cancel",
    ),
  create_purchase_order: (db, user, input) => createPurchaseOrder(db, user, input, true),
  create_purchase_order_with_items: (db, user, input) => createPurchaseOrder(db, user, input),
  create_requested_purchase_order: (db, user, input) => {
    requireValue(input.p_request_id, "A purchase request is required");
    return createPurchaseOrder(db, user, input);
  },
  update_purchase_order: updateOrder,
  update_po_status: (db, user, input) => orderStatus(db, user, input),
  cancel_purchase_order: (db, user, input) => orderStatus(db, user, input, true),
  cancel_multi_item_purchase_order: (db, user, input) => orderStatus(db, user, input, true),
  upload_proforma_invoice: uploadProforma,
  submit_payment_request: payment,
  approve_payment: payment,
  reject_payment: payment,
  record_payment: payment,
  receive_po_goods: receiveGoods,
  create_goods_receipt: receiveGoods,
  confirm_purchase_order_stock: (db, user, input) => confirmReceipt(db, user, input, true),
  confirm_receipt: (db, user, input) => confirmReceipt(db, user, input),
  cancel_receipt: cancelReceipt,
  update_multi_item_purchase_order_stock: postItems,
  record_purchase_order_bill: (db, user, input) => registerBill(db, user, input, false),
  record_multi_item_purchase_order_bill: (db, user, input) => registerBill(db, user, input, true),
  create_purchase_bill: (db, user, input) => registerBill(db, user, input, "accounts"),
  update_purchase_bill: changeBill,
  finalize_purchase_bill: changeBill,
  void_cancelled_purchase_bill: changeBill,
  add_raw_material_stock: (db, user, input) => adjustStock(db, user, input, false),
  deduct_raw_material_stock: (db, user, input) => adjustStock(db, user, input, true),
  create_material_request: transfer,
  send_raw_material: transfer,
  fulfill_material_request: transfer,
  receive_raw_material: transfer,
  cancel_material_request: transfer,
  get_material_requirements: materialIssue,
  issue_production_materials: materialIssue,
  cancel_material_issue: materialIssue,
  get_purchase_balance: async (db, user, input) => {
    const branch = branchFor(user, [...buyers, "accounts"], input.p_branch_id);
    const order = await lockOrder(db, branch, input.p_po_id);
    const paid = cents(order.payment_amount ?? 0, true),
      total = cents(order.total_amount ?? 0, true);
    return {
      po_id: order.id,
      total_amount: total / 100,
      paid_amount: paid / 100,
      outstanding_balance: (total - paid) / 100,
      payment_status: order.payment_status,
    };
  },
  get_purchase_request_history: async (db, user, input) => {
    const branch = branchFor(user, [...buyers, "accounts", "user"], input.p_branch_id);
    const [[request]] = await db.execute(
      "SELECT requested_by FROM purchase_requests WHERE id=? AND branch_id=?",
      [input.p_request_id, branch],
    );
    check(request && (user.role !== "user" || request.requested_by === user.id));
    const [rows] = await db.execute(
      "SELECT action,actor_id,entity_id,details,created_at FROM purchase_events WHERE branch_id=? AND request_id=? ORDER BY created_at,id",
      [branch, input.p_request_id],
    );
    return rows.map((row) => ({
      ...row,
      details: typeof row.details === "string" ? JSON.parse(row.details) : row.details,
    }));
  },
};
export function purchaseRpc(db, user, name, input) {
  if (!Object.hasOwn(handlers, name)) return undefined;
  requireValue(
    input && typeof input === "object" && !Array.isArray(input),
    "Invalid purchase request",
  );
  const invoke = () => handlers[name](db, user, input, name);
  if (name.startsWith("get_")) return invoke();
  branchFor(user, ["user", "manager", "purchase", "accounts"], input.p_branch_id);
  return once(db, user, name, input, invoke);
}
