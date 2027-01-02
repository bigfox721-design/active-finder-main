import { randomUUID } from "node:crypto";
import { check } from "./permissions.mjs";
import { audit, branchFor, quantity, requireValue, text } from "./purchase-common.mjs";

export async function moveStock(db, user, branch, material, delta, change, reference, links = {}) {
  requireValue(Number.isFinite(Number(delta)) && Number(delta) !== 0, "Invalid stock movement");
  const [[item]] = await db.execute("SELECT id FROM raw_materials WHERE id=?", [material]);
  requireValue(item, "Material not found");
  // The canonical row is always locked before updating the legacy balance.
  await db.execute(
    `INSERT INTO raw_material_stock (branch_id,raw_material_id,quantity)
    VALUES (?,?,COALESCE((SELECT quantity FROM raw_inventory WHERE branch_id=? AND raw_material_id=?),0))
    ON DUPLICATE KEY UPDATE quantity=quantity`,
    [branch, material, branch, material],
  );
  const [[before]] = await db.execute(
    "SELECT quantity FROM raw_material_stock WHERE branch_id=? AND raw_material_id=? FOR UPDATE",
    [branch, material],
  );
  const [changed] = await db.execute(
    `UPDATE raw_material_stock SET quantity=quantity+CAST(? AS DECIMAL(65,30)),updated_at=UTC_TIMESTAMP(6)
    WHERE branch_id=? AND raw_material_id=? AND quantity+CAST(? AS DECIMAL(65,30))>=0`,
    [String(delta), branch, material, String(delta)],
  );
  requireValue(changed.affectedRows === 1, "Insufficient stock for this movement");
  const [[after]] = await db.execute(
    "SELECT quantity FROM raw_material_stock WHERE branch_id=? AND raw_material_id=?",
    [branch, material],
  );
  await db.execute(
    `INSERT INTO raw_inventory (branch_id,raw_material_id,quantity) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE quantity=VALUES(quantity),updated_at=UTC_TIMESTAMP(6)`,
    [branch, material, after.quantity],
  );
  const id = randomUUID();
  await db.execute(
    `INSERT INTO inventory_logs (id,branch_id,raw_material_id,product_id,change_type,quantity_change,previous_stock,new_stock,
    reference_id,reference_type,notes,created_by,purchase_order_id,purchase_bill_id,purchase_receipt_id,purchase_order_item_id,purchase_line_received)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      branch,
      material,
      links.product_id ?? null,
      change,
      String(delta),
      before.quantity,
      after.quantity,
      reference,
      links.reference_type ?? change,
      links.notes ?? null,
      user.id,
      links.po_id ?? null,
      links.bill_id ?? null,
      links.receipt_id ?? null,
      links.item_id ?? null,
      links.progress ?? null,
    ],
  );
  return {
    ledger_id: id,
    stock_before: Number(before.quantity),
    stock_after: Number(after.quantity),
    before: before.quantity,
    after: after.quantity,
  };
}

export async function adjustStock(db, user, input, subtract) {
  const branch = branchFor(user, ["manager"], input.p_branch_id);
  const qty = String(input.p_quantity);
  requireValue(
    /^\d{1,12}(\.\d{1,8})?$/.test(qty) && Number(qty) > 0,
    "Enter a positive stock quantity",
  );
  const id = randomUUID();
  const result = await moveStock(
    db,
    user,
    branch,
    input.p_raw_material_id,
    subtract ? "-" + qty : qty,
    "manual",
    id,
    { notes: text(input.p_notes) },
  );
  await audit(db, user, subtract ? "STOCK_DEDUCTED" : "STOCK_ADDED", id, {
    material: input.p_raw_material_id,
    quantity: qty,
    ...result,
  });
  return { success: true, remaining: result.stock_after, ...result };
}

export async function transfer(db, user, input, action) {
  const branch = branchFor(user, ["manager", "user", "purchase"]);
  if (action === "create_material_request" || action === "send_raw_material") {
    const send = action === "send_raw_material";
    const source = send ? input.p_source_branch_id : input.p_requested_from_branch_id;
    const dest = send ? input.p_dest_branch_id : input.p_requesting_branch_id;
    check((send ? source : dest) === branch && source !== dest, "Invalid transfer branches");
    const [[other]] = await db.execute("SELECT id FROM branches WHERE id=?", [
      send ? dest : source,
    ]);
    const [[material]] = await db.execute("SELECT id,name FROM raw_materials WHERE id=?", [
      input.p_raw_material_id,
    ]);
    requireValue(other && material, "Unknown material or branch");
    const id = randomUUID(),
      qty = quantity(input.p_quantity);
    await db.execute(
      "INSERT INTO material_transfers (id,source_branch_id,dest_branch_id,raw_material_id,product_name,quantity,status,notes,requested_by,source_debited) VALUES (?,?,?,?,?,?,?,?,?,?)",
      [
        id,
        source,
        dest,
        material.id,
        material.name,
        qty,
        send ? "in_transit" : "requested",
        text(input.p_notes),
        user.id,
        send,
      ],
    );
    if (send)
      await moveStock(db, user, source, material.id, -qty, "transfer", id, {
        reference_type: "TRANSFER_SEND",
      });
    await audit(db, user, send ? "MATERIAL_SENT" : "MATERIAL_REQUESTED", id, {
      source,
      dest,
      quantity: qty,
      material: material.id,
    });
    return { success: true, transfer_id: id, request_id: id };
  }
  const [[row]] = await db.execute(
    "SELECT * FROM material_transfers WHERE id=? AND (source_branch_id=? OR dest_branch_id=?) FOR UPDATE",
    [input.p_transfer_id, branch, branch],
  );
  check(
    row && row.raw_material_id && row.dest_branch_id !== row.source_branch_id,
    "Transfer unavailable",
  );
  const {
    id,
    raw_material_id: material,
    source_branch_id: source,
    dest_branch_id: dest,
    quantity: qty,
    status,
  } = row;
  requireValue(qty > 0, "Invalid transfer quantity");
  let movement, next;
  if (action === "fulfill_material_request") {
    check(source === branch);
    requireValue(status === "requested", "Only pending requests can be sent");
    movement = await moveStock(db, user, source, material, -qty, "transfer", id, {
      reference_type: "TRANSFER_SEND",
    });
    next = "in_transit";
  } else if (action === "receive_raw_material") {
    check(dest === branch);
    requireValue(status === "in_transit", "Only in-transit transfers can be received");
    // Pre-migration in-transit rows did not debit the sending branch.
    if (!row.source_debited)
      await moveStock(db, user, source, material, -qty, "transfer", id, {
        reference_type: "TRANSFER_LEGACY_SEND",
      });
    movement = await moveStock(db, user, dest, material, qty, "transfer", id, {
      reference_type: "TRANSFER_RECEIVE",
    });
    next = "completed";
  } else {
    requireValue(["requested", "in_transit"].includes(status), "Transfer cannot be cancelled");
    if (status === "in_transit" && row.source_debited)
      movement = await moveStock(db, user, source, material, qty, "transfer", id, {
        reference_type: "TRANSFER_REVERSAL",
      });
    next = "cancelled";
  }
  await db.execute(
    `UPDATE material_transfers SET status=?,source_debited=?,updated_at=UTC_TIMESTAMP(6),
    received_at=IF(?='completed',UTC_TIMESTAMP(6),NULL),received_by=IF(?='completed',?,NULL),completed_by=IF(?='completed',?,NULL) WHERE id=?`,
    [next, next !== "cancelled", next, next, user.id, next, user.id, id],
  );
  await audit(db, user, "MATERIAL_" + next.toUpperCase(), id, {
    source,
    dest,
    quantity: qty,
    material,
    previous_status: status,
  });
  return {
    success: true,
    transfer_id: id,
    status: next,
    previous_stock: movement?.stock_before,
    new_stock: movement?.stock_after,
  };
}

export async function materialIssue(db, user, input, action) {
  const branch = branchFor(user, ["manager", "user"]);
  const [[order]] = await db.execute(
    "SELECT * FROM production_orders WHERE id=? AND branch_id=? FOR UPDATE",
    [input.p_order_id, branch],
  );
  check(order, "Production order unavailable");
  const [[product]] = await db.execute("SELECT id FROM products WHERE id=? AND branch_id=?", [
    order.product_id,
    branch,
  ]);
  check(product);
  if (order.sub_product_id) {
    const [[sub]] = await db.execute("SELECT id FROM sub_products WHERE product_id=? AND id=?", [
      order.product_id,
      order.sub_product_id,
    ]);
    check(sub);
  }
  const [issued] = await db.execute(
    "SELECT * FROM material_consumption WHERE production_order_id=? AND branch_id=? AND cancelled_at IS NULL ORDER BY raw_material_id FOR UPDATE",
    [order.id, branch],
  );
  if (action === "cancel_material_issue") {
    requireValue(
      order.status === "material_issued" && order.production_status === "planned" && issued.length,
      "Materials can only be returned before production starts",
    );
    for (const row of issued) {
      await moveStock(
        db,
        user,
        branch,
        row.raw_material_id,
        row.quantity,
        "MATERIAL_ISSUE_REVERSAL",
        row.reference_number + "-REVERSE",
        { product_id: order.product_id, notes: text(input.p_reason) },
      );
      await db.execute(
        "UPDATE material_consumption SET cancelled_at=UTC_TIMESTAMP(6),cancelled_by=?,cancel_reason=? WHERE id=?",
        [user.id, text(input.p_reason), row.id],
      );
    }
    await db.execute(
      "UPDATE production_orders SET status='pending',material_status='not_issued',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [order.id],
    );
    await audit(db, user, "MATERIAL_ISSUE_CANCELLED", order.id, {
      reason: text(input.p_reason),
      reference: issued[0].reference_number,
    });
    return {
      success: true,
      order_id: order.id,
      status: "pending",
      material_status: "not_issued",
      materials_reversed: issued.length,
      reference_number: issued[0].reference_number,
    };
  }
  const [bom] = await db.execute(
    `SELECT b.raw_material_id,m.name,m.unit,SUM(b.quantity) per_unit,SUM(b.quantity)*? required_qty
    FROM (SELECT raw_material_id,quantity FROM product_materials WHERE product_id=?
    UNION ALL SELECT raw_material_id,quantity FROM sub_product_materials WHERE sub_product_id=?) b
    JOIN raw_materials m ON m.id=b.raw_material_id GROUP BY b.raw_material_id,m.name,m.unit ORDER BY b.raw_material_id`,
    [order.quantity, order.product_id, order.sub_product_id],
  );
  const materials = [];
  for (const item of bom) {
    const [[row]] = await db.execute(
      "SELECT quantity FROM raw_material_stock WHERE branch_id=? AND raw_material_id=? FOR UPDATE",
      [branch, item.raw_material_id],
    );
    const available = Number(row?.quantity ?? 0),
      required = Number(item.required_qty);
    materials.push({
      ...item,
      per_unit: Number(item.per_unit),
      required,
      available,
      shortage: Math.max(0, required - available),
      status: available < required ? "shortage" : "available",
    });
  }
  const shortage = materials.some((m) => m.status === "shortage");
  if (action === "get_material_requirements")
    return { order_id: order.id, material_status: shortage ? "shortage" : "available", materials };
  requireValue(
    order.status === "pending" && order.production_status === "planned" && !issued.length,
    "Materials already issued or production has started",
  );
  requireValue(
    materials.length && !shortage,
    "Insufficient raw materials or missing bill of materials",
  );
  const ref = "MI-" + randomUUID();
  for (const item of materials) {
    const move = await moveStock(
      db,
      user,
      branch,
      item.raw_material_id,
      "-" + item.required_qty,
      "PRODUCTION_CONSUMPTION",
      ref,
      { product_id: order.product_id, notes: text(input.p_notes) },
    );
    await db.execute(
      `INSERT INTO material_consumption (branch_id,production_order_id,raw_material_id,quantity,unit,consumed_by,product_id,sub_product_id,previous_stock,new_stock,reference_number)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        branch,
        order.id,
        item.raw_material_id,
        item.required_qty,
        item.unit,
        user.id,
        order.product_id,
        order.sub_product_id,
        move.before,
        move.after,
        ref,
      ],
    );
  }
  await db.execute(
    "UPDATE production_orders SET status='material_issued',material_status='fully_issued',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [order.id],
  );
  await audit(db, user, "MATERIAL_ISSUE_CONFIRMED", order.id, { reference: ref, materials });
  return {
    success: true,
    order_id: order.id,
    reference_number: ref,
    materials_issued: materials.length,
    material_status: "fully_issued",
    status: "material_issued",
  };
}
