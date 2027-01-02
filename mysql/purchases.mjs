import { randomUUID } from "node:crypto";
import { check, validateReferences } from "./permissions.mjs";
import {
  audit,
  allocateNumber,
  branchFor,
  buyers,
  cents,
  date,
  lockOrder,
  lockRequest,
  money,
  quantity,
  requireValue,
  text,
} from "./purchase-common.mjs";

async function supplier(db, id) {
  const [[row]] = await db.execute(
    "SELECT id,name,phone FROM suppliers WHERE id=? AND status='active' FOR UPDATE",
    [id],
  );
  requireValue(row, "Choose an active supplier");
  return row;
}
async function material(db, id) {
  const [[row]] = await db.execute("SELECT id,name,unit FROM raw_materials WHERE id=?", [id]);
  requireValue(row, "Raw material unavailable");
  return row;
}
async function deliveryDate(db, value) {
  if (!value) return null;
  const [[{ today }]] = await db.query("SELECT DATE(UTC_TIMESTAMP()+INTERVAL 330 MINUTE) today");
  requireValue(date(value) >= today, "Delivery date cannot be in the past");
  return value;
}

export async function writeRequest(db, user, input, action = "create") {
  const branch = branchFor(
    user,
    action === "create" ? [...buyers, "user"] : buyers,
    input.branch_id,
  );
  // Serialize the absence check as well as the update, including bulk inserts.
  await db.execute("SELECT id FROM branches WHERE id=? FOR UPDATE", [branch]);
  const prior = action === "create" ? null : await lockRequest(db, branch, input.id);
  if (prior) {
    requireValue(["pending", "approved", "purchased"].includes(prior.status), "Request is closed");
    if (action === "cancel") {
      requireValue(
        !Number(prior.committed_qty) && !prior.received_qty,
        "Cancel open orders before cancelling a request with no receipts",
      );
      const [[draft]] = await db.execute(
        "SELECT id FROM raw_material_receipts WHERE purchase_request_id=? AND status='draft' LIMIT 1",
        [prior.id],
      );
      requireValue(!draft, "Cancel draft receipts first");
      await db.execute(
        "UPDATE purchase_requests SET status='cancelled',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
        [prior.id],
      );
      await audit(db, user, "PURCHASE_REQUEST_CANCELLED", prior.id, {
        request_id: prior.id,
        reason: text(input.reason),
      });
      return { success: true, request_id: prior.id, status: "cancelled" };
    }
  }
  const allowed = [
    "id",
    "branch_id",
    "raw_material_id",
    "product_id",
    "supplier_id",
    "quantity",
    "unit",
    "week_start",
    "week_end",
    "priority",
    "notes",
    "requested_by",
    "status",
  ];
  check(Object.keys(input).every((k) => allowed.includes(k)));
  check(!input.status || input.status === "pending");
  const row = { ...prior, ...input };
  const id = prior?.id ?? randomUUID();
  const qty = quantity(row.quantity);
  const stock = await material(db, row.raw_material_id);
  requireValue(
    !row.unit || row.unit.trim().toLowerCase() === stock.unit.trim().toLowerCase(),
    "Request unit does not match the material",
  );
  if (row.supplier_id) await supplier(db, row.supplier_id);
  await validateReferences(db, "purchase_requests", row, branch);
  const start = date(row.week_start),
    end = date(row.week_end);
  requireValue(start <= end, "Invalid request period");
  const priority = row.priority ?? "normal";
  requireValue(["low", "normal", "high", "urgent"].includes(priority), "Invalid priority");
  if (prior) {
    const [[{ reserved }]] = await db.execute(
      "SELECT COALESCE(SUM(quantity_received),0) reserved FROM raw_material_receipts WHERE purchase_request_id=? AND purchase_order_id IS NULL AND status='draft'",
      [id],
    );
    requireValue(
      qty >= prior.received_qty + Number(prior.committed_qty) + Number(reserved),
      "Requested quantity is below committed or received stock",
    );
    if (prior.committed_qty > 0 || prior.received_qty > 0 || Number(reserved) > 0)
      requireValue(
        ["product_id", "raw_material_id", "supplier_id", "unit"].every((k) => prior[k] === row[k]),
        "Cannot change committed request details",
      );
  }
  const [[duplicate]] = await db.execute(
    `SELECT id FROM purchase_requests WHERE branch_id=? AND raw_material_id=? AND product_id <=> ?
    AND week_start<=? AND week_end>=? AND id<>? AND status IN ('pending','approved','purchased') LIMIT 1 FOR UPDATE`,
    [branch, row.raw_material_id, row.product_id ?? null, end, start, id],
  );
  requireValue(!duplicate, "An open request already exists for this material, product and period");
  const values = [
    row.raw_material_id,
    row.product_id ?? null,
    row.supplier_id ?? null,
    qty,
    stock.unit,
    start,
    end,
    priority,
    text(row.notes, 4000),
  ];
  if (prior)
    await db.execute(
      "UPDATE purchase_requests SET raw_material_id=?,product_id=?,supplier_id=?,quantity=?,unit=?,week_start=?,week_end=?,priority=?,notes=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [...values, id],
    );
  else
    await db.execute(
      "INSERT INTO purchase_requests (id,branch_id,requested_by,raw_material_id,product_id,supplier_id,quantity,unit,week_start,week_end,priority,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [id, branch, user.id, ...values],
    );
  if (prior) await reconcileRequest(db, branch, id);
  await audit(db, user, prior ? "PURCHASE_REQUEST_EDITED" : "PURCHASE_REQUEST_CREATED", id, {
    request_id: id,
    quantity: qty,
    old_quantity: prior?.quantity,
    raw_material_id: row.raw_material_id,
    supplier_id: row.supplier_id ?? null,
    product_id: row.product_id ?? null,
    priority,
    week_start: start,
    week_end: end,
  });
  return { success: true, request_id: id };
}
export async function reconcileRequest(db, branch, id) {
  if (!id) return;
  const request = await lockRequest(db, branch, id);
  const [[counts]] = await db.execute(
    `SELECT COALESCE(SUM(received_qty),0) received,
    COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','fully_received') THEN GREATEST(quantity-received_qty,0) ELSE 0 END),0) committed
    FROM purchase_orders WHERE purchase_request_id=? AND branch_id=?`,
    [id, branch],
  );
  const [[direct]] = await db.execute(
    "SELECT COALESCE(SUM(quantity_received),0) received FROM raw_material_receipts WHERE branch_id=? AND purchase_request_id=? AND purchase_order_id IS NULL AND status='confirmed'",
    [branch, id],
  );
  const received = Number(counts.received) + Number(direct.received),
    committed = Number(counts.committed);
  requireValue(
    request.status !== "cancelled" && received + committed <= request.quantity,
    "Request balance changed",
  );
  const status =
    received === request.quantity
      ? "received"
      : received + committed
        ? "purchased"
        : request.approved_at
          ? "approved"
          : "pending";
  await db.execute(
    `UPDATE purchase_requests SET received_qty=?,committed_qty=?,status=?,
    purchased_at=IF(? > 0,COALESCE(purchased_at,UTC_TIMESTAMP(6)),NULL),
    received_at=IF(?='received',COALESCE(received_at,UTC_TIMESTAMP(6)),NULL),updated_at=UTC_TIMESTAMP(6) WHERE id=?`,
    [received, committed, status, received + committed, status, id],
  );
}
export async function createPurchaseOrder(db, user, input, legacy = false) {
  const branch = branchFor(user, buyers, input.p_branch_id);
  const requestId = input.p_request_id ?? input.p_purchase_request_id;
  requireValue(
    !input.p_request_id ||
      !input.p_purchase_request_id ||
      input.p_request_id === input.p_purchase_request_id,
    "Conflicting purchase request IDs",
  );
  const request = requestId ? await lockRequest(db, branch, requestId) : null;
  if (request) {
    requireValue(
      !input.p_raw_material_id || request.raw_material_id === input.p_raw_material_id,
      "Material differs from request",
    );
    const [[pending]] = await db.execute(
      "SELECT id FROM raw_material_receipts WHERE purchase_request_id=? AND purchase_order_id IS NULL AND status='draft' LIMIT 1",
      [request.id],
    );
    requireValue(!pending, "Resolve direct draft receipts before ordering");
    requireValue(
      ["pending", "approved", "purchased"].includes(request.status),
      "Select an open request",
    );
    requireValue(
      !request.supplier_id || request.supplier_id === input.p_supplier_id,
      "Supplier differs from request",
    );
  }
  const vendor=await supplier(db, input.p_supplier_id);
  const delivery = await deliveryDate(db, input.p_expected_delivery_date);
  const items = legacy
    ? [
        {
          raw_material_id: request?.raw_material_id ?? input.p_raw_material_id,
          quantity: input.p_quantity,
        },
      ]
    : input.p_items;
  requireValue(
    Array.isArray(items) && items.length > 0 && items.length <= 100,
    "Add between 1 and 100 materials",
  );
  const lines = [];
  for (const item of items) {
    requireValue(
      item && !lines.some((line) => line.id === item.raw_material_id),
      "Duplicate material",
    );
    const row = await material(db, item.raw_material_id);
    lines.push({ ...row, quantity: quantity(item.quantity) });
  }
  const linked = lines.find((line) => line.id === request?.raw_material_id);
  if (request) {
    requireValue(
      linked &&
        linked.quantity <= request.quantity - request.received_qty - Number(request.committed_qty),
      "Quantity exceeds request balance",
    );
    requireValue(
      request.unit.trim().toLowerCase() === linked.unit.trim().toLowerCase(),
      "Unit mismatch",
    );
  }
  const number = await allocateNumber(db, "PO", input.p_po_number),
    id = randomUUID();
  const header = legacy ? lines[0] : linked;
  const rate = cents(input.p_unit_price ?? 0, true),
    tax = cents(input.p_tax_percent ?? 0, true);
  requireValue(tax <= 10000, "Tax must be between 0 and 100");
  const total = legacy ? Math.round(rate * header.quantity * (1 + tax / 10000)) : 0;
  requireValue(Number.isSafeInteger(total) && total < 1e14, "Purchase total too large");
  await db.execute(
    `INSERT INTO purchase_orders (id,po_number,branch_id,supplier_id,purchase_request_id,raw_material_id,quantity,unit,expected_delivery_date,notes,created_by,unit_price,tax_percent,total_amount)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      number,
      branch,
      input.p_supplier_id,
      requestId ?? null,
      legacy ? header.id : null,
      header?.quantity ?? null,
      header?.unit ?? null,
      delivery,
      text(input.p_notes),
      user.id,
      money(rate),
      money(tax),
      money(total),
    ],
  );
  if (!legacy)
    for (const line of lines)
      await db.execute(
        "INSERT INTO purchase_order_items (purchase_order_id,raw_material_id,quantity,unit,purchase_request_id) VALUES (?,?,?,?,?)",
        [id, line.id, line.quantity, line.unit, line === linked ? requestId : null],
      );
  await reconcileRequest(db, branch, requestId);
  const phone=vendor.phone?.trim();
  if(/^\+?[1-9]\d{7,14}$/.test(phone)){
    const message=["*New Purchase Order*","", "PO Number: "+number,"Supplier: "+vendor.name,
      "Materials:",...lines.map(line=>"- "+line.name+": "+line.quantity+" "+line.unit)].join("\n");
    await db.execute(`INSERT INTO whatsapp_queue(branch_id,recipient_phone,recipient_name,message_type,message_content,reference_id)
      SELECT ?,?,?,'purchase_order',?,? WHERE EXISTS (SELECT 1 FROM whatsapp_config WHERE branch_id=? AND is_active AND provider='meta')`,
      [branch,phone,vendor.name,message,id,branch]);
  }
  const result = {
    success: true,
    po_id: id,
    po_number: number,
    item_count: lines.length,
    total_quantity: lines.reduce((sum, line) => sum + line.quantity, 0),
  };
  await audit(db, user, "PURCHASE_ORDER_CREATED", id, {
    ...result,
    request_id: requestId,
    supplier_id: input.p_supplier_id,
    items: lines,
  });
  return result;
}

export async function updateOrder(db, user, input) {
  const branch = branchFor(user, buyers, input.p_branch_id);
  const po = await lockOrder(db, branch, input.p_po_id);
  requireValue(
    po.status === "draft" && !po.proforma_invoice_url && po.payment_status === "pending",
    "Only uncommitted draft orders can be edited",
  );
  const [[ref]] = await db.execute(
    "SELECT id FROM purchase_bills WHERE purchase_order_id=? AND voided_at IS NULL LIMIT 1",
    [po.id],
  );
  requireValue(!ref, "A billed order cannot be edited");
  const supplierId = input.p_supplier_id ?? po.supplier_id;
  await supplier(db, supplierId);
  const source = po.purchase_request_id
    ? await lockRequest(db, branch, po.purchase_request_id)
    : null;
  requireValue(
    !source?.supplier_id || source.supplier_id === supplierId,
    "Supplier differs from request",
  );
  const delivery =
    input.p_expected_delivery_date === undefined
      ? po.expected_delivery_date
      : await deliveryDate(db, input.p_expected_delivery_date);
  const notes = input.p_notes === undefined ? po.notes : text(input.p_notes);
  let qty = po.quantity;
  if (po.raw_material_id) {
    requireValue(!input.p_items, "Use a single quantity for this order");
    qty = quantity(input.p_quantity ?? po.quantity);
  } else {
    requireValue(input.p_quantity == null, "Update quantities by item");
    if (input.p_items !== undefined) {
      const [lines] = await db.execute(
        "SELECT * FROM purchase_order_items WHERE purchase_order_id=? FOR UPDATE",
        [po.id],
      );
      requireValue(
        Array.isArray(input.p_items) &&
          input.p_items.length === lines.length &&
          new Set(input.p_items.map((i) => i.item_id)).size === lines.length,
        "Provide each existing order item once",
      );
      for (const item of input.p_items) {
        const line = lines.find((l) => l.id === item.item_id);
        requireValue(
          line &&
            !line.received_qty &&
            (!item.raw_material_id || item.raw_material_id === line.raw_material_id),
          "Invalid order item",
        );
        await db.execute("UPDATE purchase_order_items SET quantity=? WHERE id=?", [
          quantity(item.quantity),
          line.id,
        ]);
        if (line.purchase_request_id) qty = item.quantity;
      }
    }
  }
  const total = po.raw_material_id
    ? money(Math.round(cents(po.unit_price, true) * qty * (1 + Number(po.tax_percent) / 100)))
    : po.total_amount;
  await db.execute(
    "UPDATE purchase_orders SET supplier_id=?,expected_delivery_date=?,notes=?,quantity=?,total_amount=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [supplierId, delivery, notes, qty, total, po.id],
  );
  await reconcileRequest(db, branch, po.purchase_request_id);
  await audit(db, user, "PURCHASE_ORDER_EDITED", po.id, {
    po_id: po.id,
    request_id: po.purchase_request_id,
    old_quantity: po.quantity,
    quantity: qty,
    supplier_id: supplierId,
    items: input.p_items,
  });
  return { success: true, po_id: po.id };
}

export async function orderStatus(db, user, input, cancel = false) {
  const branch = branchFor(user, buyers, input.p_branch_id);
  const po = await lockOrder(db, branch, input.p_po_id);
  const status = cancel ? "cancelled" : input.p_new_status;
  if (status === po.status)
    return { success: true, status, already_cancelled: status === "cancelled", po_id: po.id };
  const allowed = {
    draft: ["ordered", "sent", "cancelled"],
    ordered: ["cancelled"],
    sent: ["ordered", "confirmed", "cancelled"],
    proforma_uploaded: ["confirmed", "cancelled"],
    confirmed: ["cancelled"],
    partially_received: ["cancelled"],
  };
  requireValue(allowed[po.status]?.includes(status), "Invalid order status transition");
  requireValue(
    po.raw_material_id ||
      (status === "cancelled" && po.status === "draft") ||
      (status === "confirmed" && po.status === "proforma_uploaded"),
    "Use the item receipt workflow",
  );
  if (status === "cancelled") {
    requireValue(
      !Number(po.payment_amount) &&
        !["submitted", "approved", "completed"].includes(po.payment_status),
      "Resolve outstanding payments before cancellation",
    );
    const [drafts] = await db.execute(
      "SELECT id FROM raw_material_receipts WHERE purchase_order_id=? AND branch_id=? AND status='draft' FOR UPDATE",
      [po.id, branch],
    );
    await db.execute(
      "UPDATE raw_material_receipts SET status='cancelled' WHERE purchase_order_id=? AND branch_id=? AND status='draft'",
      [po.id, branch],
    );
    for (const draft of drafts)
      await audit(db, user, "RECEIPT_CANCELLED", draft.id, {
        po_id: po.id,
        request_id: po.purchase_request_id,
      });
  }
  await db.execute("UPDATE purchase_orders SET status=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?", [
    status,
    po.id,
  ]);
  await reconcileRequest(db, branch, po.purchase_request_id);
  await audit(
    db,
    user,
    status === "cancelled" ? "PURCHASE_ORDER_CANCELLED" : "PURCHASE_ORDER_STATUS",
    po.id,
    { po_id: po.id, request_id: po.purchase_request_id, from: po.status, to: status },
  );
  return { success: true, po_id: po.id, status, already_cancelled: false };
}
