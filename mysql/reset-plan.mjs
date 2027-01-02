export const resetTables = [
  "notifications",
  "activity_logs",
  "status_updates",
  "edit_overrides",
  "whatsapp_logs",
  "whatsapp_queue",
  "zoho_webhook_log",
  "zoho_sync_queue",
  "zoho_sync_log",
  "invoice_line_items",
  "processed_invoices",
  "stock_override_requests",
  "incoming_production_order_audit",
  "incoming_production_order_documents",
  "incoming_production_order_items",
  "incoming_production_orders",
  "incoming_po_deletion_jobs",
  "bigfox_sales_order_audit_events",
  "bigfox_sales_order_stock_movements",
  "bigfox_sales_order_invoice_receipts",
  "bigfox_sales_order_invoice_documents",
  "bigfox_sales_order_invoices",
  "bigfox_sales_order_invoice_links",
  "bigfox_sales_order_documents",
  "bigfox_sales_order_lines",
  "bigfox_sales_orders",
  "stock_movements",
  "delivery_verification_events",
  "payment_documents",
  "cancellation_events",
  "stock_allocations",
  "dispatches",
  "rework_orders",
  "material_consumption",
  "customer_fulfillments",
  "production_updates",
  "sales_entries",
  "rejected_stock",
  "approved_stock",
  "finished_goods",
  "production_orders",
  "production_entries",
  "quality_checks",
  "daily_inventory_snapshot",
  "inventory_logs",
  "material_transfers",
  "raw_material_receipts",
  "purchase_bills",
  "purchase_order_items",
  "purchase_proformas",
  "purchase_payments",
  "purchase_events",
  "purchase_operations",
  "purchase_orders",
  "purchase_requests",
  "raw_material_stock",
  "raw_inventory",
  "inventory",
  "accessory_inventory",
  "stock_entries",
  "weekly_targets",
  "monthly_targets",
  "customer_requirements",
  "sub_product_materials",
  "product_materials",
  "sub_products",
  "products",
  "raw_materials",
  "accessories",
  "customers",
  "suppliers",
  "process_tracking",
];
export const protectedTables = [
  "app_accounts",
  "app_auth_limits",
  "app_sessions",
  "app_incoming_pdf_tickets",
  "app_password_resets",
  "bigfox_workflow_settings",
  "branches",
  "inventory_monthly",
  "production_alert_deliveries",
  "production_alert_settings",
  "profiles",
  "smtp_config",
  "system_maintenance",
  "user_branch_selection",
  "users",
  "whatsapp_config",
  "whatsapp_contacts",
  "zoho_config",
  "purchase_sequences",
];

import { digest } from "./database.mjs";
import { check } from "./permissions.mjs";

const known = new Set([
  "incoming-production-orders",
  "bigfox-sales-orders",
  "supplier-invoices",
  "proforma-invoices",
  "qc-photos",
]);
const key = (bucket, path) => JSON.stringify([bucket, path]);
const hash = (value) => digest(JSON.stringify(value)).toString("hex");
const rows = async (db, sql) => (await db.query(sql))[0];

function objectPath(value, bucket) {
  if (typeof value !== "string") return "";
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    const prefix = "/storage/v1/object/";
    const variants = bucket === "qc-photos" ? ["public"] : ["public", "sign"];
    for (const variant of variants) {
      const base = prefix + variant + "/" + bucket + "/";
      if (url.pathname.startsWith(base)) return decodeURIComponent(url.pathname.slice(base.length));
    }
  } catch {
    return "";
  }
  return "";
}

export async function attachments(db) {
  const files = await rows(
    db,
    "SELECT bucket,path,SHA2(content,256) AS sha FROM app_files ORDER BY bucket,path",
  );
  const targets = new Set(),
    protectedPaths = new Set();
  const add = (bucket, path) => {
    if (
      known.has(bucket) &&
      typeof path === "string" &&
      path &&
      !path.split("/").some((part) => !part || part === ".." || part === ".")
    ) {
      targets.add(key(bucket, path));
    }
  };
  for (const table of [
    "incoming_production_order_documents",
    "bigfox_sales_order_documents",
    "bigfox_sales_order_invoice_documents",
  ]) {
    const bucket = table.startsWith("incoming")
      ? "incoming-production-orders"
      : "bigfox-sales-orders";
    for (const row of await rows(db, "SELECT storage_bucket,storage_path FROM " + table)) {
      if (row.storage_bucket === bucket) add(bucket, row.storage_path);
    }
  }
  for (const row of await rows(db, "SELECT baseline_storage_path FROM incoming_production_orders"))
    add("incoming-production-orders", row.baseline_storage_path);
  for (const row of await rows(db, "SELECT bucket,paths FROM incoming_po_deletion_jobs")) {
    if (row.bucket !== "incoming-production-orders") continue;
    const paths = row.paths;
    for (const path of Array.isArray(paths) ? paths : [paths]) add(row.bucket, path);
  }
  for (const row of await rows(
    db,
    "SELECT original_pdf_bucket,original_pdf_path FROM bigfox_sales_orders",
  ))
    if (!row.original_pdf_bucket || row.original_pdf_bucket === "bigfox-sales-orders")
      add("bigfox-sales-orders", row.original_pdf_path);

  const photos = await rows(
    db,
    "SELECT branch_id,photo_before,photo_after,photo_rejection FROM quality_checks",
  );
  const byId = new Map();
  for (const file of files) {
    if (file.bucket !== "qc-photos") continue;
    const parts = file.path.split("/");
    if (
      parts.length !== 4 ||
      !parts.slice(0, 3).every((part) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(part))
    ) {
      protectedPaths.add(file.path);
      continue;
    }
    const id = key(parts[0], parts[2]);
    byId.set(id, byId.has(id) ? null : file.path);
  }
  for (const photo of photos) {
    for (const column of ["photo_before", "photo_after", "photo_rejection"]) {
      const values = photo[column] ?? [];
      for (const value of Array.isArray(values) ? values : [values]) {
        const path = objectPath(value, "qc-photos");
        if (/^[a-f0-9-]{36}$/i.test(path)) add("qc-photos", byId.get(key(photo.branch_id, path)));
        else if (path.startsWith(photo.branch_id + "/") && /\/.+\.\w{2,5}$/.test(path))
          add("qc-photos", path);
      }
    }
  }
  for (const [bucket, sql] of [
    [
      "supplier-invoices",
      "SELECT p.id,p.branch_id,b.invoice_document_url AS path FROM purchase_bills b JOIN purchase_orders p ON p.id=b.purchase_order_id AND p.branch_id=b.branch_id",
    ],
    [
      "proforma-invoices",
      "SELECT id,branch_id,proforma_invoice_url AS path FROM purchase_orders UNION ALL SELECT p.id,p.branch_id,f.document_path FROM purchase_proformas f JOIN purchase_orders p ON p.id=f.purchase_order_id AND p.branch_id=f.branch_id",
    ],
  ]) {
    for (const po of await rows(db, sql)) {
      const path = objectPath(po.path, bucket);
      const [prefix, order, name, extra] = path.split("/");
      if (order !== po.id || !name || extra !== undefined || /[?#]/.test(name)) continue;
      if (
        prefix === po.branch_id ||
        (prefix === bucket && (bucket === "supplier-invoices" || name.startsWith("pi-")))
      )
        add(bucket, path);
    }
  }
  for (const row of await rows(
    db,
    "SELECT avatar_url AS path FROM profiles WHERE avatar_url IS NOT NULL",
  )) {
    protectedPaths.add(row.path);
    for (const bucket of known) protectedPaths.add(objectPath(row.path, bucket));
  }
  const manifest = [],
    keep = [];
  const buckets = {};
  for (const file of files) {
    const ref = key(file.bucket, file.path);
    const count = (buckets[file.bucket] ??= { remove: 0, protected: 0, unreferenced: 0 });
    if (protectedPaths.has(file.path) || !known.has(file.bucket)) {
      keep.push(file);
      count.protected++;
    } else if (targets.has(ref)) {
      manifest.push(file);
      count.remove++;
    } else {
      keep.push(file);
      count.unreferenced++;
    }
    targets.delete(ref);
  }
  return { manifest, keep, buckets, missing: targets.size };
}

export async function preparePlan(db) {
  const schema = await rows(
    db,
    "SELECT TABLE_NAME AS name,ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'",
  );
  const expected = new Set([...resetTables, ...protectedTables, "app_files"]);
  check(
    schema.length === expected.size &&
      schema.every((t) => expected.has(t.name) && t.engine === "InnoDB"),
    "Unrecognized database schema.",
  );
  const counts = {};
  for (const table of resetTables) {
    const [[row]] = await db.query("SELECT COUNT(*) AS n FROM " + table);
    counts[table] = Number(row.n);
  }
  const protectedHashes = {};
  for (const table of protectedTables) {
    if (["system_maintenance", "app_auth_limits", "app_sessions"].includes(table)) continue;
    const data = await rows(db, "SELECT * FROM " + table);
    if (table === "inventory_monthly")
      check(!data.length, "Monthly inventory has no approved reset policy. Reset blocked.");
    if (table === "app_incoming_pdf_tickets")
      check(!data.length, "Pending upload tickets require review.");
    if (["users", "app_accounts", "branches"].includes(table))
      check(data.length, "Missing protected records.");
    protectedHashes[table] = hash(data.map((row) => JSON.stringify(row)).sort());
  }
  const { manifest, keep, buckets, missing } = await attachments(db);
  const summary = { counts, buckets, missing, files: manifest.length, retained: keep.length };
  const protectedHash = hash([protectedHashes, keep]);
  return {
    summary,
    manifest,
    protectedHash,
    fingerprint: hash([summary, manifest, protectedHash]),
  };
}

export async function applyPlan(db, plan) {
  for (const table of resetTables) {
    if (!plan.summary.counts[table]) continue;
    if (table === "incoming_production_orders" || table === "bigfox_sales_orders") {
      const refs =
        table === "incoming_production_orders"
          ? ["revision_of", "revision_source_id"]
          : ["revision_of", "root_order_id"];
      let remaining = plan.summary.counts[table];
      while (remaining) {
        if (table === "bigfox_sales_orders") {
          await db.query(
            "UPDATE bigfox_sales_orders SET root_order_id=NULL WHERE root_order_id=id",
          );
        }
        const [result] = await db.query(
          "DELETE parent FROM " +
            table +
            " parent LEFT JOIN " +
            table +
            " child ON child.id<>parent.id AND (" +
            refs.map((col) => "child." + col + "=parent.id").join(" OR ") +
            ") WHERE child.id IS NULL",
        );
        check(result.affectedRows > 0, "Circular order dependency.");
        remaining -= result.affectedRows;
      }
    } else {
      await db.query("DELETE FROM " + table);
    }
  }
  for (const file of plan.manifest) {
    try {
      const [result] = await db.execute(
        "DELETE FROM app_files WHERE BINARY bucket=? AND BINARY path=? AND SHA2(content,256)=?",
        [file.bucket, file.path, file.sha],
      );
      check(result.affectedRows === 1, "Attachment changed during cleanup.");
    } catch (error) {
      error.failedFile = { bucket: file.bucket, path: file.path };
      throw error;
    }
  }
  const verified = await preparePlan(db);
  check(
    Object.values(verified.summary.counts).every((n) => n === 0) &&
      !verified.manifest.length &&
      verified.protectedHash === plan.protectedHash,
    "Verification failed. Reset rolled back.",
  );
}
