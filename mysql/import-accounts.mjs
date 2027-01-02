import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { accountValues } from "./import-values.mjs";
import { encode, pool, transaction } from "./database.mjs";

const id = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
const utc = z
  .string()
  .datetime({ offset: true })
  .refine(
    (value) =>
      /(?:Z|\+00:00)$/.test(value) &&
      !/\.\d{7}/.test(value) &&
      new Date(value).toISOString().slice(0, 19) === value.slice(0, 19),
  );
const email = z.string().trim().email().max(255).nullable();
const dates = { created_at: utc, updated_at: utc };
const snapshot = z
  .object({
    accounts: z
      .array(
        z
          .object({
            id,
            email,
            encrypted_password: z
              .string()
              .regex(/^\$2[aby]\$(?:0[4-9]|1[0-6])\$[./A-Za-z0-9]{53}$/)
              .nullable(),
            created_at: utc,
            email_confirmed_at: utc.nullable(),
            banned_until: utc.nullable(),
            deleted_at: utc.nullable(),
            is_sso_user: z.boolean(),
            is_anonymous: z.boolean(),
            mfa_required: z.boolean(),
          })
          .strict(),
      )
      .min(1),
    branches: z.array(
      z.object({ id, name: z.string().trim().min(1).max(255), created_at: utc }).strict(),
    ),
    users: z.array(
      z
        .object({
          id,
          name: z.string().nullable(),
          email,
          role: z.enum(["manager", "user", "purchase", "quality", "accounts"]),
          branch_id: id.nullable(),
          ...dates,
        })
        .strict(),
    ),
    profiles: z.array(
      z
        .object({
          id,
          display_name: z.string().nullable(),
          avatar_url: z.string().nullable(),
          ...dates,
        })
        .strict(),
    ),
    selections: z.array(
      z.object({ user_id: id, selected_branch_id: id, updated_at: utc }).strict(),
    ),
  })
  .strict();

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}
function indexBy(rows, key) {
  const index = new Map(rows.map((row) => [row[key], row]));
  requireCondition(index.size === rows.length, "Duplicate identity or relationship.");
  return index;
}
export function validateSnapshot(input) {
  const parsed = snapshot.safeParse(input);
  requireCondition(parsed.success, "Invalid export fields, timestamps, role or credential format.");
  const data = parsed.data;
  const accounts = indexBy(data.accounts, "id");
  const users = indexBy(data.users, "id");
  const branches = indexBy(data.branches, "id");
  indexBy(data.profiles, "id");
  indexBy(data.selections, "user_id");
  const emails = new Set();
  for (const account of data.accounts) {
    if (account.email) {
      const key = account.email.toLowerCase();
      requireCondition(!emails.has(key), "Duplicate normalized email.");
      emails.add(key);
    }
  }
  for (const user of data.users) {
    const account = accounts.get(user.id);
    requireCondition(
      account && (!user.email || user.email.toLowerCase() === account.email?.toLowerCase()),
      "Missing account or inconsistent profile email.",
    );
    requireCondition(
      !user.branch_id || branches.has(user.branch_id),
      "Unresolved branch assignment.",
    );
  }
  for (const profile of data.profiles) {
    requireCondition(accounts.has(profile.id), "Unresolved display profile.");
    requireCondition(
      !profile.avatar_url || profile.avatar_url.startsWith("/api/files/avatars/"),
      "External avatar reference requires separate local file migration.",
    );
  }
  for (const selection of data.selections) {
    const user = users.get(selection.user_id);
    requireCondition(
      user &&
        branches.has(selection.selected_branch_id) &&
        (user.role === "manager" || user.branch_id === selection.selected_branch_id),
      "Invalid saved branch selection.",
    );
  }
  return data;
}

const timestamp = (value) => encode("timestamp with time zone", value);
function importRows(data) {
  return [
    [
      "branches",
      "id,name,created_at",
      data.branches.map((b) => [b.id, b.name, timestamp(b.created_at)]),
    ],
    [
      "app_accounts",
      "id,email,password_hash,created_at,email_confirmed_at,banned_until,deleted_at,is_sso_user,is_anonymous,mfa_required",
      data.accounts.map(accountValues),
    ],
    [
      "users",
      "id,name,email,role,branch_id,created_at,updated_at",
      data.users.map((u) => [
        u.id,
        u.name,
        u.email,
        u.role,
        u.branch_id,
        timestamp(u.created_at),
        timestamp(u.updated_at),
      ]),
    ],
    [
      "profiles",
      "id,display_name,avatar_url,created_at,updated_at",
      data.profiles.map((p) => [
        p.id,
        p.display_name,
        p.avatar_url,
        timestamp(p.created_at),
        timestamp(p.updated_at),
      ]),
    ],
    [
      "user_branch_selection",
      "user_id,selected_branch_id,updated_at",
      data.selections.map((s) => [s.user_id, s.selected_branch_id, timestamp(s.updated_at)]),
    ],
  ];
}
async function readSnapshot(file) {
  requireCondition(
    isAbsolute(file) && !file.startsWith("\\\\") && !file.startsWith("//"),
    "Use an absolute local file path.",
  );
  const path = await realpath(file);
  const root = fileURLToPath(new URL("../", import.meta.url));
  const location = relative(root, path);
  requireCondition(
    !path.startsWith("\\\\") &&
      !path.startsWith("//") &&
      (isAbsolute(location) || location.startsWith("../") || location.startsWith("..\\")) &&
      (await stat(path)).isFile(),
    "Keep the export outside the project on a local disk.",
  );
  return validateSnapshot(JSON.parse(await readFile(path, "utf8")));
}
async function inspectTarget(db) {
  const [[target]] = await db.query(
    "SELECT DATABASE() db, @@port port, @@bind_address host, @@foreign_key_checks fk",
  );
  requireCondition(
    target.db === "bigfox_pulse_dev" &&
      Number(target.port) === 34078 &&
      target.host === "127.0.0.1" &&
      Number(target.fk) === 1,
    "Unexpected database or foreign key settings.",
  );
  const counts = {};
  for (const table of [
    "branches",
    "app_accounts",
    "users",
    "profiles",
    "user_branch_selection",
    "app_sessions",
    "app_password_resets",
  ]) {
    const [[row]] = await db.query("SELECT COUNT(*) n FROM " + table);
    counts[table] = Number(row.n);
  }
  return counts;
}
async function applySnapshot(db, rows) {
  for (const [table, fields, records] of rows) {
    const placeholders = fields
      .split(",")
      .map(() => "?")
      .join(",");
    for (const record of records) {
      await db.execute(
        "INSERT INTO " + table + " (" + fields + ") VALUES (" + placeholders + ")",
        record,
      );
    }
  }
  for (const [table, fields, records] of rows) {
    const [[{ n }]] = await db.query("SELECT COUNT(*) n FROM " + table);
    requireCondition(Number(n) === records.length, "Imported row count mismatch.");
    const keys = fields.split(",");
    for (const record of records) {
      const [[row]] = await db.execute(
        "SELECT " + fields + " FROM " + table + " WHERE " + keys[0] + "=?",
        [record[0]],
      );
      requireCondition(
        row &&
          keys.every((key, index) => {
            const expected = record[index];
            if (typeof expected === "boolean") return Number(expected) === row[key];
            if (expected && (key.endsWith("_at") || key === "banned_until")) {
              const [date, fraction = ""] = expected.split(".");
              return row[key] === date + "." + fraction.padEnd(6, "0");
            }
            return row[key] === expected;
          }),
        "Imported data differs from export.",
      );
    }
  }
}
async function main() {
  const [mode, file, ...extra] = process.argv.slice(2);
  requireCondition(
    !extra.length && (mode === "--target" ? !file : ["--check", "--apply"].includes(mode) && file),
    "Use --target, --check <absolute file> or --apply <absolute file>.",
  );
  requireCondition(
    process.env.MYSQL_HOST === "127.0.0.1" &&
      process.env.MYSQL_PORT === "34078" &&
      process.env.MYSQL_DATABASE === "bigfox_pulse_dev",
    "Set the dedicated loopback development target.",
  );
  const rows = file ? importRows(await readSnapshot(file)) : null;
  const counts = await inspectTarget(pool);
  console.log("Target counts", counts);
  if (!rows) return;
  requireCondition(
    Object.values(counts).every((n) => n === 0),
    "Account and branch tables must be empty.",
  );
  console.log(
    "Validated counts",
    Object.fromEntries(rows.map(([table, , records]) => [table, records.length])),
  );
  if (mode === "--check") return;
  await transaction(async (db) => {
    const current = await inspectTarget(db);
    requireCondition(
      Object.values(current).every((n) => n === 0),
      "Target changed during preflight.",
    );
    await applySnapshot(db, rows);
  });
  console.log("Committed and verified local account import.");
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    // Driver and parser errors can include email addresses, SQL values or hashes.
    console.error(
      "Account import stopped. Check the local target, export format and relationships.",
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
