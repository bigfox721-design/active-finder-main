import { tables } from "./database.mjs";

export function check(condition, message = "Forbidden") {
  if (!condition) throw Object.assign(Error(message), { status: 403 });
}
export const activeBranch = (user) =>
  user.role === "manager" ? user.selected_branch_id : user.branch_id;
// Branch-scoped data is granted by role. Global directories are explicit exceptions.
const common = new Set([
  "users",
  "profiles",
  "branches",
  "user_branch_selection",
  "notifications",
  "products",
  "sub_products",
  "accessories",
  "raw_materials",
]);
const production = [
  "production_entries",
  "production_updates",
  "production_orders",
  "monthly_targets",
  "weekly_targets",
  "product_materials",
  "sub_product_materials",
  "material_consumption",
  "raw_material_stock",
  "raw_inventory",
  "inventory",
  "accessory_inventory",
  "stock_entries",
  "status_updates",
  "edit_overrides",
  "purchase_requests",
];
const quality = [
  "quality_checks",
  "finished_goods",
  "approved_stock",
  "approved_stock_summary",
  "rejected_stock",
  "rejected_stock_view",
  "rework_orders",
  "rework_orders_view",
];
const purchasing = [
  "purchase_events",
  "purchase_proformas",
  "purchase_payments",
  "raw_material_stock_summary",
  "inventory",
  "accessory_inventory",
  "stock_entries",
  "suppliers",
  "purchase_requests",
  "purchase_orders",
  "purchase_order_items",
  "purchase_order_summary",
  "purchase_bills",
  "purchase_bills_view",
  "raw_material_receipts",
  "raw_inventory",
  "raw_material_stock",
  "inventory_logs",
  "product_materials",
  "sub_product_materials",
  "monthly_targets",
  "weekly_targets",
  "production_entries",
  "material_consumption",
  "material_transfers",
];
const incoming = [
  "incoming_production_orders",
  "incoming_production_order_items",
  "incoming_production_order_documents",
  "incoming_production_order_audit",
];
const sales = [
  "customers",
  "customer_requirements",
  "customer_requirements_view",
  "customer_fulfillments",
  "customer_fulfillments_view",
  "customer_fulfillment_summary",
  "sales_entries",
  "billing_queue_view",
  "billing_blocked_view",
  "invoice_summary",
  "outbound_invoices",
  "dispatches",
  "delivery_verification_events",
  "cancellation_events",
  "stock_allocations",
  "stock_movements",
  "payment_documents",
  "processed_invoices",
  "invoice_line_items",
  "zoho_sync_queue",
  "zoho_sync_queue_view",
  "bigfox_workflow_settings",
  ...Object.keys(tables).filter((n) => n.startsWith("bigfox_sales_order")),
];
const readable = {
  user: new Set([
    ...production,
    ...incoming,
    ...quality,
    "customers",
    "material_transfers",
    "activity_logs",
    "inventory_logs",
    "raw_material_stock_summary",
  ]),
  purchase: new Set(purchasing),
  quality: new Set([
    ...quality,
    "production_entries",
    "production_updates",
    "production_orders",
    "inventory",
    "activity_logs",
  ]),
  accounts: new Set([
    ...sales,
    ...incoming,
    ...purchasing,
    "finished_goods",
    "approved_stock",
    "approved_stock_summary",
    "inventory",
    "quality_checks",
  ]),
};
const serverOnly = new Set([
  "smtp_config",
  "zoho_config",
  "system_maintenance",
  "whatsapp_logs",
  "whatsapp_queue",
  "zoho_webhook_log",
  "zoho_sync_log",
  "incoming_po_deletion_jobs",
]);
const globalTables = new Set([
  "branches",
  "suppliers",
  "raw_materials",
  "bigfox_workflow_settings",
  "users",
]);
const parents = {
  product_materials: ["product_id", "products"],
  sub_products: ["product_id", "products"],
  sub_product_materials: ["sub_product_id", "sub_products"],
  purchase_order_items: ["purchase_order_id", "purchase_orders"],
  invoice_line_items: ["processed_invoice_id", "processed_invoices"],
};
export function scope(name, user, server = false) {
  check(user && Object.hasOwn(tables, name));
  const { role } = user;
  if (["whatsapp_config","whatsapp_contacts"].includes(name))
    check(role==="manager" && activeBranch(user));
  if (serverOnly.has(name)) {
    check(
      server &&
        (role === "manager" ||
          (role === "accounts" && ["zoho_config", "zoho_sync_log","zoho_webhook_log"].includes(name))),
    );
    if (name === "smtp_config") return { user_id: user.id };
    if (name === "zoho_config") return {};
    if (name === "zoho_webhook_log") {
      check(activeBranch(user));
      return {branch_id:activeBranch(user)};
    }
    check(name === "zoho_sync_log");
  }
  check(
    role === "manager" ||
      common.has(name) ||
      readable[role]?.has(name) ||
      (server && name === "zoho_sync_log"),
  );
  if (name === "production_alert_settings" || name === "production_alert_deliveries")
    return { user_id: user.id };
  if (name === "profiles" || (name === "users" && role !== "manager")) return { id: user.id };
  if (name === "user_branch_selection") return { user_id: user.id };
  if (name === "edit_overrides" && role==="user") return {user_id:user.id,product_id:{parent:"products",branch:activeBranch(user)}};
  if (globalTables.has(name)) return {};
  const branch = activeBranch(user);
  check(branch);
  if (name==="edit_overrides") return {product_id:{parent:"products",branch}};
  if (parents[name]) {
    const [column, parent] = parents[name];
    return { [column]: { parent, branch } };
  }
  if (name === "material_transfers")
    return { source_branch_id: { either: "dest_branch_id", branch } };
  check(tables[name].columns.branch_id);
  return { branch_id: branch };
}

export const notificationTypes = {
  quality: [
    "production_completed",
    "quality_check",
    "quality_passed",
    "quality_resubmission",
    "production_batch_ready",
    "rework_completed",
    "batch_pending_reinspection",
  ],
  purchase: [
    "purchase_request",
    "purchase_approved",
    "material_transfer",
    "material_shortage",
    "stock_alert",
    "po_approved",
    "po_confirmed",
    "goods_receipt_required",
    "purchase_order",
    "proforma_invoice",
    "payment_completed",
    "purchase_bill",
    "purchase_bill_finalized",
    "goods_receipt",
  ],
  accounts: [
    "sales",
    "purchase_request",
    "quality_rejection",
    "quality_passed",
    "qa_approved_billing",
    "requirement_partially_fulfilled",
    "customer_requirement_created",
    "qa_stock_available",
    "invoice_ready",
    "billing_blocked",
    "zoho_sync_failed",
    "zoho_sync_completed",
    "purchase_order",
    "proforma_invoice",
    "payment_approved",
    "payment_rejected",
    "payment_completed",
    "purchase_bill",
    "purchase_bill_finalized",
    "goods_receipt",
  ],
  manager: [
    "production_completed",
    "quality_check",
    "quality_rejection",
    "quality_passed",
    "quality_resubmission",
    "purchase_request",
    "purchase_approved",
    "material_transfer",
    "sales",
    "stock_alert",
    "manager_exception",
    "manager_exception_approved",
    "manager_exception_rejected",
    "qa_approved_billing",
    "customer_requirement_created",
    "production_required",
    "requirement_fully_fulfilled",
    "material_shortage",
    "production_exception",
    "purchase_exception",
    "billing_exception",
    "zoho_sync_failed",
    "purchase_order",
    "proforma_invoice",
    "payment_approval",
    "payment_approved",
    "payment_rejected",
    "payment_completed",
    "purchase_bill",
    "purchase_bill_finalized",
    "goods_receipt",
  ],
  user: [
    "production_completed",
    "quality_rejection",
    "quality_passed",
    "quality_resubmission",
    "manager_exception_approved",
    "manager_exception_rejected",
    "production_required",
    "materials_available",
    "material_shortage",
    "rework_task_created",
    "qa_result_available",
  ],
};

const senders = {
  user: {
    production_completed: ["quality"],
    stock_alert: ["purchase"],
    quality_resubmission: ["quality"],
  },
  quality: {
    quality_rejection: ["manager", "user", "accounts"],
    quality_resubmission: ["quality"],
  },
  purchase: { purchase_order: ["purchase", "accounts"], purchase_request: ["purchase"] },
  accounts: {},
};
export function authorizeNotification(row, user) {
  const { type, target_role: target } = row;
  check(type !== "quality_passed" && type !== "qa_approved_billing",
    "Pass notifications are generated by completed inspections.");
  check(
    typeof type === "string" &&
      typeof target === "string" &&
      Object.hasOwn(notificationTypes, target),
  );
  check(notificationTypes[target].includes(type));
  check(
    user.role === "manager" ||
      (Object.hasOwn(senders[user.role], type) && senders[user.role][type].includes(target)),
  );
  check(typeof row.title === "string" && row.title.trim().length > 0 && row.title.length <= 250);
  check(row.message == null || (typeof row.message === "string" && row.message.length <= 8000));
  check(row.is_read === undefined || row.is_read === false);
  check(
    Object.keys(row).every((k) =>
      [
        "id",
        "branch_id",
        "type",
        "title",
        "message",
        "reference_id",
        "is_read",
        "target_role",
        "priority",
        "module",
      ].includes(k),
    ),
  );
  if (user.role !== "manager") check(!row.priority || ["INFO", "WARNING"].includes(row.priority));
}
export async function validateReferences(db, table, row, branch) {
  for (const ref of tables[table].references) {
    const key = ref.local[0];
    if (row[key] == null || !tables[ref.table]?.columns.branch_id || ref.table === "users")
      continue;
    check(branch && typeof row[key] === "string");
    const [[parent]] = await db.execute(
      "SELECT id FROM " + ref.table + " WHERE id=? AND branch_id=? FOR UPDATE",
      [row[key], branch],
    );
    check(parent, "Reference outside active branch");
  }
  if (row.sub_product_id != null) {
    const [[sub]] = await db.execute(
      "SELECT s.product_id FROM sub_products s JOIN products p ON p.id=s.product_id WHERE s.id=? AND p.branch_id=? FOR UPDATE",
      [row.sub_product_id, branch],
    );
    check(sub && (!row.product_id || sub.product_id === row.product_id));
  }
}

// The importer loads tables out of dependency order. Recheck every branch
// relationship before committing the snapshot, including indirect item links.
export async function verifyBranchReferences(db) {
  for (const [table, definition] of Object.entries(tables)) {
    if (definition.view || !definition.columns.branch_id) continue;
    for (const { local, table: parent, remote } of definition.references) {
      if (!tables[parent]?.columns.branch_id || parent === "users" || local.includes("branch_id"))
        continue;
      const [[conflict]] = await db.query(`SELECT 1 FROM \`${table}\` c JOIN \`${parent}\` p
        ON c.\`${local[0]}\`=p.\`${remote[0]}\` WHERE c.branch_id IS NOT NULL AND p.branch_id IS NOT NULL
        AND c.branch_id<>p.branch_id LIMIT 1`);
      if (conflict) throw Error("Branch mismatch in " + table + "." + local[0]);
    }
    if (definition.columns.sub_product_id) {
      const [[conflict]] =
        await db.query(`SELECT 1 FROM \`${table}\` c JOIN sub_products s ON s.id=c.sub_product_id
        JOIN products p ON p.id=s.product_id WHERE (p.branch_id IS NOT NULL AND c.branch_id IS NOT NULL
        AND c.branch_id<>p.branch_id) OR (c.product_id IS NOT NULL AND c.product_id<>p.id) LIMIT 1`);
      if (conflict) throw Error("Sub-product mismatch in " + table);
    }
  }
}
