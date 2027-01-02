import { randomUUID } from "node:crypto";
import { tables, transaction, decode, encode, identity, maintenanceActive } from "./database.mjs";
import { completeProduction } from "./production.mjs";
import { productionRpc, logProduction } from "./production-workflow.mjs";
import { deleteInspection, recordInspection, validateResubmission } from "./quality.mjs";
import { purchaseRpc } from "./purchase-rpc.mjs";
import { writeRequest } from "./purchases.mjs";
import { createIncomingPdfDraft } from "./incoming-documents.mjs";
import { incomingLifecycle, isIncomingLifecycle } from "./incoming-lifecycle.mjs";
import { planning } from "./planning.mjs";
import { salesInvoice } from "./sales-invoices.mjs";
import { salesDraft } from "./sales-drafts.mjs";
import { billing } from "./accounts-billing.mjs";
import { outbound, webhook } from "./zoho-integration.mjs";
import { zohoStock } from "./zoho-stock.mjs";

const quote = (name) => "\x60" + name + "\x60";
import {
  scope,
  activeBranch,
  check,
  notificationTypes,
  authorizeNotification,
  validateReferences,
} from "./permissions.mjs";
const writes = {
  edit_overrides: ["manager"],
  whatsapp_config: ["manager"],
  whatsapp_contacts: ["manager"],
  branches: ["manager"],
  suppliers: ["manager", "purchase"],
  products: ["manager"],
  accessories: ["manager"],
  inventory: ["manager"],
  accessory_inventory: ["manager"],
  production_entries: ["manager", "user"],
  production_updates: ["manager", "user"],
  monthly_targets: ["manager"],
  weekly_targets: ["manager"],
  customers: ["manager", "accounts"],
  profiles: ["manager", "purchase", "quality", "accounts", "user"],
  activity_logs: ["manager", "purchase", "quality", "accounts", "user"],
  notifications: ["manager", "purchase", "quality", "accounts", "user"],
  purchase_requests: ["manager", "purchase", "user"],
  raw_materials: ["manager"],
  stock_entries: ["manager"],
  production_orders: ["manager", "user"],
};
function conditions(name, params, user, server) {
  const fields = tables[name].columns;
  const parts = [],
    values = [];
  for (const [key, value] of Object.entries(scope(name, user, server))) {
    if (value?.either) {
      parts.push("(" + quote(key) + "=? OR " + quote(value.either) + "=?)");
      values.push(value.branch, value.branch);
      continue;
    }
    if (typeof value === "object") {
      const parent =
        value.parent === "sub_products"
          ? "SELECT s.id FROM sub_products s JOIN products p ON p.id=s.product_id WHERE p.branch_id=?"
          : "SELECT id FROM " + quote(value.parent) + " WHERE branch_id=?";
      parts.push(quote(key) + " IN (" + parent + ")");
      values.push(value.branch);
      continue;
    }
    parts.push(quote(key) + "=?");
    values.push(value);
  }
  if (name === "notifications") {
    const types = notificationTypes[user.role];
    parts.push(
      "(target_role IS NULL OR target_role=?) AND type IN (" + types.map(() => "?").join(",") + ")",
    );
    values.push(user.role, ...types);
  }
  const operators = {
    eq: "=",
    neq: "<>",
    lt: "<",
    lte: "<=",
    gt: ">",
    gte: ">=",
    like: "LIKE",
    ilike: "LIKE",
  };
  for (const [key, filter] of params) {
    if(name==="whatsapp_config") check(!["api_key","api_secret"].includes(key));
    if (["select", "order", "limit", "offset", "columns", "on_conflict"].includes(key)) continue;
    if (key === "or") {
      // Only the existing transfer, purchase history and activity filters are accepted.
      const clauses = filter.match(/^\((.*)\)$/)?.[1]?.split(/,(?![^()]*\))/);
      check(clauses && clauses.length <= 2);
      const choices = [];
      for (const condition of clauses) {
        const match = condition.match(/^(\w+)\.(eq|is|in)\.(.*)$/);
        check(match);
        const [, column, operator, arg] = match;
        const allowed = {
          material_transfers: ["source_branch_id", "dest_branch_id"],
          inventory_logs: ["purchase_order_id", "reference_id"],
          activity_logs: ["branch_id"],
        };
        check(allowed[name]?.includes(column));
        if (operator === "is" && arg === "null") choices.push(quote(column) + " IS NULL");
        else if (operator === "eq") {
          choices.push(quote(column) + "=?");
          values.push(arg);
        } else {
          check(operator === "in" && /^\([^()]+\)$/.test(arg));
          const ids = arg.slice(1, -1).split(",");
          choices.push(quote(column) + " IN (" + ids.map(() => "?").join(",") + ")");
          values.push(...ids);
        }
      }
      parts.push("(" + choices.join(" OR ") + ")");
      continue;
    }
    check(Object.hasOwn(fields, key), "Unsupported filter");
    const column = quote(key);
    const [op, ...rest] = filter.split(".");
    const value = rest.join(".");
    if ((op === "is" && value === "null") || (op === "not" && value === "is.null")) {
      parts.push(column + (op === "is" ? " IS NULL" : " IS NOT NULL"));
    } else if (op === "in" && /^\(.*\)$/.test(value)) {
      const items = value.slice(1, -1).split(",").filter(Boolean);
      parts.push(items.length ? column + " IN (" + items.map(() => "?").join(",") + ")" : "FALSE");
      values.push(...items);
    } else {
      check(Object.hasOwn(operators, op), "Unsupported filter");
      parts.push(column + " " + operators[op] + " ?");
      values.push(
        fields[key] === "boolean" ? Number(value === "true") : encode(fields[key], value),
      );
    }
  }
  return { where: parts.length ? " WHERE " + parts.join(" AND ") : "", values };
}
async function writeBom(db, table, user, method, params, body) {
  const branch = activeBranch(user);
  check(user.role === "manager" && branch, "Only a manager with an active branch can edit a BOM.");
  const productLevel = table === "product_materials";
  const parentKey = productLevel ? "product_id" : "sub_product_id";
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const quantity = body?.quantity;
  if (method !== "DELETE") {
    check(body && !Array.isArray(body) && Number.isFinite(quantity) && quantity > 0,
      "Enter a positive material quantity.");
  }
  let id;
  if (method === "POST") {
    check(Object.keys(body).every(key => [parentKey, "raw_material_id", "quantity"].includes(key)));
    check(uuid.test(body[parentKey]) && uuid.test(body.raw_material_id));
    const [[parent]] = await db.execute(
      productLevel
        ? "SELECT id FROM products WHERE id=? AND branch_id=? FOR UPDATE"
        : "SELECT s.id FROM sub_products s JOIN products p ON p.id=s.product_id WHERE s.id=? AND p.branch_id=? FOR UPDATE",
      [body[parentKey], branch],
    );
    check(parent, "Product unavailable in this branch.");
    const [[material]] = await db.execute("SELECT id FROM raw_materials WHERE id=? FOR UPDATE", [body.raw_material_id]);
    check(material, "Raw material unavailable.");
    id = randomUUID();
    await db.execute(
      "INSERT INTO " + quote(table) + " (id," + quote(parentKey) + ",raw_material_id,quantity) VALUES (?,?,?,?)",
      [id, body[parentKey], material.id, quantity],
    );
  } else {
    check(method === "PATCH" || method === "DELETE");
    check(params.getAll("id").length === 1 && [...params.keys()].every(key => ["id","select"].includes(key)));
    const filter = params.get("id");
    check(filter.startsWith("eq.") && uuid.test(filter.slice(3)));
    id = filter.slice(3);
    const { where, values } = conditions(table, params, user, false);
    const [[row]] = await db.execute("SELECT id FROM " + quote(table) + where + " FOR UPDATE", values);
    check(row, "BOM item unavailable in this branch.");
    if (method === "DELETE") {
      await db.execute("DELETE FROM " + quote(table) + " WHERE id=?", [id]);
      return [{ id }];
    }
    check(Object.keys(body).length === 1);
    await db.execute("UPDATE " + quote(table) + " SET quantity=? WHERE id=?", [quantity, id]);
  }
  if (!params.has("select")) return [];
  return select(db, table, new URLSearchParams({id: "eq." + id, select: params.get("select")}), user, false);
}

async function select(db, name, params, user, server, depth = 0) {
  check(depth <= 3);
  const { where, values } = conditions(name, params, user, server);
  const { columns, references } = tables[name];
  if(name==="whatsapp_config") check(!/api_key|api_secret/i.test(params.get("order")??""));
  const order = params
    .get("order")
    ?.split(",")
    .map((item) => {
      const [key, dir] = item.split(".");
      check(Object.hasOwn(columns, key));
      return quote(key) + (dir === "desc" ? " DESC" : " ASC");
    });
  const limit = Number(params.get("limit") ?? 1000),
    offset = Number(params.get("offset") ?? 0);
  check(Number.isSafeInteger(limit) && limit >= 0 && Number.isSafeInteger(offset) && offset >= 0);
  const [rows] = await db.execute(
    "SELECT " +
      Object.keys(columns).filter(key => name !== "whatsapp_config" || !["api_key","api_secret"].includes(key)).map(quote).join(",") +
      " FROM " +
      quote(name) +
      where +
      (order ? " ORDER BY " + order.join(",") : "") +
      " LIMIT " +
      Math.min(limit, 1000) +
      " OFFSET " +
      offset,
    values,
  );
  const fields = params.get("select") || "*";
  const requested = splitFields(fields);
  const output = rows.map((row) =>
    Object.fromEntries(
      Object.entries(row)
        .filter(([key]) => requested.includes("*") || requested.includes(key))
        .filter(([key]) => server || !["storage_path", "baseline_storage_path"].includes(key) ||
          !["incoming_production_order_documents", "incoming_production_orders"].includes(name))
        .map(([key, value]) => [key, decode(columns[key], value)]),
    ),
  );
  const excluded = new Set();
  for (const field of requested) {
    if (field === "*" || Object.hasOwn(columns, field)) continue;
    const match = field.match(/^(?:(\w+):)?(\w+)(?:!(\w+))?\((.*)\)$/);
    check(match, "Unsupported projection");
    const [, alias, target, hint, selection] = match;
    const inner = hint === "inner";
    const forward = references.filter(
      (r) =>
        r.table === target ||
        r.local[0] === target ||
        (r.table === "app_accounts" && target === "users"),
    );
    const reverse = Object.hasOwn(tables, target)
      ? tables[target].references.filter((r) => r.table === name)
      : [];
    const candidates = forward.length ? forward : reverse;
    const ref =
      candidates.find((r) => (hint && !inner ? r.local[0] === hint : r.local[0] === target)) ||
      candidates.find((r) => r.local[0] === alias) ||
      candidates[0];
    check(
      ref &&
        (candidates.length === 1 ||
          ref.local[0] === alias ||
          ref.local[0] === target ||
          ref.local[0] === hint),
      "Ambiguous relationship",
    );
    const related = forward.length ? ref.table : target;
    const local = forward.length ? ref.local : ref.remote;
    const remote = forward.length ? ref.remote : ref.local;
    const ids = [...new Set(rows.map((row) => row[local[0]]).filter(Boolean))];
    let children = [];
    if (related === "app_accounts") {
      // Authentication relationships expose only the actor's public profile.
      check(
        forward.length &&
          splitFields(selection).every((f) => ["id", "name", "role", "*"].includes(f)),
      );
      if (ids.length) {
        const [actors] = await db.query(
          "SELECT id,name,role FROM users WHERE id IN (?) AND (id=? OR branch_id=?)",
          [ids, user.id, activeBranch(user)],
        );
        children = actors;
      }
    } else if (ids.length) {
      const childParams = new URLSearchParams({
        [remote[0]]: "in.(" + ids.join(",") + ")",
        select: selection + "," + remote.join(","),
      });
      children = await select(db, related, childParams, user, server, depth + 1);
    }
    const selected = splitFields(selection);
    const projection = (child) =>
      Object.fromEntries(
        Object.entries(child).filter(
          ([key]) => selected.includes("*") || selected.some((f) => f.split(/[:!(]/)[0] === key),
        ),
      );
    output.forEach((row, i) => {
      const matches = children.filter((child) =>
        remote.every((key, j) => child[key] === rows[i][local[j]]),
      );
      row[alias || target] = forward.length
        ? matches.length
          ? projection(matches[0])
          : null
        : matches.map(projection);
      if (inner && !matches.length) excluded.add(i);
    });
  }
  return output.filter((_, i) => !excluded.has(i));
}
function splitFields(fields) {
  const result = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i < fields.length; i++) {
    if (fields[i] === "(") depth++;
    if (fields[i] === ")") depth--;
    if (fields[i] === "," && !depth) {
      result.push(fields.slice(start, i).trim());
      start = i + 1;
    }
    check(depth >= 0 && depth <= 3);
  }
  check(depth === 0);
  result.push(fields.slice(start).trim());
  return result;
}
async function rpc(db, name, input, user) {
  if (["record_sale_approved","confirm_invoice","cancel_invoice","create_account_dispatch","validate_dispatch_quantities","deduct_stock_on_verified_delivery"].includes(name))
    return billing(db,user,name,input);
  if (name==="bigfox_so_user_can_view_documents")
    return ["manager","accounts"].includes(user.role) && !!activeBranch(user) && activeBranch(user)===input.p_branch_id;
  if (["create_bigfox_sales_order","update_bigfox_sales_order","set_bigfox_sales_order_po_reference","cancel_bigfox_sales_order"].includes(name))
    return salesDraft(db,user,name,input);
  if (["create_bigfox_so_invoice","update_bigfox_so_invoice","cancel_bigfox_so_invoice_v2","confirm_bigfox_invoice_triplicate_receipt"].includes(name))
    return salesInvoice(db,user,name,input);
  if (["calculate_all_weekly_targets","create_customer_requirement","cancel_customer_requirement","create_customer_fulfillment"].includes(name))
    return planning(db,user,name,input);
  if (name === "create_incoming_production_order") return createIncomingPdfDraft(db, user, input);
  if (name === "get_incoming_po_catalog") {
    const branch = activeBranch(user);
    check(["manager","user","accounts"].includes(user.role) && branch && input.p_branch_id === branch);
    const [products] = await db.execute(
      "SELECT id,name FROM products WHERE branch_id=? OR branch_id IS NULL ORDER BY name", [branch]);
    const [subProducts] = await db.execute(
      "SELECT s.id,s.product_id,s.name,s.code FROM sub_products s JOIN products p ON p.id=s.product_id WHERE p.branch_id=? OR p.branch_id IS NULL ORDER BY s.name", [branch]);
    return {products,subProducts};
  }
  if (name === "is_maintenance_mode") {
    return maintenanceActive(db);
  }
  if (name === "purchase_user_can_access_branch" || name === "user_can_access_incoming_po_branch") {
    const roles =
      name === "purchase_user_can_access_branch"
        ? ["manager", "purchase", "accounts"]
        : ["manager", "user", "accounts"];
    return (
      !!user &&
      roles.includes(user.role) &&
      !!input.p_branch_id &&
      input.p_branch_id === (user.role === "manager" ? user.selected_branch_id : user.branch_id)
    );
  }
  if (name === "get_production_dashboard_counts") {
    const branch = activeBranch(user);
    check(user.role === "user" && branch && input.p_branch_id === branch);
    const [[counts]] = await db.execute(
      `SELECT pending_requirements, production_required, production_in_progress,
        rework_pending_qty, qa_rejected_qty, active_pos
       FROM workflow_stats_view WHERE branch_id=?`, [branch],
    );
    return counts ?? {};
  }
  if (name === "get_production_status_summary") {
    const branch = scope("production_entries", user).branch_id;
    check(branch && /^\d{4}-\d{2}-\d{2}$/.test(input.p_date));
    const [rows] = await db.execute(
      `SELECT pe.product_id,p.name AS product_name,pe.status,pe.completed_qty AS total_produced,
        COALESCE(qc.passed_qty,0) AS total_passed,COALESCE(qc.rejected_qty,0) AS total_rejected,
        COALESCE(i.quantity,0) AS in_stock
       FROM production_entries pe JOIN products p ON p.id=pe.product_id AND p.branch_id=pe.branch_id
       LEFT JOIN quality_checks qc ON qc.id=pe.quality_check_id AND qc.branch_id=pe.branch_id
       LEFT JOIN inventory i ON i.product_id=pe.product_id AND i.branch_id=pe.branch_id
       WHERE pe.entry_date=? AND pe.branch_id=? ORDER BY p.name`, [input.p_date,branch],
    );
    return rows;
  }
  if (name === "decide_quality_check") check(false, "QC results are final when the inspection is saved.");
  const production = productionRpc(db, user, name, input);
  if (production !== undefined) return production;
  const purchase = purchaseRpc(db, user, name, input);
  if (purchase !== undefined) return purchase;
  if (name === "create_notification") {
    const branch = scope("notifications", user).branch_id;
    check(branch && branch === input.p_branch_id);
    authorizeNotification(
      {
        type: input.p_type,
        title: input.p_title,
        message: input.p_message,
        target_role: input.p_target_role,
        priority: input.p_priority,
      },
      user,
    );
    if (input.p_type === "quality_resubmission") await validateResubmission(db, user, input.p_reference_id);
    const id = randomUUID();
    await db.execute(
      "INSERT INTO notifications (id,branch_id,type,title,message,reference_id,target_role,priority,module) VALUES (?,?,?,?,?,?,?,?,?)",
      [
        id,
        branch,
        input.p_type,
        input.p_title,
        input.p_message ?? null,
        input.p_reference_id ?? null,
        input.p_target_role ?? null,
        input.p_priority ?? "INFO",
        input.p_module ?? null,
      ],
    );
    return id;
  }
  if (name === "get_user_display_names") {
    check(
      user &&
        Array.isArray(input.p_ids) &&
        input.p_ids.length <= 1000 &&
        input.p_ids.every((id) => typeof id === "string" && id.length <= 36),
    );
    if (!input.p_ids.length) return [];
    const [rows] = await db.query(
      `SELECT id,name,role FROM users WHERE id IN (?) AND (id=? OR branch_id=?
       OR (role='manager' AND id IN (SELECT requested_by FROM purchase_requests WHERE branch_id=?))
       OR (role='manager' AND id IN (SELECT checked_by FROM quality_checks WHERE branch_id=?)))`,
      [input.p_ids, user.id, activeBranch(user), activeBranch(user), activeBranch(user)],
    );
    return rows;
  }
  if (name === "set_selected_branch") {
    check(user?.role === "manager" && typeof input.p_branch_id === "string");
    const [[branch]] = await db.execute("SELECT id FROM branches WHERE id=? FOR UPDATE", [
      input.p_branch_id,
    ]);
    check(branch);
    await db.execute(
      "INSERT INTO user_branch_selection (user_id,selected_branch_id) VALUES (?,?) ON DUPLICATE KEY UPDATE selected_branch_id=?,updated_at=UTC_TIMESTAMP()",
      [user.id, input.p_branch_id, input.p_branch_id],
    );
    return input.p_branch_id;
  }
  if (name === "save_production_alerts") {
    check(user?.role === "manager");
    const { enabled_flag, addresses, at_time } = input;
    check(
      typeof enabled_flag === "boolean" &&
        Array.isArray(addresses) &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(at_time),
    );
    const recipients = [...new Set(addresses.map((a) => a.trim().toLowerCase()))];
    check(
      recipients.length <= 20 &&
        (!enabled_flag || recipients.length) &&
        recipients.every(
          (a) => a.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(a),
        ),
    );
    const [[smtp]] = await db.execute("SELECT 1 FROM smtp_config WHERE user_id=?", [user.id]);
    check(!enabled_flag || smtp, "Save your SMTP configuration first");
    await db.execute(
      "INSERT INTO production_alert_settings (user_id,enabled,recipients,check_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),recipients=VALUES(recipients),check_at=VALUES(check_at),configured_on=VALUES(configured_on)",
      [user.id, enabled_flag, JSON.stringify(recipients), at_time],
    );
    return null;
  }
  if (name === "update_user_branch" || name === "update_user_role") {
    check(user?.role === "manager" && input.p_user_id !== user.id);
    const roleChange = name === "update_user_role";
    const value = roleChange ? input.p_new_role : input.p_branch_id;
    if (roleChange) check(["user", "purchase", "quality", "accounts"].includes(value));
    else check(typeof value === "string" && value.length > 0);
    const column = roleChange ? "role" : "branch_id";
    const [result] = await db.execute(
      "UPDATE users SET " +
        column +
        "=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND role<>'manager'" +
        (roleChange ? " AND branch_id IS NOT NULL" : ""),
      [value, input.p_user_id],
    );
    check(result.affectedRows === 1);
    await db.execute("DELETE FROM app_sessions WHERE user_id=?", [input.p_user_id]);
    return { success: true, user_id: input.p_user_id, [column]: value };
  }
  throw Error("MySQL procedure unavailable: " + name);
}
export async function query(request, user, server = false, accountDb, token) {
  const url = new URL(request.url);
  const [name, procedure] = url.pathname.split("/").slice(-2);
  const body = request.body ? await request.json() : {};
  const run = async (db) => {
    if (!accountDb) {
      user = await identity(token, db);
      check(user);
    }
    if (name === "rpc") {
      check(request.method === "POST");
      if (!readOnly)
        check(!(await rpc(db, "is_maintenance_mode", {}, user)));
      if (isIncomingLifecycle(procedure)) return incomingLifecycle(db,user,procedure,body,server);
      if (["update_zoho_sync_status","mark_invoice_zoho_synced","mark_invoice_zoho_failed"].includes(procedure)){
        check(server);
        return outbound(db,user,procedure,body);
      }
      if (["retry_zoho_webhook","reverse_zoho_invoice","process_zoho_invoice"].includes(procedure)){
        check(server&&["manager","accounts"].includes(user.role)&&(procedure!=="process_zoho_invoice"||user.role==="manager"));
        return webhook(db,activeBranch(user),procedure,body);
      }
      if (["sync_zoho_stock_invoice","void_zoho_stock_invoice"].includes(procedure))
        return zohoStock(db,user,procedure,body,server);
      return rpc(db, procedure, body, user);
    }
    const table = procedure;
    check(Object.hasOwn(tables, table));
    const params = url.searchParams;
    if (request.method === "GET" || request.method === "HEAD")
      return select(db, table, params, user, server);
    const fields = tables[table].columns;
    check(!(await rpc(db, "is_maintenance_mode", {}, user)), "Maintenance in progress");
    if (table === "edit_overrides" && request.method === "DELETE") {
      const id=params.get("id");
      check(user.role==="manager" && activeBranch(user) && /^eq\.[\da-f-]{36}$/i.test(id));
      const [[grant]]=await db.execute("SELECT e.* FROM edit_overrides e JOIN products p ON p.id=e.product_id WHERE e.id=? AND p.branch_id=? FOR UPDATE",[id.slice(3),activeBranch(user)]);
      check(grant);
      await db.execute("DELETE FROM edit_overrides WHERE id=?",[grant.id]);
      await logProduction(db,user,activeBranch(user),"OVERRIDE_REVOKED",grant.product_id,grant.id,{user_id:grant.user_id});
      return [];
    }
    if (table === "whatsapp_contacts" && request.method === "DELETE") {
      const id = params.get("id");
      check(user.role==="manager" && activeBranch(user) && /^eq\.[\da-f-]{36}$/i.test(id));
      const [result]=await db.execute("DELETE FROM whatsapp_contacts WHERE id=? AND branch_id=?",[id.slice(3),activeBranch(user)]);
      check(result.affectedRows===1);
      return [];
    }
    if (table === "product_materials" || table === "sub_product_materials")
      return writeBom(db, table, user, request.method, params, body);
    if (table === "quality_checks" && request.method === "POST") {
      check(!Array.isArray(body) && body && typeof body === "object");
      const id = await recordInspection(db, user, body);
      const filters = new URLSearchParams({ id: "eq." + id, select: params.get("select") || "*" });
      return select(db, table, filters, user, server);
    }
    if (request.method === "DELETE" && ["quality_checks", "production_updates"].includes(table)) {
      const id = params.get("id");
      check(/^eq\.[\w-]+$/.test(id) && params.getAll("id").length === 1 &&
        [...params.keys()].every(key => key === "id" || key === "select"));
      if (table === "quality_checks") return deleteInspection(db, user, id.slice(3));
      check(["manager", "user"].includes(user.role));
      const branch = activeBranch(user);
      const [[update]] = await db.execute(
        "SELECT * FROM production_updates WHERE id=? AND branch_id=? FOR UPDATE", [id.slice(3), branch],
      );
      check(update);
      await db.execute("DELETE FROM production_updates WHERE id=? AND branch_id=?", [update.id, branch]);
      await logProduction(db, user, branch, "PRODUCTION_UPDATE_DELETED", update.product_id, update.id,
        { quantity: update.quantity, entry_date: update.entry_date });
      return [{ id: update.id }];
    }
    if (request.method === "DELETE" && table === "raw_materials") {
      check(user.role === "manager" && /^eq\.[\w-]+$/.test(params.get("id")));
      const id = params.get("id").slice(3);
      const [[material]] = await db.execute("SELECT id FROM raw_materials WHERE id=? FOR UPDATE", [
        id,
      ]);
      check(material);
      for (const name of [
        "product_materials",
        "sub_product_materials",
        "raw_inventory",
        "raw_material_stock",
        "purchase_requests",
        "purchase_order_items",
        "purchase_orders",
        "material_transfers",
        "material_consumption",
        "inventory_logs",
        "raw_material_receipts",
        "purchase_bills",
      ]) {
        const [[ref]] = await db.execute(
          "SELECT 1 FROM " + name + " WHERE raw_material_id=? LIMIT 1",
          [id],
        );
        if (ref)
          throw Object.assign(Error("Material is in use"), { code: "ER_ROW_IS_REFERENCED_2" });
      }
      await db.execute("DELETE FROM raw_materials WHERE id=?", [id]);
      return [{ id }];
    }
    check(["POST", "PATCH"].includes(request.method));
    const accountWrite = accountDb && user.role === "manager" && table === "users";
    const serviceWrite =
      server &&
      ((user.role === "manager" &&
        ["smtp_config", "zoho_config", "zoho_sync_log"].includes(table)) ||
        (user.role === "accounts" && ["zoho_sync_log", "products"].includes(table)) ||
        (user.role === "user" && table === "customers"));
    check(
      !tables[table].view && (accountWrite || serviceWrite || writes[table]?.includes(user.role)),
    );
    const activityInsert = table === "activity_logs" && request.method === "POST";
    const { where, values } = activityInsert ? { where: "", values: [] } : conditions(table, params, user, server);
    const rows = Array.isArray(body) ? body : [body];
    const result = [];
    for (const row of rows) {
      check(row && typeof row === "object" && !Array.isArray(row));
      if (table === "purchase_requests") {
        check(request.method === "POST");
        const created = await writeRequest(db, user, row);
        if (params.has("select"))
          result.push(
            ...(await select(
              db,
              table,
              new URLSearchParams({ id: "eq." + created.request_id, select: params.get("select") }),
              user,
              server,
            )),
          );
        continue;
      }
      if(table==="edit_overrides"){
        const branch=activeBranch(user);
        check(request.method==="POST"&&user.role==="manager"&&branch&&Date.parse(row.expires_at)>Date.now());
        check(Object.keys(row).every(k=>["product_id","user_id","granted_by","reason","expires_at","target_date"].includes(k)));
        const [[worker]]=await db.execute("SELECT id FROM users WHERE id=? AND role='user' AND branch_id=? FOR UPDATE",[row.user_id,branch]);
        check(worker);
        const [[sub]]=await db.execute("SELECT s.product_id FROM sub_products s JOIN products p ON p.id=s.product_id WHERE s.id=? AND p.branch_id=?",[row.product_id,branch]);
        if(sub){row.sub_product_id=row.product_id;row.product_id=sub.product_id;}
        row.granted_by=user.id;
        row.id=randomUUID();
        await logProduction(db,user,branch,"OVERRIDE_GRANTED",row.product_id,row.id,{user_id:worker.id,sub_product_id:row.sub_product_id,target_date:row.target_date});
      } else if (request.method === "POST") {
        for (const key of tables[table].defaults) if (!row[key]) row[key] = randomUUID();
        const fixed = activityInsert ? {branch_id: activeBranch(user) ?? null} : scope(table, user, server);
        if (activityInsert && row.branch_id == null) row.branch_id = fixed.branch_id;
        if (activityInsert && !fixed.branch_id) check(user.role==="manager" && ["user_login","user_logout"].includes(row.action));
        for (const [key, value] of Object.entries(fixed)) {
          check(!(key in row) || row[key] === value);
          row[key] = value;
        }
      } else if (table === "notifications" && user) {
        check(request.method === "PATCH" && row.is_read === true && Object.keys(row).length === 1);
      } else {
        check(
          request.method === "PATCH" && params.has("id") && !("id" in row) && !("branch_id" in row),
        );
        if (fields.updated_at) row.updated_at = new Date().toISOString();
      }
      if (user && table === "profiles")
        check(
          Object.keys(row).every((k) =>
            ["id", "avatar_url", "display_name", "updated_at"].includes(k),
          ),
        );
      if (user && table === "activity_logs") {
        check(request.method === "POST");
        check(!["qc_manager_approved", "qc_manager_rejected", "QA_PASSED", "QA_REJECTED",
          "PRODUCTION_STARTED", "PRODUCTION_COMPLETED", "PRODUCTION_CANCELLED"].includes(row.action));
        Object.assign(row, { user_id: user.id, user_role: user.role, user_name: user.email });
      }
      if (table === "production_orders") {
        check(
          request.method === "POST" &&
            row.status === "pending" &&
            row.material_status === "not_issued" &&
            Number.isInteger(row.quantity) &&
            row.quantity > 0,
        );
        check(
          Object.keys(row).every((k) =>
            [
              "id",
              "branch_id",
              "product_id",
              "sub_product_id",
              "quantity",
              "notes",
              "created_by",
              "status",
              "material_status",
            ].includes(k),
          ),
        );
        row.created_by = user.id;
        const [[product]] = await db.execute(
          "SELECT id FROM products WHERE id=? AND branch_id=? AND active=1 FOR UPDATE",
          [row.product_id, activeBranch(user)],
        );
        check(product, "Product unavailable in this branch");
      }
      if (table === "raw_materials") {
        check(
          typeof row.name === "string" &&
            row.name.trim().length >= 2 &&
            typeof row.unit === "string" &&
            row.unit.trim(),
        );
        const [[duplicate]] = await db.execute(
          "SELECT id FROM raw_materials WHERE LOWER(TRIM(name))=LOWER(?) AND id<>? LIMIT 1",
          [row.name, row.id ?? params.get("id")?.slice(3)],
        );
        check(!duplicate, "Raw material already exists");
      }
      if (table === "stock_entries") {
        if (request.method === "POST") {
          check(
            row.category === "product"
              ? !!row.product_id && !row.accessory_id
              : row.category === "accessory" && !!row.accessory_id && !row.product_id,
          );
        } else {
          check(
            Object.keys(row).every((k) =>
              ["plan_qty", "actual_complete_qty", "stock_qty", "updated_at"].includes(k),
            ),
          );
        }
      }
      if (["inventory", "accessory_inventory", "stock_entries"].includes(table)) {
        check(
          ["quantity", "stock_qty", "plan_qty", "actual_complete_qty"].every(
            (k) => !(k in row) || (Number.isSafeInteger(row[k]) && row[k] >= 0),
          ),
          "Stock must be nonnegative",
        );
      }
      if (user && (table === "production_entries" || table === "production_updates")) {
        if(table==="production_entries" && user.role==="user"){
          const [[entry]]=request.method==="POST"?[[row]]:await db.execute("SELECT entry_date,product_id FROM production_entries WHERE id=? AND branch_id=? FOR UPDATE",[params.get("id")?.slice(3),activeBranch(user)]);
          check(entry);
          const [[access]]=await db.execute(`SELECT 1 AS permitted WHERE ?>=DATE(UTC_TIMESTAMP()+INTERVAL 330 MINUTE) OR EXISTS (
            SELECT 1 FROM edit_overrides e JOIN products p ON p.id=e.product_id
            LEFT JOIN sub_products s ON s.product_id=p.id AND s.id=?
            WHERE e.user_id=? AND p.branch_id=? AND e.expires_at>UTC_TIMESTAMP(6)
              AND (e.target_date IS NULL OR e.target_date=?) AND (e.sub_product_id IS NULL OR e.sub_product_id=?)
              AND (p.id=? OR s.id IS NOT NULL))`,[entry.entry_date,entry.product_id,user.id,activeBranch(user),entry.entry_date,entry.product_id,entry.product_id]);
          check(access,"An active override is required for this date.");
        }
        check(!("locked" in row) && !("status" in row) && !("stock_updated_at" in row));
        if (request.method === "POST") {
          const [[product]] = await db.execute(
            "SELECT id FROM products WHERE id=? AND branch_id=?",
            [row.product_id, row.branch_id],
          );
          check(product);
          row.created_by = user.id;
        } else check(!("product_id" in row) && !("created_by" in row));
        if (table === "production_updates") {
          check(!("quantity" in row) || (Number.isSafeInteger(row.quantity) && row.quantity > 0 && row.quantity <= 1000000));
        }
        if (table === "production_entries") {
          check(!("quality_check_id" in row));
          check(!("target_qty" in row) || (Number.isSafeInteger(row.target_qty) && row.target_qty >= 0));
        }
        if (table === "production_entries" && "completed_qty" in row) {
          if (request.method === "POST")
            check(
              row.completed_qty === 0,
              "Create the production plan before recording completion",
            );
          else {
            const id = params.get("id");
            check(
              /^eq\.[a-zA-Z0-9-]+$/.test(id) &&
                [...params.keys()].every((k) => k === "id" || k === "select") &&
                params.getAll("id").length === 1,
            );
            await completeProduction(db, user, id.slice(3), row);
          }
        }
      }
      if (table === "notifications" && request.method === "POST") {
        authorizeNotification(row, user);
        if (row.type === "quality_resubmission") await validateResubmission(db, user, row.reference_id);
      }
      if (table === "users") {
        check(
          accountWrite &&
            request.method === "POST" &&
            row.id &&
            ["manager", "user", "purchase", "accounts", "quality"].includes(row.role),
        );
        check(row.role === "manager" ? row.branch_id === null : !!row.branch_id);
      }
      if (table === "zoho_sync_log") row.triggered_by = user.id;
      if (table === "customers" && user.role === "user")
        check(
          request.method === "POST" &&
            Object.keys(row).every((k) => ["id", "branch_id", "name", "status"].includes(k)),
        );
      if (table === "products") {
        check(
          ![
            "zoho_sync_enabled",
            "zoho_stock_source",
            "zoho_stock_on_hand",
            "zoho_item_id",
            "zoho_last_synced_at",
          ].some((k) => k in row) || server,
        );
        if (user.role === "accounts")
          check(
            request.method === "PATCH" &&
              Object.keys(row).every((k) =>
                [
                  "zoho_stock_on_hand",
                  "zoho_item_id",
                  "zoho_last_synced_at",
                  "sku",
                  "updated_at",
                ].includes(k),
              ),
          );
      }
      if (table === "activity_logs") check(!("created_at" in row));
      if (table === "profiles" && row.avatar_url != null) {
        const prefix = "/api/files/avatars/" + encodeURIComponent(user.id + "/");
        check(typeof row.avatar_url === "string" && row.avatar_url.startsWith(prefix));
      }
      if (["monthly_targets", "weekly_targets"].includes(table)) {
        if (request.method === "POST") row.created_by = user.id;
        else check(!("created_by" in row) && !("product_id" in row) && !("sub_product_id" in row));
      }
      if (table === "inventory") {
        // Existing manager opening balances are physical inventory only, never approved stock.
        check(request.method === "POST" && Object.keys(row).every(key =>
          ["id","branch_id","product_id","quantity","unit","product_name","updated_by"].includes(key)));
        check(Number.isSafeInteger(row.quantity) && row.quantity >= 0);
        row.updated_by = user.id;
      }
      if (table === "production_updates" && request.method === "PATCH")
        check(!("entry_date" in row));
      if (table === "production_entries" || table === "production_updates")
        check(!("created_at" in row));
      if (table === "production_entries" && request.method === "PATCH") {
        check(!("entry_date" in row) && !("quality_check_id" in row));
      }
      await validateReferences(db, table, row, activeBranch(user));
      if (table === "whatsapp_contacts") {
        check(request.method === "POST" && !row.user_id && /^\+?[1-9]\d{7,14}$/.test(row.phone_number));
      }
      if (table === "whatsapp_config") {
        check(typeof row.is_active === "boolean");
        if (request.method==="POST") {
          check(row.provider==="meta" && /^\d{5,30}$/.test(row.phone_number_id) &&
            typeof row.api_key==="string" && row.api_key.trim() && !row.api_secret && !row.webhook_url);
          row.created_by=user.id;
        } else {
          check(Object.keys(row).every(key=>["updated_at","is_active"].includes(key)));
        }
        if(row.is_active) {
          const [[existing]]=await db.execute("SELECT id FROM whatsapp_config WHERE branch_id=? AND is_active FOR UPDATE",[activeBranch(user)]);
          check(!existing,"Disable the current WhatsApp configuration first.");
        }
      }
      const keys = Object.keys(row);
      check(keys.length && keys.every((key) => Object.hasOwn(fields, key)));
      const args = keys.map((key) => encode(fields[key], row[key]));
      if (request.method === "POST") {
        const upsert =
          server &&
          table === "smtp_config" &&
          request.headers.get("prefer")?.includes("resolution=merge-duplicates");
        const conflict = upsert
          ? " ON DUPLICATE KEY UPDATE " +
            keys.map((key) => quote(key) + "=VALUES(" + quote(key) + ")").join(",")
          : "";
        await db.execute(
          "INSERT INTO " +
            quote(table) +
            " (" +
            keys.map(quote).join(",") +
            ") VALUES (" +
            keys.map(() => "?").join(",") +
            ")" +
            conflict,
          args,
        );
      } else {
        const [changed] = await db.execute(
          "UPDATE " +
            quote(table) +
            " SET " +
            keys.map((key) => quote(key) + "=?").join(",") +
            where,
          [...args, ...values],
        );
        check(changed.affectedRows > 0, "No permitted row matched");
      }
      if (table === "inventory" && row.quantity) {
        await db.execute(
          `INSERT INTO inventory_logs (branch_id,product_id,change_type,quantity_change,previous_stock,
            new_stock,reference_id,reference_type,created_by,notes)
            VALUES (?,?,'ADJUSTMENT',?,0,?,?,'opening_balance',?,'Opening physical balance')`,
          [row.branch_id, row.product_id, row.quantity, row.quantity, row.id, user.id],
        );
      }
      if (table === "production_orders") {
        await logProduction(db, user, activeBranch(user), "PRODUCTION_CREATED", row.product_id, row.id,
          { quantity: row.quantity, sub_product_id: row.sub_product_id ?? null });
      }
      if (params.has("select")) {
        const filters = new URLSearchParams(params);
        if (row.id) filters.set("id", "eq." + row.id);
        result.push(...(await select(db, table, filters, user, server)));
      }
    }
    return result;
  };
  const readOnly = name === "rpc"
    ? ["is_maintenance_mode", "get_incoming_po_catalog", "purchase_user_can_access_branch", "user_can_access_incoming_po_branch",
        "get_user_display_names", "get_production_dashboard_counts", "get_production_status_summary"].includes(procedure)
    : ["GET", "HEAD"].includes(request.method);
  return accountDb ? run(accountDb) : transaction(run, readOnly ? "read" : "write");
}
