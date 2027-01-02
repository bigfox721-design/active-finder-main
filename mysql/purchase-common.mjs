import { randomUUID, createHash } from "node:crypto";
import { activeBranch, check } from "./permissions.mjs";

export function requireValue(value, message) {
  if (!value) throw Object.assign(Error(message), { status: 400 });
}
export function branchFor(user, roles, requested) {
  const branch = activeBranch(user);
  check(
    branch && roles.includes(user.role) && (requested === undefined || requested === branch),
    "Access denied for this branch",
  );
  return branch;
}
export const buyers = ["manager", "purchase"];
export const finance = ["manager", "accounts"];
export function quantity(value) {
  requireValue(
    Number.isSafeInteger(value) && value > 0 && value <= 2147483647,
    "Enter a positive whole quantity",
  );
  return value;
}
export function cents(value, allowZero = false) {
  const str = String(value);
  requireValue(/^\d{1,12}(\.\d{1,2})?$/.test(str), "Amount must have at most two decimal places");
  const [whole, fraction = ""] = str.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  requireValue(allowZero || amount > 0, "Amount must be positive");
  return amount;
}
export const money = (amount) => (amount / 100).toFixed(2);
export function date(value) {
  requireValue(
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      !isNaN(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Enter a valid date",
  );
  return value;
}
export function text(value, size = 1000) {
  requireValue(
    value == null || (typeof value === "string" && value.length <= size),
    "Invalid text",
  );
  return value?.trim() || null;
}
export async function lockOrder(db, branch, id) {
  const [[po]] = await db.execute(
    "SELECT * FROM purchase_orders WHERE id=? AND branch_id=? FOR UPDATE",
    [id, branch],
  );
  check(po, "Purchase order unavailable in this branch");
  return po;
}
export async function lockRequest(db, branch, id) {
  const [[request]] = await db.execute(
    "SELECT * FROM purchase_requests WHERE id=? AND branch_id=? FOR UPDATE",
    [id, branch],
  );
  check(request, "Purchase request unavailable in this branch");
  return request;
}
export async function audit(db, user, action, entity, details = {}, branch = activeBranch(user)) {
  const id = randomUUID();
  await db.execute(
    "INSERT INTO purchase_events (id,branch_id,actor_id,action,entity_id,request_id,order_id,details) VALUES (?,?,?,?,?,?,?,?)",
    [
      id,
      branch,
      user.id,
      action,
      entity,
      details.request_id ?? null,
      details.po_id ?? null,
      JSON.stringify(details),
    ],
  );
  await db.execute(
    "INSERT INTO activity_logs (branch_id,user_id,user_role,user_name,action,description,metadata) VALUES (?,?,?,?,?,?,?)",
    [
      branch,
      user.id,
      user.role,
      user.email,
      action,
      action.replaceAll("_", " ") + " " + (details.po_number ?? entity),
      JSON.stringify({ event_id: id, ...details }),
    ],
  );
}
export async function notifyPurchase(db, po, type, roles) {
  const title = type.replaceAll("_", " ");
  for (const role of roles) {
    await db.execute(
      `INSERT INTO notifications (branch_id,type,title,message,reference_id,target_role,module)
      VALUES (?,?,?,?,?,?,'purchase')`,
      [po.branch_id, type, title, "PO " + po.po_number + " · " + title, po.id, role],
    );
  }
}
const sequences = {
  PO: ["purchase_orders", "po_number"],
  PB: ["purchase_bills", "bill_number"],
  GR: ["raw_material_receipts", "receipt_number"],
};
export async function allocateNumber(db, type, chosen) {
  const [table, column] = sequences[type];
  const [[{ today }]] = await db.query("SELECT DATE(UTC_TIMESTAMP()+INTERVAL 330 MINUTE) AS today");
  const prefix = type + "-" + (type === "PO" ? today.slice(0, 4) : today.replaceAll("-", "")) + "-";
  // A single row serializes automatic and custom numbering across suppliers and branches.
  await db.execute(
    "INSERT INTO purchase_sequences(prefix,last_number) VALUES (?,0) ON DUPLICATE KEY UPDATE last_number=last_number",
    [prefix],
  );
  const [[counter]] = await db.execute(
    "SELECT last_number FROM purchase_sequences WHERE prefix=? FOR UPDATE",
    [prefix],
  );
  let last = Number(counter.last_number);
  if (!last) {
    const [[existing]] = await db.execute(
      "SELECT MAX(CAST(SUBSTRING(" +
        column +
        ",?) AS UNSIGNED)) AS n FROM " +
        table +
        " WHERE " +
        column +
        " REGEXP ?",
      [prefix.length + 1, "^" + prefix + "[0-9]+$"],
    );
    last = Number(existing.n || 0);
  }
  const custom = text(chosen, 64);
  if (custom) requireValue(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(custom), "Invalid order number");
  const number = custom || prefix + String(last + 1).padStart(4, "0");
  const suffix = number.slice(prefix.length);
  if (number.startsWith(prefix) && /^\d+$/.test(suffix)) last = Math.max(last, Number(suffix));
  requireValue(Number.isSafeInteger(last), "Order sequence overflow");
  await db.execute("UPDATE purchase_sequences SET last_number=? WHERE prefix=?", [last, prefix]);
  const [[duplicate]] = await db.execute(
    "SELECT 1 FROM " + table + " WHERE LOWER(" + column + ")=LOWER(?) LIMIT 1",
    [number],
  );
  requireValue(!duplicate, "This document number is already in use");
  return number;
}
function fingerprint(value) {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_, item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
          : item,
      ),
    )
    .digest();
}
export async function once(db, user, name, input, run) {
  const key = input.p_idempotency_key;
  if (key === undefined || key === null) return run();
  requireValue(typeof key === "string" && /^[\w.:-]{1,128}$/.test(key), "Invalid operation key");
  const params = [activeBranch(user), user.id, name, key];
  const hash = fingerprint(input);
  await db.execute(
    "INSERT INTO purchase_operations (branch_id,actor_id,operation,operation_key,payload_hash) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE operation_key=operation_key",
    [...params, hash],
  );
  const condition = "branch_id=? AND actor_id=? AND operation=? AND operation_key=?";
  const [[prior]] = await db.execute(
    "SELECT payload_hash,result FROM purchase_operations WHERE " + condition + " FOR UPDATE",
    params,
  );
  requireValue(prior.payload_hash.equals(hash), "Operation key was used with different data");
  if (prior.result !== null)
    return typeof prior.result === "string" ? JSON.parse(prior.result) : prior.result;
  const result = await run();
  await db.execute("UPDATE purchase_operations SET result=? WHERE " + condition, [
    JSON.stringify(result),
    ...params,
  ]);
  return result;
}
