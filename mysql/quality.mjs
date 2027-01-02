import { randomUUID } from "node:crypto";
import { check } from "./permissions.mjs";
import { branchFor, quantity, requireValue, text } from "./purchase-common.mjs";
import { logProduction, notifyProduction } from "./production-workflow.mjs";
import { checkQcPhotos } from "./qc-photos.mjs";

const roles = ["quality", "manager"];
const photoFields = ["photo_before", "photo_after", "photo_rejection"];
const inspectionFields = new Set(["branch_id", "product_id", "production_entry_id", "total_produced",
  "passed_qty", "rejected_qty", "delivered_qty", "rejection_reason", "quality_notes", "checked_by",
  "checked_at", ...photoFields]);

export async function validateResubmission(db, user, id) {
  const branch = branchFor(user, ["manager", "user"]);
  const [[row]] = await db.execute(
    `SELECT q.id FROM quality_checks q JOIN production_entries e
     ON e.id=q.production_entry_id AND e.branch_id=q.branch_id AND e.quality_check_id=q.id
     WHERE q.id=? AND q.branch_id=? AND q.rejected_qty>0 FOR UPDATE`, [id, branch],
  );
  check(row, "No rejected inspection for this branch");
  const [[existing]] = await db.execute(
    "SELECT id FROM notifications WHERE type='quality_resubmission' AND branch_id=? AND reference_id=? LIMIT 1",
    [branch, id],
  );
  requireValue(!existing, "Already submitted for reinspection");
}

export async function recordInspection(db, user, row) {
  const branch = branchFor(user, roles, row.branch_id);
  check(Object.keys(row).every(key => inspectionFields.has(key)) &&
    (row.checked_by == null || row.checked_by === user.id));
  const [[entry]] = await db.execute(
    "SELECT * FROM production_entries WHERE id=? AND branch_id=? FOR UPDATE",
    [row.production_entry_id, branch],
  );
  check(entry && entry.product_id === row.product_id, "Production entry unavailable for this product");
  const total = quantity(row.total_produced);
  const passed = row.passed_qty, rejected = row.rejected_qty, delivered = row.delivered_qty ?? 0;
  requireValue([passed, rejected, delivered].every(n => Number.isSafeInteger(n) && n >= 0) &&
    passed + rejected === total && delivered <= passed && total <= entry.completed_qty &&
    row.checked_at === entry.entry_date, "Inspection quantities or date do not match production");
  const reason = text(row.rejection_reason);
  requireValue(!rejected || reason, "A rejection reason is required");
  const photos = photoFields.map(field => row[field] ?? []);
  requireValue(photos.every(list => Array.isArray(list) && list.length <= 20) &&
    photos[0].length && photos[1].length && (!rejected || photos[2].length), "Required inspection photos are missing");
  await checkQcPhotos(db, user, branch, photos.flat());
  const [[previous]] = await db.execute(
    "SELECT * FROM quality_checks WHERE production_entry_id=? AND branch_id=? ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE",
    [entry.id, branch],
  );
  if (previous) {
    const [[resubmission]] = await db.execute(
      "SELECT id FROM notifications WHERE branch_id=? AND type='quality_resubmission' AND reference_id=? LIMIT 1",
      [branch, previous.id],
    );
    requireValue(previous.rejected_qty > 0 && resubmission, "This entry has already been inspected");
  }
  const id = randomUUID();
  await db.execute(
    `INSERT INTO quality_checks (id,branch_id,product_id,production_entry_id,total_produced,passed_qty,
      rejected_qty,delivered_qty,rejection_reason,quality_notes,checked_by,checked_at,photo_before,photo_after,photo_rejection)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, branch, entry.product_id, entry.id, total, passed, rejected, delivered, reason,
      text(row.quality_notes, 4000), user.id, entry.entry_date, ...photos.map(list => JSON.stringify(list))],
  );
  await db.execute("UPDATE production_entries SET quality_check_id=?,status=?,updated_at=UTC_TIMESTAMP(6) WHERE id=?",
    [id, rejected ? "qc_rejected" : "qc_passed", entry.id]);
  await logProduction(db, user, branch, "quality_check_recorded", entry.product_id, id,
    { quality_check_id: id, production_entry_id: entry.id, passed_qty: passed, rejected_qty: rejected });
  await notifyProduction(db, branch, rejected ? "quality_rejection" : "quality_passed", id,
    ["manager", "user", "accounts"],
    passed + " passed, " + rejected + " rejected" + (reason ? " · " + reason : ""));
  return id;
}

export async function deleteInspection(db, user, id) {
  const branch = branchFor(user, roles);
  const [[row]] = await db.execute(
    "SELECT * FROM quality_checks WHERE id=? AND branch_id=? FOR UPDATE", [id, branch],
  );
  check(row && (user.role === "manager" || row.checked_by === user.id));
  const [[decision]] = await db.execute("SELECT id FROM activity_logs WHERE id=?", [id]);
  requireValue(!decision && !row.delivered_qty, "A reviewed or delivered inspection cannot be deleted");
  const [[entry]] = await db.execute(
    "SELECT quality_check_id FROM production_entries WHERE id=? AND branch_id=? FOR UPDATE",
    [row.production_entry_id, branch],
  );
  requireValue(entry?.quality_check_id === id, "Only the current inspection can be removed");
  const [[previous]] = await db.execute(
    "SELECT id,rejected_qty FROM quality_checks WHERE production_entry_id=? AND branch_id=? AND id<>? ORDER BY created_at DESC,id DESC LIMIT 1",
    [row.production_entry_id, branch, id],
  );
  await db.execute("UPDATE production_entries SET quality_check_id=?,status=? WHERE id=?",
    [previous?.id ?? null, previous ? (previous.rejected_qty ? "qc_rejected" : "qc_passed") : "qc_pending", row.production_entry_id]);
  await db.execute("DELETE FROM quality_checks WHERE id=? AND branch_id=?", [id, branch]);
  await db.execute("UPDATE notifications SET is_read=1 WHERE branch_id=? AND reference_id=? AND type IN ('quality_rejection','quality_passed','quality_resubmission')", [branch, id]);
  await logProduction(db, user, branch, "quality_check_deleted", row.product_id, id, { production_entry_id: row.production_entry_id });
  return [{ id }];
}

