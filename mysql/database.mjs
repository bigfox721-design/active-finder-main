import mysql from "mysql2/promise";
import catalog from "./tables.json" with { type: "json" };
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

export const tables = catalog;
export const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || "localhost",
  port: Number(process.env.MYSQL_PORT || 3306),
  database: process.env.MYSQL_DATABASE,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  charset: "utf8mb4",
  timezone: "Z",
  dateStrings: true,
  decimalNumbers: false,
  connectionLimit: 5,
  supportBigNumbers: true,
  bigNumberStrings: true,
});
export async function maintenanceActive(db) {
  const [rows] = await db.query(
    "SELECT 1 FROM system_maintenance WHERE status IN ('running','storage_pending','storage_failed') LIMIT 1",
  );
  return rows.length > 0;
}

// The named mutex closes the race between checking maintenance and committing
// a write. The durable row remains authoritative after a process restart.
export async function transaction(fn, mode = "write") {
  const db = await pool.getConnection();
  const gate = "bigfox:" + process.env.MYSQL_DATABASE;
  let locked = false;
  try {
    if (mode !== "read") {
      const [[row]] = await db.execute("SELECT GET_LOCK(?,?) AS acquired", [
        gate, mode === "maintenance" ? 0 : 5,
      ]);
      locked = Number(row.acquired) === 1;
      if (!locked) throw Object.assign(Error("Another operation is in progress."), {status:409});
    }
    await db.query("SET time_zone = '+00:00'");
    await db.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await db.beginTransaction();
    if (mode === "write" && await maintenanceActive(db))
      throw Object.assign(Error("Maintenance in progress"), {status: 423});
    const data = await fn(db);
    await db.commit();
    return data;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    try {
      if (locked) await db.execute("SELECT RELEASE_LOCK(?)", [gate]);
      db.release();
    } catch {
      db.destroy();
    }
  }
}
export const digest = (token) => createHash("sha256").update(token).digest();
export const enabledAccount = `a.email_confirmed_at IS NOT NULL AND a.deleted_at IS NULL
  AND (a.banned_until IS NULL OR a.banned_until <= UTC_TIMESTAMP(6))
  AND a.is_anonymous=0 AND a.is_sso_user=0 AND a.mfa_required=0
  AND a.password_hash IS NOT NULL AND a.email IS NOT NULL`;
const activeProfile = `u.role IN ('manager','user','purchase','accounts','quality')
  AND (u.role='manager' OR u.branch_id IS NOT NULL)`;
export async function identity(token, db = pool) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const [rows] = await db.execute(
    `SELECT u.id,u.email,u.role,u.branch_id,s.selected_branch_id
    FROM app_sessions a JOIN users u ON u.id=a.user_id
    JOIN app_accounts c ON c.id=u.id
    LEFT JOIN user_branch_selection s ON s.user_id=u.id
    WHERE a.token_hash=? AND a.expires_at>UTC_TIMESTAMP(6)
    AND ${enabledAccount.replaceAll("a.", "c.")} AND ${activeProfile}
    ${db === pool ? "" : "FOR UPDATE"}`,
    [digest(token)],
  );
  return rows[0] ?? null;
}
export async function login(email, password) {
  if (
    typeof email !== "string" ||
    typeof password !== "string" ||
    Buffer.byteLength(password) > 72 ||
    !password
  )
    return null;
  const [rows] = await pool.execute(
    `SELECT a.id,a.email,a.password_hash FROM app_accounts a JOIN users u ON u.id=a.id
    WHERE a.email=? AND ${enabledAccount} AND ${activeProfile}`,
    [email.trim().toLowerCase()],
  );
  const account = rows[0];
  // Equalize the bcrypt work for unknown or disabled accounts.
  const match = await bcrypt.compare(password, account?.password_hash ?? dummyPassword);
  if (!account || !match) return null;
  const token = randomBytes(32).toString("hex");
  const created = await transaction(async (db) => {
    const [[current]] = await db.execute(
      `SELECT a.id FROM app_accounts a JOIN users u ON u.id=a.id
      WHERE a.id=? AND a.password_hash=? AND ${enabledAccount} AND ${activeProfile} FOR UPDATE`,
      [account.id, account.password_hash],
    );
    if (!current) return false;
    await db.execute("INSERT INTO app_sessions VALUES (?,?,UTC_TIMESTAMP(6)+INTERVAL 12 HOUR)", [
      digest(token),
      account.id,
    ]);
    return true;
  }, "session");
  if (!created) return null;
  return {
    access_token: token,
    expires_at: Math.floor(Date.now() / 1000) + 43200,
    user: { id: account.id, email: account.email },
  };
}
const dummyPassword = bcrypt.hashSync(randomBytes(32).toString("hex"), 12);
export function encode(type, value) {
  if (value == null) return null;
  if (type === "jsonb" || type === "ARRAY") return JSON.stringify(value);
  if (type === "timestamp with time zone") {
    if (typeof value === "string") {
      const utc = value.match(
        /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d{1,6})?(?:Z|\+00(?::?00)?)?$/,
      );
      if (utc) return utc[1] + " " + utc[2] + (utc[3] ?? "");
    }
    return new Date(value).toISOString().slice(0, -1).replace("T", " ");
  }
  if (typeof value === "object") throw new Error("Invalid field value");
  return value;
}
export function decode(type, value) {
  if (value == null) return null;
  if (type === "boolean") return !!value;
  if (type === "numeric" || type === "bigint") {
    const n = Number(value);
    const normalized = String(value)
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "");
    return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER && String(n) === normalized
      ? n
      : value;
  }
  if (type === "timestamp with time zone") return value.replace(" ", "T") + "Z";
  if ((type === "jsonb" || type === "ARRAY") && typeof value === "string") return JSON.parse(value);
  return value;
}
