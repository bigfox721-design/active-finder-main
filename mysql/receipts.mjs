import { randomUUID } from "node:crypto";
import { check } from "./permissions.mjs";
import {
  audit,
  allocateNumber,
  branchFor,
  buyers,
  lockOrder,
  lockRequest,
  quantity,
  requireValue,
  text,
  notifyPurchase,
} from "./purchase-common.mjs";
import { moveStock } from "./raw-stock.mjs";
import { reconcileRequest } from "./purchases.mjs";

const receivable = ["ordered", "sent", "proforma_uploaded", "confirmed", "partially_received"];
function checkOrder(po) {
  requireValue(
    !po.stock_posted_at &&
      (po.raw_material_id
        ? receivable.includes(po.status)
        : ["draft", "proforma_uploaded", "confirmed", "partially_received"].includes(po.status)),
    "Order is not open for receipts",
  );
  requireValue(
    !po.proforma_invoice_url || po.payment_status === "completed",
    "Complete payment before receiving this proforma order",
  );
}
async function lineFor(db, po, id) {
  if (po.raw_material_id) {
    requireValue(!id, "Single-material order does not use an item ID");
    return {
      id: null,
      raw_material_id: po.raw_material_id,
      purchase_request_id: po.purchase_request_id,
      received_qty: po.received_qty,
      quantity: po.quantity,
      unit: po.unit,
    };
  }
  const [[item]] = await db.execute(
    "SELECT * FROM purchase_order_items WHERE id=? AND purchase_order_id=? FOR UPDATE",
    [id, po.id],
  );
  requireValue(item, "Unknown purchase order item");
  return item;
}
async function draft(db, user, po, line, qty, notes) {
  const [[{ reserved }]] = await db.execute(
    `SELECT COALESCE(SUM(quantity_received),0) reserved FROM raw_material_receipts
    WHERE branch_id=? AND purchase_order_id <=> ? AND purchase_order_item_id <=> ? AND purchase_request_id <=> ? AND status='draft'`,
    [active(user), po?.id ?? null, line.id, line.purchase_request_id],
  );
  const pending = Number(reserved);
  requireValue(
    qty <= line.quantity - line.received_qty - pending,
    "Received quantity exceeds the remaining order balance",
  );
  const id = randomUUID(),
    number = await allocateNumber(db, "GR");
  await db.execute(
    `INSERT INTO raw_material_receipts (id,branch_id,purchase_order_id,purchase_order_item_id,purchase_request_id,raw_material_id,quantity_received,received_by,notes,status,receipt_number)
    VALUES (?,?,?,?,?,?,?,?,?,'draft',?)`,
    [
      id,
      active(user),
      po?.id ?? null,
      line.id,
      line.purchase_request_id,
      line.raw_material_id,
      qty,
      user.id,
      text(notes),
      number,
    ],
  );
  const result = {
    success: true,
    receipt_id: id,
    receipt_number: number,
    po_id: po?.id ?? null,
    request_id: line.purchase_request_id,
    quantity_requested: qty,
    po_remaining: line.quantity - line.received_qty - pending - qty,
    pending_draft_qty: pending + qty,
    status: "draft",
  };
  await audit(db, user, "RECEIPT_CREATED", id, {
    ...result,
    item_id: line.id,
    material_id: line.raw_material_id,
  });
  return result;
}
const active = (user) => branchFor(user, buyers);
export async function receiveGoods(db, user, input) {
  const branch = branchFor(user, buyers, input.p_branch_id);
  const qty = quantity(input.p_quantity);
  if (!input.p_po_id) {
    const pr = await lockRequest(db, branch, input.p_purchase_request_id ?? input.p_request_id);
    requireValue(
      !["cancelled", "received"].includes(pr.status) && !Number(pr.committed_qty),
      "This request must use its linked purchase order",
    );
    return draft(
      db,
      user,
      null,
      {
        id: null,
        purchase_request_id: pr.id,
        quantity: pr.quantity,
        received_qty: pr.received_qty,
        raw_material_id: pr.raw_material_id,
      },
      qty,
      input.p_notes,
    );
  }
  const po = await lockOrder(db, branch, input.p_po_id);
  requireValue(
    !input.p_purchase_request_id || input.p_purchase_request_id === po.purchase_request_id,
    "Receipt request does not match the order",
  );
  checkOrder(po);
  return draft(db, user, po, await lineFor(db, po, input.p_item_id), qty, input.p_notes);
}
async function receiptContext(db, user, id) {
  const branch = active(user);
  const [[ref]] = await db.execute(
    "SELECT purchase_order_id,purchase_request_id FROM raw_material_receipts WHERE id=? AND branch_id=?",
    [id, branch],
  );
  check(ref, "Receipt unavailable");
  const po = ref.purchase_order_id ? await lockOrder(db, branch, ref.purchase_order_id) : null;
  if (!po) await lockRequest(db, branch, ref.purchase_request_id);
  const [[receipt]] = await db.execute(
    "SELECT * FROM raw_material_receipts WHERE id=? AND branch_id=? FOR UPDATE",
    [id, branch],
  );
  check(
    receipt &&
      receipt.purchase_order_id === ref.purchase_order_id &&
      receipt.purchase_request_id === ref.purchase_request_id,
  );
  return { po, receipt };
}
export async function cancelReceipt(db, user, input) {
  const { receipt } = await receiptContext(db, user, input.p_receipt_id);
  requireValue(receipt.status === "draft", "Only draft receipts can be cancelled");
  await db.execute("UPDATE raw_material_receipts SET status='cancelled' WHERE id=?", [receipt.id]);
  await audit(db, user, "RECEIPT_CANCELLED", receipt.id, {
    po_id: receipt.purchase_order_id,
    request_id: receipt.purchase_request_id,
  });
  return { success: true, receipt_id: receipt.id, status: "cancelled" };
}
async function billFor(db, po, id) {
  const [rows] = await db.execute(
    `SELECT * FROM purchase_bills WHERE purchase_order_id=? AND branch_id=? AND voided_at IS NULL
    AND (? IS NULL OR id=?) ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`,
    [po.id, po.branch_id, id ?? null, id ?? null],
  );
  const bill = rows[0];
  requireValue(
    bill &&
      bill.supplier_id === po.supplier_id &&
      bill.raw_material_id === po.raw_material_id &&
      bill.supplier_invoice_number?.trim() &&
      bill.supplier_invoice_date &&
      Number(bill.invoice_amount) > 0 &&
      bill.invoice_document_url?.trim(),
    "A matching supplier bill with a document is required",
  );
  return bill;
}
async function post(db, user, po, line, receipt, bill) {
  const qty = receipt.quantity_received;
  requireValue(
    receipt.status === "draft" &&
      line.raw_material_id === receipt.raw_material_id &&
      line.purchase_request_id === receipt.purchase_request_id &&
      line.received_qty + qty <= line.quantity,
    "Invalid receipt or excessive quantity",
  );
  const [[ledger]] = await db.execute(
    "SELECT id FROM inventory_logs WHERE purchase_receipt_id=? OR (reference_id=? AND change_type='PURCHASE_RECEIPT') LIMIT 1",
    [receipt.id, receipt.id],
  );
  requireValue(!ledger, "Receipt already has a stock posting");
  const movement = await moveStock(
    db,
    user,
    receipt.branch_id,
    receipt.raw_material_id,
    qty,
    "PURCHASE_RECEIPT",
    receipt.id,
    {
      reference_type: "PURCHASE_RECEIPT",
      po_id: po?.id,
      bill_id: bill?.id,
      receipt_id: receipt.id,
      item_id: line.id,
      progress: line.id ? line.received_qty + qty : null,
      notes: po
        ? "PO " +
          po.po_number +
          " | Bill " +
          bill.supplier_invoice_number +
          " | Receipt " +
          receipt.receipt_number
        : "Direct request receipt",
    },
  );
  const [posted] = await db.execute(
    "UPDATE raw_material_receipts SET status='confirmed',purchase_bill_id=?,stock_posted_at=UTC_TIMESTAMP(6),stock_posted_by=? WHERE id=? AND status='draft'",
    [bill?.id ?? null, user.id, receipt.id],
  );
  requireValue(posted.affectedRows === 1, "Receipt was already posted");
  if (bill)
    await db.execute(
      "UPDATE purchase_bills SET goods_receipt_id=COALESCE(goods_receipt_id,?),updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [receipt.id, bill.id],
    );
  if (line.id) {
    const done = line.received_qty + qty === line.quantity;
    await db.execute(
      "UPDATE purchase_order_items SET received_qty=?,stock_posted_at=IF(?,UTC_TIMESTAMP(6),NULL),stock_posted_by=? WHERE id=?",
      [line.received_qty + qty, done, done ? user.id : null, line.id],
    );
  }
  const result = {
    success: true,
    status: "confirmed",
    already_posted: false,
    receipt_id: receipt.id,
    receipt_number: receipt.receipt_number,
    quantity_received: qty,
    quantity: qty,
    item_id: line.id,
    raw_material_id: line.raw_material_id,
    unit: line.unit,
    po_id: po?.id ?? null,
    request_id: receipt.purchase_request_id,
    bill_id: bill?.id ?? null,
    ...movement,
  };
  await audit(db, user, "PURCHASE_STOCK_UPDATED", receipt.id, result);
  return result;
}
async function finishOrder(db, user, po, received) {
  let complete = received === po.quantity;
  if (!po.raw_material_id) {
    const [lines] = await db.execute(
      "SELECT quantity,received_qty,purchase_request_id FROM purchase_order_items WHERE purchase_order_id=? FOR UPDATE",
      [po.id],
    );
    complete = lines.every((l) => l.received_qty === l.quantity);
    received =
      lines.find((l) => l.purchase_request_id && l.purchase_request_id === po.purchase_request_id)
        ?.received_qty ?? 0;
  }
  const status = complete ? "fully_received" : "partially_received";
  await db.execute(
    "UPDATE purchase_orders SET status=?,received_qty=?,stock_posted_at=IF(?,UTC_TIMESTAMP(6),NULL),stock_posted_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [status, received, complete, complete ? user.id : null, po.id],
  );
  await reconcileRequest(db, po.branch_id, po.purchase_request_id);
  if (complete) await notifyPurchase(db, po, "goods_receipt", ["purchase", "accounts"]);
  return {
    complete,
    po_status: status,
    po_received_qty: received,
    po_quantity: po.quantity,
    po_pending_qty: po.quantity === null ? null : po.quantity - received,
  };
}
export async function confirmReceipt(db, user, input, requireOrder = false) {
  const { po, receipt } = await receiptContext(db, user, input.p_receipt_id);
  requireValue(!requireOrder || po, "Receipt needs a purchase order");
  requireValue(!input.p_po_id || input.p_po_id === po?.id, "Receipt belongs to a different order");
  requireValue(
    !input.p_bill_id ||
      (po && (!receipt.purchase_bill_id || input.p_bill_id === receipt.purchase_bill_id)),
    "Receipt linked to a different bill",
  );
  requireValue(!requireOrder || input.p_bill_id, "Select the supplier bill");
  if (receipt.status === "confirmed") {
    requireValue(
      !input.p_bill_id || input.p_bill_id === receipt.purchase_bill_id,
      "Receipt linked to a different bill",
    );
    const [[balance]] = await db.execute(
      "SELECT quantity FROM raw_material_stock WHERE branch_id=? AND raw_material_id=?",
      [receipt.branch_id, receipt.raw_material_id],
    );
    return {
      success: true,
      already_posted: true,
      receipt_id: receipt.id,
      receipt_number: receipt.receipt_number,
      quantity_received: receipt.quantity_received,
      stock_after: Number(balance?.quantity ?? 0),
      bill_id: receipt.purchase_bill_id,
      po_id: po?.id ?? null,
      po_status: po?.status,
    };
  }
  requireValue(receipt.status === "draft", "Only draft receipts can be confirmed");
  if (!po) {
    const pr = await lockRequest(db, receipt.branch_id, receipt.purchase_request_id);
    requireValue(
      pr.status !== "cancelled" && !Number(pr.committed_qty),
      "Direct receipt conflicts with a committed order",
    );
    const result = await post(
      db,
      user,
      null,
      {
        id: null,
        raw_material_id: pr.raw_material_id,
        purchase_request_id: pr.id,
        quantity: pr.quantity,
        received_qty: pr.received_qty,
        unit: pr.unit,
      },
      receipt,
      null,
    );
    await reconcileRequest(db, receipt.branch_id, pr.id);
    const updated = await lockRequest(db, receipt.branch_id, pr.id);
    return { ...result, pr_status: updated.status, pr_received_qty: updated.received_qty };
  }
  checkOrder(po);
  const line = await lineFor(db, po, receipt.purchase_order_item_id);
  const bill = await billFor(db, po, input.p_bill_id ?? receipt.purchase_bill_id);
  const result = await post(db, user, po, line, receipt, bill);
  return {
    ...result,
    ...(await finishOrder(db, user, po, po.received_qty + receipt.quantity_received)),
  };
}
export async function postItems(db, user, input) {
  const branch = active(user);
  const po = await lockOrder(db, branch, input.p_po_id);
  requireValue(!po.raw_material_id, "Use the single-material receipt workflow");
  if (po.status === "fully_received" || po.stock_posted_at)
    return { success: true, already_posted: true, complete: true, po_id: po.id };
  checkOrder(po);
  const bill = await billFor(db, po, input.p_bill_id);
  const [items] = await db.execute(
    "SELECT * FROM purchase_order_items WHERE purchase_order_id=? ORDER BY raw_material_id FOR UPDATE",
    [po.id],
  );
  const lines = input.p_lines;
  requireValue(
    Array.isArray(lines) &&
      lines.length >= 1 &&
      lines.length <= items.length &&
      new Set(lines.map((l) => l.item_id)).size === lines.length,
    "Select distinct order items",
  );
  const results = [];
  for (const item of items) {
    const line = lines.find((l) => l.item_id === item.id);
    if (!line) continue;
    requireValue(
      line.expected_received === item.received_qty,
      "Received quantity changed. Refresh before retrying.",
    );
    const entry = await draft(db, user, po, item, quantity(line.quantity), null);
    const [[receipt]] = await db.execute(
      "SELECT * FROM raw_material_receipts WHERE id=? FOR UPDATE",
      [entry.receipt_id],
    );
    results.push(await post(db, user, po, item, receipt, bill));
  }
  requireValue(results.length === lines.length, "Unknown order item");
  return {
    success: true,
    already_posted: false,
    po_id: po.id,
    po_number: po.po_number,
    bill_id: bill.id,
    item_count: results.length,
    items: results,
    ...(await finishOrder(db, user, po, 0)),
  };
}
