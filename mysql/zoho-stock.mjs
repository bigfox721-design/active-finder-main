import { randomUUID } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";
import { logProduction } from "./production-workflow.mjs";

async function move(db, user, branch, product, invoice, delta) {
  const [[stock]] = await db.execute(
    "SELECT * FROM inventory WHERE branch_id=? AND product_id=? FOR UPDATE",
    [branch, product],
  );
  check(stock && stock.quantity + delta >= 0, "Insufficient inventory for this invoice.");
  const next = stock.quantity + delta;
  await db.execute(
    "UPDATE inventory SET quantity=?,updated_by=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [next, user.id, stock.id],
  );
  await db.execute(
    `INSERT INTO inventory_logs(branch_id,product_id,product_name,change_type,quantity_change,previous_stock,new_stock,reference_id,reference_type,created_by)
 VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [
      branch,
      product,
      stock.product_name,
      delta > 0 ? "RETURN" : "sale",
      delta,
      stock.quantity,
      next,
      "zoho-" + invoice,
      "zoho_invoice",
      user.id,
    ],
  );
  return stock.quantity;
}

export async function zohoStock(db, user, name, input, server) {
  const branch = activeBranch(user);
  check(server && branch && ["manager", "accounts"].includes(user.role));
  const voiding = name === "void_zoho_stock_invoice";
  const invoice = input.invoice_id;
  check(typeof invoice === "string" && /^[a-zA-Z0-9_-]{1,255}$/.test(invoice));
  const [[linked]]=await db.execute("SELECT id FROM zoho_webhook_log WHERE zoho_invoice_id=? UNION ALL SELECT id FROM sales_entries WHERE zoho_invoice_id=? LIMIT 1",[invoice,invoice]);
  check(!linked,"Invoice is already handled by a different Zoho workflow.");
  const [[old]] = await db.execute(
    "SELECT * FROM processed_invoices WHERE invoice_id=? FOR UPDATE",
    [invoice],
  );
  check(
    !old || old.branch_id === branch,
    "Invoice belongs to another branch or requires reconciliation.",
  );
  if (voiding) check(old, "Invoice not found.");
  if (old?.status === "voided") {
    check(voiding, "Voided invoices cannot be synced again.");
    return { success: true, itemsRestored: 0 };
  }
  const id = old?.id ?? randomUUID();
  const [previous] = await db.execute(
    "SELECT * FROM invoice_line_items WHERE processed_invoice_id=? AND status='processed' FOR UPDATE",
    [id],
  );
  const [ledger] = await db.execute(
    "SELECT product_id,SUM(quantity_change) net FROM inventory_logs WHERE branch_id=? AND reference_id=? GROUP BY product_id",
    [branch, "zoho-" + invoice],
  );
  const totals = new Map(ledger.map((row) => [row.product_id, Number(row.net)]));
  for (const item of previous) {
    check(
      item.product_id &&
        item.quantity > 0 &&
        item.previous_stock - item.new_stock === item.quantity,
      "Review historical invoice stock before reversal.",
    );
    totals.set(item.product_id, (totals.get(item.product_id) ?? 0) + item.quantity);
  }
  check(
    [...totals.values()].every((n) => n === 0),
    "Invoice and stock history disagree.",
  );
  if (voiding) {
    for (const item of previous)
      await move(db, user, branch, item.product_id, invoice, item.quantity);
    await db.execute(
      "UPDATE processed_invoices SET status='voided',updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [id],
    );
    await logProduction(db, user, branch, "ZOHO_INVOICE_VOIDED", null, id, {
      invoice_id: invoice,
      items: previous.length,
    });
    return { success: true, itemsRestored: previous.length };
  }
  const number = input.invoice_number;
  check(
    typeof number === "string" &&
      number.trim() &&
      number.length <= 255 &&
      Array.isArray(input.items) &&
      input.items.length <= 500,
  );
  const items = [];
  for (const item of input.items) {
    check(
      Number.isInteger(item.quantity) &&
        item.quantity > 0 &&
        item.quantity <= 2147483647 &&
        typeof item.name === "string" &&
        item.name.trim(),
      "Invalid Zoho invoice line.",
    );
    const [products] = await db.execute(
      `SELECT id FROM products WHERE branch_id=? AND active AND
 (zoho_item_id=? OR LOWER(sku)=LOWER(?) OR LOWER(name)=LOWER(?))`,
      [branch, item.item_id ?? null, item.sku ?? null, item.name],
    );
    check(products.length === 1, "Missing or ambiguous product mapping.");
    const product = products[0].id;
    const [[sale]] = await db.execute(
      `SELECT id FROM bigfox_sales_order_invoices WHERE product_id=? AND LOWER(TRIM(invoice_number))=LOWER(TRIM(?)) AND branch_id=?
 UNION ALL SELECT id FROM bigfox_sales_order_invoice_links WHERE LOWER(TRIM(invoice_number))=LOWER(TRIM(?)) AND branch_id=? LIMIT 1`,
      [product, number, branch, number, branch],
    );
    check(!sale, "Invoice is already linked to a sales order.");
    items.push({ ...item, product });
  }
  if (
    old &&
    old.invoice_number === number &&
    old.status === "success" &&
    previous.length === items.length
  ) {
    const signature = (rows) =>
      rows
        .map((row) =>
          JSON.stringify([
            row.product_id ?? row.product,
            row.quantity,
            row.item_name ?? row.name,
            Number(row.rate),
          ]),
        )
        .sort()
        .join("\n");
    if (signature(previous) === signature(items))
      return { success: true, processed: 0, unchanged: true };
  }
  for (const item of previous)
    await move(db, user, branch, item.product_id, invoice, item.quantity);
  if (old) await db.execute("DELETE FROM invoice_line_items WHERE processed_invoice_id=?", [id]);
  const fields = [
    number,
    input.invoice_date ?? null,
    input.customer_name ?? null,
    input.total ?? null,
    user.id,
    items.length ? "success" : "skipped",
  ];
  if (old)
    await db.execute(
      "UPDATE processed_invoices SET invoice_number=?,invoice_date=?,customer_name=?,total_amount=?,synced_by=?,status=?,error_message=NULL,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
      [...fields, id],
    );
  else
    await db.execute(
      "INSERT INTO processed_invoices(id,invoice_id,branch_id,invoice_number,invoice_date,customer_name,total_amount,synced_by,status) VALUES(?,?,?,?,?,?,?,?,?)",
      [id, invoice, branch, ...fields],
    );
  for (const item of items) {
    const before = await move(db, user, branch, item.product, invoice, -item.quantity);
    await db.execute(
      `INSERT INTO invoice_line_items(processed_invoice_id,product_id,item_name,zoho_item_id,sku,quantity,rate,previous_stock,new_stock)
 VALUES(?,?,?,?,?,?,?,?,?)`,
      [
        id,
        item.product,
        item.name,
        item.item_id ?? null,
        item.sku ?? null,
        item.quantity,
        item.rate ?? null,
        before,
        before - item.quantity,
      ],
    );
    await db.execute("UPDATE products SET zoho_last_synced_at=UTC_TIMESTAMP(6) WHERE id=?", [
      item.product,
    ]);
  }
  await logProduction(db, user, branch, "ZOHO_INVOICE_SYNCED", null, id, {
    invoice_id: invoice,
    items: items.length,
  });
  return { success: true, processed: items.length };
}
