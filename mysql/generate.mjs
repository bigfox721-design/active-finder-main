import fs from "node:fs";
import { extendMetadata } from "./phase2-tables.mjs";
const read = (name) =>
  JSON.parse(fs.readFileSync(new URL(name, import.meta.url), "utf8").replace(/^\uFEFF/, ""));
const catalog = read("catalog.json");
const views = read("views.json");
const sql = [];
const foreign = [];
const quote = (name) => "\x60" + name + "\x60";
const expression = (text) =>
  text
    .replace(/::(?:text|numeric|bigint|integer|uuid)/g, "")
    .replace(/= ANY \(ARRAY\[(.*?)\]\)/g, "IN ($1)")
    .replace(/<> ALL \(ARRAY\[(.*?)\]\)/g, "NOT IN ($1)")
    .replace(/\bbtrim\(/g, "TRIM(")
    .replace(/ ~\* /g, " REGEXP ")
    .replace(/ NOT VALID$/, "")
    .replaceAll('AS "coalesce"', "")
    .replaceAll("auth.users", "app_accounts");
const types = {
  uuid: "VARCHAR(36) CHARACTER SET ascii",
  integer: "INT",
  bigint: "BIGINT",
  boolean: "BOOLEAN",
  "timestamp with time zone": "DATETIME(6)",
  date: "DATE",
  "time without time zone": "TIME(6)",
  jsonb: "JSON",
  ARRAY: "JSON",
};
const defaults = {
  "now()": "CURRENT_TIMESTAMP(6)",
  "gen_random_uuid()": "(UUID())",
  CURRENT_DATE: "(CURRENT_DATE)",
  true: "1",
  false: "0",
  "'{}'::jsonb": "('{}')",
  "'[]'::jsonb": "('[]')",
  "'{}'::text[]": "('[]')",
};
sql.push(`CREATE TABLE app_accounts (
  id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  email VARCHAR(255) NULL UNIQUE,
  password_hash VARCHAR(255) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  email_confirmed_at DATETIME(6),
  banned_until DATETIME(6),
  deleted_at DATETIME(6),
  is_sso_user BOOLEAN NOT NULL DEFAULT 0,
  is_anonymous BOOLEAN NOT NULL DEFAULT 0,
  mfa_required BOOLEAN NOT NULL DEFAULT 0,
  CHECK (email IS NULL OR email = LOWER(TRIM(email)))
) ENGINE=InnoDB;
CREATE TABLE app_auth_limits (
  scope_hash BINARY(32) PRIMARY KEY,
  window_start DATETIME(6) NOT NULL,
  attempts INT UNSIGNED NOT NULL,
  KEY app_auth_window (window_start)
) ENGINE=InnoDB;
CREATE TABLE app_sessions (
  token_hash BINARY(32) PRIMARY KEY,
  user_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE app_incoming_pdf_tickets (
  ticket_hash BINARY(32) PRIMARY KEY,
  session_hash BINARY(32) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  kind ENUM('upload','register','read') NOT NULL,
  metadata JSON NOT NULL,
  content LONGBLOB,
  INDEX (expires_at),
  FOREIGN KEY (session_hash) REFERENCES app_sessions(token_hash) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE app_password_resets (
  user_id VARCHAR(36) CHARACTER SET ascii PRIMARY KEY,
  token_hash BINARY(32) NOT NULL UNIQUE,
  expires_at DATETIME(6) NOT NULL,
  FOREIGN KEY (user_id) REFERENCES app_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE app_files (
  bucket VARCHAR(80) NOT NULL,
  path VARCHAR(600) NOT NULL,
  mime VARCHAR(150) NOT NULL,
  content LONGBLOB NOT NULL,
  PRIMARY KEY(bucket,path)
) ENGINE=InnoDB;`);
for (const table of catalog.filter((t) => t.table_type === "BASE TABLE")) {
  const name = table.table_name;
  const indexes = views.find((t) => t.table_name === name).indexes || [];
  const constraints = table.constraints || [];
  const indexed = [
    ...indexes,
    ...constraints.filter((c) => c.kind === "u" || c.kind === "p").map((c) => c.definition),
  ].join(" ");
  const fields = table.columns.map((c) => {
    let type = types[c.type];
    if (
      ["inventory_logs", "raw_inventory"].includes(name) &&
      ["quantity", "quantity_change", "previous_stock", "new_stock"].includes(c.name)
    )
      type = "DECIMAL(65,30)";
    if (c.type === "numeric") type = "DECIMAL(" + (c.precision || 65) + "," + (c.scale ?? 30) + ")";
    if (c.type === "text" || c.type === "character varying") {
      const length =
        c.size || (c.name === "storage_path" ? 500 : c.name === "storage_bucket" ? 80 : 255);
      type =
        new RegExp("\\b" + c.name + "\\b").test(indexed) || c.size
          ? "VARCHAR(" + length + ")"
          : "LONGTEXT";
    }
    if (!type) throw Error(c.type);
    if (name === "raw_material_receipts" && c.name === "status") type = "VARCHAR(32)";
    let value = defaults[c.default] ?? c.default?.replace(/::(text|time without time zone)$/, "");
    if (value?.includes("Asia/Kolkata")) value = "(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE))";
    if (value?.startsWith("nextval"))
      return quote(c.name) + " BIGINT NOT NULL AUTO_INCREMENT UNIQUE";
    if (type === "LONGTEXT" && value) value = "(" + value + ")";
    return (
      quote(c.name) +
      " " +
      type +
      (c.nullable || (name === "raw_material_receipts" && c.name === "purchase_request_id")
        ? ""
        : " NOT NULL") +
      (value ? " DEFAULT " + value : "")
    );
  });
  if (name === "users") {
    fields.push("CHECK (email IS NULL OR CHAR_LENGTH(TRIM(email)) <= 255)");
    fields.push(
      "_normalized_email VARCHAR(255) GENERATED ALWAYS AS (NULLIF(LOWER(TRIM(email)),'')) VIRTUAL",
    );
    fields.push("UNIQUE KEY users_normalized_email_unique (_normalized_email)");
  }
  if (name === "inventory_logs") {
    // The two historical checks conflict. Retain their full set of known movement types.
    const allowed = new Set(
      constraints
        .filter((c) => c.definition.startsWith("CHECK ((change_type "))
        .flatMap((c) => c.definition.match(/'[^']+'/g)),
    );
    fields.push("CHECK (change_type IN (" + [...allowed].join(", ") + "))");
  }
  if (name === "purchase_orders")
    fields.push(
      "UNIQUE KEY purchase_order_branch (id,branch_id)",
      "CHECK (received_qty>=0 AND (quantity IS NULL OR received_qty<=quantity))",
    );
  if (name === "purchase_requests")
    fields.push(
      "supplier_id VARCHAR(36) CHARACTER SET ascii",
      "CHECK (received_qty>=0 AND committed_qty>=0 AND received_qty+committed_qty<=quantity)",
      "KEY purchase_demand (branch_id,raw_material_id,product_id,week_start,week_end)",
    );
  if (name === "raw_material_receipts")
    fields.push(
      "purchase_bill_id VARCHAR(36) CHARACTER SET ascii",
      "purchase_order_item_id VARCHAR(36) CHARACTER SET ascii",
      "stock_posted_at DATETIME(6)",
      "stock_posted_by VARCHAR(36) CHARACTER SET ascii",
      "KEY receipt_order_status (purchase_order_id,status)",
    );
  if (name === "inventory_logs")
    fields.push(
      "purchase_receipt_id VARCHAR(36) CHARACTER SET ascii",
      "UNIQUE KEY uq_inventory_logs_purchase_receipt (purchase_receipt_id)",
      "KEY inventory_material_history (branch_id,raw_material_id,created_at)",
    );
  if (name === "material_transfers") fields.push("source_debited BOOLEAN NOT NULL DEFAULT 0");
  if (name === "raw_material_stock") fields.push("CHECK (quantity>=0)");
  for (const c of constraints) {
    if (name === "inventory_logs" && c.definition.startsWith("CHECK ((change_type ")) continue;
    let definition = expression(c.definition);
    if (name === "purchase_orders" && definition.startsWith("CHECK ((status IN"))
      definition = definition.replace("'draft'", "'draft', 'ordered'");
    if (c.kind === "f") foreign.push("ALTER TABLE " + quote(name) + " ADD " + definition + ";");
    else fields.push(definition);
  }
  for (const index of indexes) {
    const [, key, columns, condition] = index.match(
      /INDEX (\w+) ON public\.\w+ USING btree \((.*?)\)(?: WHERE (.*))?$/,
    );
    const parts = expression(columns).split(/, (?!'[^']*'\))/);
    const keys = parts.map((col, i) => {
      if ((!condition || /^\(\w+ IS NOT NULL\)$/.test(condition)) && !col.startsWith("COALESCE"))
        return quote(col);
      const generated = quote("_" + key + "_" + i);
      const source = table.columns.find((c) => c.name === col);
      const type =
        source?.type === "integer"
          ? "INT"
          : source?.type === "text"
            ? "VARCHAR(255)"
            : "VARCHAR(36) CHARACTER SET ascii";
      const field = source?.type === "uuid" ? "RTRIM(" + quote(col) + ")" : quote(col);
      const value = condition
        ? "IF(" + expression(condition) + ", " + field + ", NULL)"
        : col.replace(/COALESCE\((\w+),/, "COALESCE(RTRIM($1),");
      fields.push(generated + " " + type + " GENERATED ALWAYS AS (" + value + ") VIRTUAL");
      return generated;
    });
    if (key === "uq_weekly_targets_scope" && !keys.includes(quote("month")))
      keys.splice(keys.indexOf(quote("week_number")), 0, quote("month"));
    fields.push("UNIQUE KEY " + quote(key) + " (" + keys.join(", ") + ")");
  }
  sql.push("CREATE TABLE " + quote(name) + " (\n  " + fields.join(",\n  ") + "\n) ENGINE=InnoDB;");
}
sql.push(...foreign);
sql.push(fs.readFileSync(new URL("phase2.sql", import.meta.url), "utf8").trim());
for (const view of views.filter((v) => v.view_sql)) {
  let query = expression(view.view_sql);
  // Order-level bills and unlinked multi-item orders have no header material or request.
  if (["purchase_order_summary", "purchase_bills_view"].includes(view.table_name)) {
    query = query
      .replace("JOIN raw_materials rm", "LEFT JOIN raw_materials rm")
      .replace("JOIN purchase_requests pr", "LEFT JOIN purchase_requests pr");
  }
  if (view.table_name === "raw_material_stock_summary")
    query = query
      .replace("SELECT rm.id AS raw_material_id", "SELECT rms.branch_id, rm.id AS raw_material_id")
      .replaceAll(
        "WHERE il.raw_material_id = rm.id",
        "WHERE il.branch_id=rms.branch_id AND il.raw_material_id = rm.id",
      );
  sql.push("CREATE VIEW " + quote(view.table_name) + " AS " + query);
}
sql.push(fs.readFileSync(new URL("whatsapp-queue.sql", import.meta.url), "utf8").trim());
sql.push(fs.readFileSync(new URL("accounts-billing.sql", import.meta.url), "utf8").trim());
fs.writeFileSync(
  new URL("schema.sql", import.meta.url),
  "SET NAMES utf8mb4;\nSET time_zone = '+00:00';\n" + sql.join("\n\n") + "\n",
);
fs.writeFileSync(
  new URL("tables.json", import.meta.url),
  JSON.stringify(
    extendMetadata(
      Object.fromEntries(
        catalog.map((t) => [
          t.table_name,
          {
            columns: Object.fromEntries(t.columns.map((c) => [c.name, c.type])),
            defaults: t.columns.filter((c) => c.default === "gen_random_uuid()").map((c) => c.name),
            references: (t.constraints || [])
              .filter((c) => c.kind === "f")
              .map((c) => {
                const [, local, target, remote] = c.definition.match(
                  /KEY \(([^)]+)\) REFERENCES ([\w.]+)\(([^)]+)\)/,
                );
                return {
                  local: local.split(", "),
                  table: target === "auth.users" ? "app_accounts" : target,
                  remote: remote.split(", "),
                };
              }),
            view: t.table_type === "VIEW",
          },
        ]),
      ),
    ),
    null,
    2,
  ) + "\n",
);
