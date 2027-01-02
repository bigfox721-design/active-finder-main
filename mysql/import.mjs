import pg from "pg";
import { pool, tables, transaction } from "./database.mjs";
import { accountQuery, accountValues, importedValue } from "./import-values.mjs";
import { verifyBranchReferences } from "./permissions.mjs";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { sourceConnection } from "./export-accounts.mjs";
import { createHash } from "node:crypto";

const preflight = process.argv[2] === "--preflight";
const local = process.argv[2] === "--local";
const sourceTypes = {
  getTypeParser(oid, format) {
    // Keep timestamps, dates, JSON numbers and decimals in their source representation.
    return [1082, 1114, 1184, 114, 3802, 1700, 20].includes(oid)
      ? (value) => value
      : pg.types.getTypeParser(oid, format);
  },
};
let source;
const quote = (name) => "\x60" + name + "\x60";
const catalog = JSON.parse(
  readFileSync(new URL("catalog.json", import.meta.url), "utf8").replace(/^\uFEFF/, ""),
);
const names = catalog.filter((t) => t.table_type === "BASE TABLE").map((t) => t.table_name);
let stage = "connection";
try {
  if (process.argv.length > 2 && ((!preflight && !local) || process.argv.length !== 3))
    throw Error("Unexpected arguments");
  if (
    local &&
    (process.env.MYSQL_HOST !== "127.0.0.1" ||
      process.env.MYSQL_PORT !== "34078" ||
      process.env.MYSQL_DATABASE !== "bigfox_pulse_dev")
  )
    throw Error("Unexpected local target");
  if (!process.env.SOURCE_DATABASE_URL?.trim()) {
    console.error("SOURCE_DATABASE_URL is missing. No source connection attempted.");
    throw Error("Missing connection");
  }
  const ref = readFileSync(
    new URL("../supabase/.temp/project-ref", import.meta.url),
    "utf8",
  ).trim();
  if (
    !preflight &&
    (process.env.SUPABASE_URL?.replace(/\/$/, "") !== "https://" + ref + ".supabase.co" ||
      !process.env.SUPABASE_SECRET_KEY)
  )
    throw Error("Storage configuration mismatch");
  const storage = preflight
    ? null
    : createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
  source = sourceConnection(sourceTypes);
  await source.connect();
  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await source.query("SET LOCAL statement_timeout = '30s'");
  await source.query("SET LOCAL TIME ZONE 'UTC'");
  await source.query("SET LOCAL DateStyle = 'ISO, YMD'");
  stage = "source schema coverage";
  const live = await source.query(`SELECT c.relname AS table_name, a.attname AS column_name
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped`);
  const available = new Set(live.rows.map((row) => row.table_name + "." + row.column_name));
  const unmapped = live.rows.filter(
    ({ table_name, column_name }) =>
      !names.includes(table_name) || !Object.hasOwn(tables[table_name].columns, column_name),
  );
  const missing = catalog
    .filter((t) => names.includes(t.table_name))
    .flatMap((t) =>
      t.columns.map((c) => t.table_name + "." + c.name).filter((key) => !available.has(key)),
    );
  if (unmapped.length || missing.length) {
    console.error(
      "Unmapped source fields:",
      unmapped.length,
      "Missing catalog fields:",
      missing.length,
    );
    throw Error("Schema mismatch");
  }
  stage = "source account and branch checks";
  const accounts = await source.query(accountQuery);
  for (const account of accounts.rows) accountValues(account);
  const {
    rows: [{ unassigned }],
  } = await source.query(
    "SELECT count(*) AS unassigned FROM public.users WHERE role<>'manager' AND branch_id IS NULL",
  );
  const files = await source.query("SELECT bucket_id,name,metadata FROM storage.objects");
  const bucketCount = await source.query("SELECT count(*) AS n FROM storage.buckets");
  console.log(
    "Source tables:",
    names.length,
    "Auth accounts:",
    accounts.rowCount,
    "Unassigned non-managers:",
    unassigned,
    "Buckets:",
    bucketCount.rows[0].n,
    "Objects:",
    files.rowCount,
  );
  if (preflight) {
    for (const name of names) {
      const result = await source.query("SELECT count(*) AS n FROM public." + name);
      console.log(name, result.rows[0].n);
    }
    console.log("Read-only preflight finished. No target writes.");
  } else {
    const target = await pool.getConnection();
    try {
      stage = "target validation";
      if (local) {
        const [[info]] = await target.query(
          "SELECT DATABASE() db, @@bind_address host, @@port port",
        );
        if (
          info.db !== "bigfox_pulse_dev" ||
          info.host !== "127.0.0.1" ||
          Number(info.port) !== 34078
        )
          throw Error("Unexpected local target");
      }
      for (const name of [
        ...Object.keys(tables).filter((name) => !tables[name].view),
        "purchase_sequences",
        "purchase_operations",
        "app_accounts",
        "app_sessions",
        "app_password_resets",
        // Local login tests create rate-limit rows. Preserve those counters in place.
        ...(!local ? ["app_auth_limits"] : []),
        "app_files",
      ]) {
        const [[row]] = await target.query("SELECT COUNT(*) n FROM " + quote(name));
        if (Number(row.n) !== 0) throw Error("Target must be empty");
      }
    } finally {
      target.release();
    }
    const references = Object.entries(tables).flatMap(([name, table]) =>
      table.references.map((r) => [name, r.local, r.table, r.remote]),
    );
    let totalRows = 0;
    await transaction(async (db) => {
      await db.query("SET FOREIGN_KEY_CHECKS=0");
      try {
        stage = "accounts";
        for (const u of accounts.rows) {
          await db.execute(
            "INSERT INTO app_accounts (id,email,password_hash,created_at,email_confirmed_at,banned_until,deleted_at,is_sso_user,is_anonymous,mfa_required) VALUES (?,?,?,?,?,?,?,?,?,?)",
            accountValues(u),
          );
        }
        const [[accountCount]] = await db.query("SELECT COUNT(*) n FROM app_accounts");
        if (Number(accountCount.n) !== accounts.rowCount) throw Error("Account count mismatch");
        for (const account of accounts.rows) {
          const [[saved]] = await db.execute("SELECT password_hash FROM app_accounts WHERE id=?", [
            account.id,
          ]);
          if (!saved || saved.password_hash !== (account.encrypted_password || null))
            throw Error("Account credential mismatch");
        }
        for (const name of names) {
          stage = name;
          const columns = [...catalog.find((t) => t.table_name === name).columns];
          for (const [field, type] of Object.entries(tables[name].columns)) {
            if (available.has(name + "." + field) && !columns.some((c) => c.name === field))
              columns.push({ name: field, type });
          }
          const fields = columns.map((c) => c.name);
          const query =
            "SELECT " + fields.map((c) => '"' + c + '"').join(",") + " FROM public." + name;
          const result = await source.query(query);
          const insert =
            "INSERT INTO " +
            quote(name) +
            " (" +
            fields.map(quote).join(",") +
            ") VALUES (" +
            fields.map(() => "?").join(",") +
            ")";
          for (const row of result.rows)
            await db.execute(
              insert,
              columns.map((c) => importedValue(c, row[c.name])),
            );
          const [[count]] = await db.query("SELECT COUNT(*) n FROM " + quote(name));
          if (Number(count.n) !== result.rowCount) throw Error("Count mismatch");
          totalRows += result.rowCount;
        }
        stage = "foreign keys";
        for (const [child, columns, parent, refs] of references) {
          const join = columns
            .map((key, i) => "c." + quote(key) + "=p." + quote(refs[i]))
            .join(" AND ");
          const present = columns.map((k) => "c." + quote(k) + " IS NOT NULL").join(" AND ");
          const [missing] = await db.query(
            "SELECT 1 FROM " +
              quote(child) +
              " c LEFT JOIN " +
              quote(parent) +
              " p ON " +
              join +
              " WHERE " +
              present +
              " AND p." +
              quote(refs[0]) +
              " IS NULL LIMIT 1",
          );
          if (missing.length) throw Error("Orphan reference");
        }
        stage = "branch references";
        await verifyBranchReferences(db);
        stage = "attachments";
        for (const file of files.rows) {
          const { data, error } = await storage.storage.from(file.bucket_id).download(file.name);
          const metadata =
            typeof file.metadata === "string" ? JSON.parse(file.metadata) : file.metadata;
          if (error || (metadata?.size != null && data.size !== Number(metadata.size)))
            throw Error("Attachment transfer failed");
          const bytes = Buffer.from(await data.arrayBuffer());
          await db.execute("INSERT INTO app_files VALUES (?,?,?,?)", [
            file.bucket_id,
            file.name,
            data.type || "application/octet-stream",
            bytes,
          ]);
          const [[stored]] = await db.execute(
            "SELECT SHA2(content,256) digest FROM app_files WHERE bucket=? AND path=?",
            [file.bucket_id, file.name],
          );
          if (stored?.digest !== createHash("sha256").update(bytes).digest("hex"))
            throw Error("Attachment digest mismatch");
        }
        const [[fileCount]] = await db.query("SELECT COUNT(*) n FROM app_files");
        if (Number(fileCount.n) !== files.rowCount) throw Error("File count mismatch");
      } finally {
        await db.query("SET FOREIGN_KEY_CHECKS=1");
      }
    });
    console.log(
      "Committed and checked",
      names.length,
      "tables,",
      totalRows,
      "public rows,",
      accounts.rowCount,
      "accounts and",
      files.rowCount,
      "attachments.",
    );
  }
} catch (error) {
  console.error("Import failed during " + stage + " (" + (error.code || "validation error") + ")");
  process.exitCode = 1;
} finally {
  await source?.end();
  await pool.end();
}
