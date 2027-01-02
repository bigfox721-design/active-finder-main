import { transaction, enabledAccount } from "./database.mjs";

export function delivery(name, args) {
  return transaction(async (db) => {
    if (name === "queue_production_alerts") {
      const [settings] =
        await db.query(`SELECT s.user_id,s.recipients,DATE(t.local_time) AS report_day
        FROM production_alert_settings s JOIN users u ON u.id=s.user_id JOIN app_accounts a ON a.id=u.id AND ${enabledAccount}
        CROSS JOIN (SELECT UTC_TIMESTAMP(6)+INTERVAL 330 MINUTE AS local_time) t
        WHERE s.enabled AND u.role='manager' AND DATE(t.local_time)>=s.configured_on AND TIME(t.local_time)>=s.check_at
        UNION ALL
        SELECT s.user_id,s.recipients,DATE(t.local_time)-INTERVAL 1 DAY
        FROM production_alert_settings s JOIN users u ON u.id=s.user_id JOIN app_accounts a ON a.id=u.id AND ${enabledAccount}
        CROSS JOIN (SELECT UTC_TIMESTAMP(6)+INTERVAL 330 MINUTE AS local_time) t
        WHERE s.enabled AND u.role='manager' AND DATE(t.local_time)-INTERVAL 1 DAY>=s.configured_on AND TIME(t.local_time)<s.check_at`);
      for (const row of settings) {
        const emails =
          typeof row.recipients === "string" ? JSON.parse(row.recipients) : row.recipients;
        for (const address of emails)
          await db.execute(
            "INSERT INTO production_alert_deliveries(user_id,report_day,recipient) VALUES(?,?,?) ON DUPLICATE KEY UPDATE recipient=recipient",
            [row.user_id, row.report_day, address],
          );
      }
      return;
    }
    if (name === "claim_production_alert") {
      await db.query(`UPDATE production_alert_deliveries SET status='failed',error_code=IF(attempts>=3,'TIMEOUT','EXPIRED'),updated_at=UTC_TIMESTAMP(6)
        WHERE status IN ('sending','pending') AND due_at<=UTC_TIMESTAMP(6) AND (attempts>=3 OR report_day<DATE(UTC_TIMESTAMP(6)+INTERVAL 330 MINUTE)-INTERVAL 1 DAY)`);
      const [[job]] =
        await db.query(`SELECT d.* FROM production_alert_deliveries d JOIN production_alert_settings s USING(user_id)
        JOIN users u ON u.id=d.user_id JOIN app_accounts a ON a.id=u.id AND ${enabledAccount}
        WHERE s.enabled AND u.role='manager' AND JSON_CONTAINS(s.recipients,JSON_QUOTE(d.recipient))
        AND d.status IN ('pending','sending') AND d.attempts<3 AND d.due_at<=UTC_TIMESTAMP(6)
        ORDER BY d.due_at,d.recipient LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!job) return null;
      const [items] = await db.execute(
        `SELECT b.name branch,p.name product,e.target_qty target,e.completed_qty completed
        FROM production_entries e JOIN products p ON p.id=e.product_id JOIN branches b ON b.id=COALESCE(e.branch_id,p.branch_id)
        WHERE e.entry_date=? AND e.target_qty>e.completed_qty AND e.target_qty>0 ORDER BY b.name,p.name`,
        [job.report_day],
      );
      const [[smtp]] = await db.execute("SELECT * FROM smtp_config WHERE user_id=?", [job.user_id]);
      await db.execute(
        `UPDATE production_alert_deliveries SET status=?,attempts=attempts+1,due_at=UTC_TIMESTAMP(6)+INTERVAL 10 MINUTE,updated_at=UTC_TIMESTAMP(6),error_code=NULL
        WHERE user_id=? AND report_day=? AND recipient=?`,
        [items.length ? "sending" : "skipped", job.user_id, job.report_day, job.recipient],
      );
      return {
        job: { ...job, attempts: job.attempts + 1 },
        items: items.length ? items : null,
        smtp,
      };
    }
    if (name === "finish_production_alert") {
      const { owner_id, day_key, address, attempt, failure } = args;
      const status = !failure ? "sent" : attempt >= 3 ? "failed" : "pending";
      const [result] = await db.execute(
        `UPDATE production_alert_deliveries SET status=?,error_code=?,updated_at=UTC_TIMESTAMP(6),due_at=UTC_TIMESTAMP(6)+INTERVAL ? MINUTE
        WHERE user_id=? AND report_day=? AND recipient=? AND attempts=? AND status='sending'`,
        [status, failure, attempt * 10, owner_id, day_key, address, attempt],
      );
      if (result.affectedRows !== 1) throw Error("Stale delivery claim");
      return;
    }
    throw Error("Unknown alert operation");
  });
}
