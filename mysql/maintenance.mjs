import { randomUUID, createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { identity, transaction } from "./database.mjs";
import { check } from "./permissions.mjs";
import { preparePlan, applyPlan } from "./reset-plan.mjs";
import { dumpDatabase, verifyDump } from "./maintenance-backup.mjs";
const env = process.env;
const fixture = () =>
  env.BIGFOX_RESET_TEST === "1" &&
  env.MYSQL_HOST === "127.0.0.1" &&
  env.MYSQL_PORT === "34317" &&
  /^phase_reset_\d+$/.test(env.MYSQL_DATABASE) &&
  env.MYSQL_USER === "root" &&
  !env.MYSQL_PASSWORD &&
  process.platform === "win32";

async function verifyFixture(db) {
  const [[target]] = await db.query(
    "SELECT DATABASE() AS name,@@port AS port,@@datadir AS directory",
  );
  check(
    target.name === env.MYSQL_DATABASE &&
      Number(target.port) === 34317 &&
      resolve(target.directory) === resolve(env.TEMP, "BigfoxReset20261231"),
    "Unverified reset environment.",
  );
}

async function backup(operationId) {
  const base = resolve(env.LOCALAPPDATA, "BigFoxPulse-Account-Exports");
  const bin = resolve(env.TEMP, "mariadb-11.4.5-winx64", "bin");
  check(
    resolve(env.BIGFOX_RESET_BACKUP) === base && resolve(env.BIGFOX_RESET_BIN) === bin,
    "Unverified backup configuration.",
  );
  return dumpDatabase({ base, bin }, env.MYSQL_DATABASE, operationId);
}

async function active(db) {
  const [rows] = await db.query(
    "SELECT operation,operation_id,owner_user_id,fencing_token,status,expires_at,expires_at<=UTC_TIMESTAMP(6) AS expired,details FROM system_maintenance WHERE status IN ('running','storage_pending','storage_failed') ORDER BY fencing_token DESC",
  );
  check(rows.length <= 1, "Conflicting maintenance records require review.");
  return rows[0];
}

function status(row, user) {
  if (!row) return { enabled: true, status: "idle" };
  const owned = row.owner_user_id === user.id;
  const details = row.details;
  return {
    enabled: true,
    status: row.status,
    owned,
    expired: Boolean(row.expired),
    expiresAt: row.expires_at,
    operationId: row.operation_id,
    fencingToken: String(row.fencing_token),
    summary: owned && !row.expired ? details.summary : undefined,
    backupVerified: Boolean(details.backup),
  };
}

async function finish(db, row, state, reason) {
  const [result] = await db.execute(
    "UPDATE system_maintenance SET status=?,expires_at=UTC_TIMESTAMP(6),details=JSON_SET(details,'$.outcome',?) WHERE operation_id=? AND fencing_token=? AND status='running'",
    [state, reason, row.operation_id, row.fencing_token],
  );
  check(result.affectedRows === 1, "Maintenance lock changed.");
}

async function acquire(db, user, action) {
  const id = randomUUID();
  await db.execute(
    "INSERT INTO system_maintenance (operation,operation_id,owner_user_id,status,expires_at,details) VALUES ('clear_all_data',?,?,'running',UTC_TIMESTAMP(6)+INTERVAL 30 MINUTE,?)",
    [
      id,
      user.id,
      JSON.stringify({
        reason: action === "prepare" ? "Business reset preview" : "Manager maintenance",
      }),
    ],
  );
  return active(db);
}

async function prepare(db, row, user) {
  const [[root]] = await db.query(
    "SELECT IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='bigfox_sales_orders' AND COLUMN_NAME='root_order_id'",
  );
  const [[guards]] = await db.query(
    "SELECT COUNT(*) AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE='bigfox_sales_orders' AND ACTION_TIMING='BEFORE' AND ((TRIGGER_NAME='bigfox_root_required_insert' AND EVENT_MANIPULATION='INSERT') OR (TRIGGER_NAME='bigfox_root_required_update' AND EVENT_MANIPULATION='UPDATE'))",
  );
  check(root?.nullable === "YES" && Number(guards.n) === 2, "Reset schema is unavailable.");
  const plan = await preparePlan(db);
  const evidence = await backup(row.operation_id);
  const details = {
    reason: "Business reset preview",
    summary: plan.summary,
    fingerprint: plan.fingerprint,
    backup: evidence,
  };
  await db.execute(
    "UPDATE system_maintenance SET storage_manifest=?,details=? WHERE operation_id=? AND fencing_token=?",
    [JSON.stringify(plan.manifest), JSON.stringify(details), row.operation_id, row.fencing_token],
  );
  return status(await active(db), user);
}

async function execute(db, row) {
  const details = row.details;
  check(details.backup && details.summary, "Run a verified preview first.");
  const file = join(env.BIGFOX_RESET_BACKUP, "reset-" + row.operation_id, "database.sql");
  const evidence = await verifyDump(file);
  check(
    evidence.sha === details.backup.sha && evidence.size === details.backup.size,
    "Backup verification failed.",
  );
  const plan = await preparePlan(db);
  check(plan.fingerprint === details.fingerprint, "Preview changed. Prepare again.");
  const [[lock]] = await db.execute(
    "SELECT operation_id,storage_manifest FROM system_maintenance WHERE operation_id=? AND fencing_token=? AND owner_user_id=? AND status='running' AND expires_at>UTC_TIMESTAMP(6) FOR UPDATE",
    [row.operation_id, row.fencing_token, row.owner_user_id],
  );
  check(
    lock && JSON.stringify(lock.storage_manifest) === JSON.stringify(plan.manifest),
    "Lock or manifest changed.",
  );
  await db.execute(
    "UPDATE system_maintenance SET reset_xact_id=CAST(CONNECTION_ID() AS CHAR) WHERE operation_id=? AND fencing_token=?",
    [row.operation_id, row.fencing_token],
  );
  await applyPlan(db, plan);
  await db.execute(
    "UPDATE system_maintenance SET reset_xact_id=NULL,database_reset_complete=1,database_reset_at=UTC_TIMESTAMP(6) WHERE operation_id=?",
    [row.operation_id],
  );
  await finish(db, row, "completed", "Verified business reset and attachment cleanup");
  return { enabled: true, status: "completed", summary: plan.summary };
}

export async function maintenance(action, token, input) {
  if (!fixture()) {
    check(action === "status", "Reset disabled in this environment.");
    return { enabled: false };
  }
  const result = await transaction(
    async (db) => {
      await verifyFixture(db);
      const user = await identity(token, db);
      check(user?.role === "manager", "Only managers can manage maintenance.");
      let row = await active(db);
      if (action === "status") return status(row, user);
      check(
        !row || row.operation === "clear_all_data",
        "A different maintenance operation is active.",
      );
      if (action === "prepare" || action === "acquire") {
        if (row?.expired && row.status === "running") {
          await finish(db, row, "failed", "Expired lease recovered");
          row = null;
        }
        check(!row, "Maintenance is already active.");
        row = await acquire(db, user, action);
        if (action === "acquire") return status(row, user);
      } else {
        check(
          row &&
            row.status === "running" &&
            row.owner_user_id === user.id &&
            row.operation_id === input.operationId &&
            String(row.fencing_token) === input.fencingToken,
          "Invalid maintenance owner or fence.",
        );
        if (action === "release") {
          await finish(db, row, "released", "Manager released maintenance");
          return { enabled: true, status: "released" };
        }
        check(!row.expired, "Maintenance expired. Prepare again.");
        if (action === "heartbeat") {
          await db.execute(
            "UPDATE system_maintenance SET heartbeat_at=UTC_TIMESTAMP(6),expires_at=UTC_TIMESTAMP(6)+INTERVAL 30 MINUTE WHERE operation_id=?",
            [row.operation_id],
          );
          return status(await active(db), user);
        }
        check(
          action === "execute" && input.confirmPhrase === "DELETE" && input.confirmed === true,
          "Explicit confirmation required.",
        );
        check(row.details.backup && row.details.summary, "Run a verified preview first.");
      }
      await db.query("SAVEPOINT before_reset");
      try {
        return action === "prepare" ? await prepare(db, row, user) : await execute(db, row);
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT before_reset");
        const code = /^[A-Z0-9_]+$/.test(error.code ?? "") ? error.code : "VALIDATION_FAILED";
        await db.execute(
          "UPDATE system_maintenance SET details=JSON_SET(details,'$.failure_code',?),failed_paths=? WHERE operation_id=? AND fencing_token=?",
          [
            code,
            JSON.stringify(error.failedFile ? [error.failedFile] : []),
            row.operation_id,
            row.fencing_token,
          ],
        );
        const reason =
          action === "prepare" ? "Preview or backup failed" : "Reset or attachment cleanup failed";
        await finish(db, row, "failed", reason);
        return { failure: reason + " — no reset committed." };
      }
    },
    action === "status" ? "read" : "maintenance",
  );
  check(!result.failure, result.failure);
  return result;
}
