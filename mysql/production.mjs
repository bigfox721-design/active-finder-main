import { randomUUID } from "node:crypto";
import { moveStock } from "./raw-stock.mjs";

export async function completeProduction(db, user, entryId, patch) {
  const branch = user.role === "manager" ? user.selected_branch_id : user.branch_id;
  const [[entry]] = await db.execute(
    "SELECT * FROM production_entries WHERE id=? AND branch_id=? FOR UPDATE",
    [entryId, branch],
  );
  if (!entry || entry.locked) throw Error("Entry unavailable or locked");
  const delta = patch.completed_qty - entry.completed_qty;
  if (!Number.isSafeInteger(patch.completed_qty) || delta < 0)
    throw Error("Use the production correction process");
  if (!delta) return;
  if (entry.quality_check_id || ["qc_passed", "qc_rejected", "in_stock"].includes(entry.status))
    throw Error("Reviewed production cannot be reposted");
  const [materials] = await db.execute(
    `SELECT raw_material_id,SUM(quantity) * ? AS required_qty FROM (
       SELECT raw_material_id,quantity FROM product_materials WHERE product_id=?
       UNION ALL SELECT raw_material_id,quantity FROM sub_product_materials WHERE sub_product_id=?
     ) bom GROUP BY raw_material_id ORDER BY raw_material_id`,
    [delta, entry.product_id, entry.product_id],
  );
  for (const material of materials) {
    await moveStock(
      db,
      user,
      branch,
      material.raw_material_id,
      "-" + material.required_qty,
      "PRODUCTION_CONSUMPTION",
      entryId,
      { product_id: entry.product_id, notes: "Raw materials consumed for completed production" },
    );
  }
  await db.execute(
    `INSERT INTO inventory (id,branch_id,product_id,quantity,updated_by) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE quantity=quantity+VALUES(quantity),updated_at=UTC_TIMESTAMP(),updated_by=VALUES(updated_by)`,
    [randomUUID(), branch, entry.product_id, delta, user.id],
  );
  const [[stock]] = await db.execute(
    "SELECT quantity FROM inventory WHERE branch_id=? AND product_id=?",
    [branch, entry.product_id],
  );
  await db.execute(
    `INSERT INTO inventory_logs (id,branch_id,product_id,change_type,quantity_change,previous_stock,new_stock,reference_id,created_by,notes)
    VALUES (?,?,?,'production',?,?,?,?,?,'Production update')`,
    [
      randomUUID(),
      branch,
      entry.product_id,
      delta,
      stock.quantity - delta,
      stock.quantity,
      entryId,
      user.id,
    ],
  );
  patch.status = "qc_pending";
  patch.stock_updated_at = new Date().toISOString();
}
