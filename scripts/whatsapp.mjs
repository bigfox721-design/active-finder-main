import { pathToFileURL } from "node:url";
import { transaction, pool } from "../mysql/database.mjs";

async function claim() {
  return transaction(async (db) => {
    const [[job]] = await db.query(`SELECT q.*,w.phone_number_id,w.api_key FROM whatsapp_queue q
 JOIN whatsapp_config w ON w.branch_id=q.branch_id AND w.is_active AND w.provider='meta'
 WHERE q.status='pending' AND q.scheduled_at<=UTC_TIMESTAMP(6) AND q.attempts<q.max_attempts
 AND (EXISTS (SELECT 1 FROM whatsapp_contacts c WHERE c.branch_id=q.branch_id AND c.phone_number=q.recipient_phone AND c.is_active)
 OR (q.message_type='purchase_order' AND EXISTS (
 SELECT 1 FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id
 WHERE o.id=q.reference_id AND o.branch_id=q.branch_id AND o.status<>'cancelled' AND s.status='active' AND TRIM(s.phone)=q.recipient_phone)))
 ORDER BY q.scheduled_at,q.id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) return null;
    await db.execute("UPDATE whatsapp_queue SET status='sending',attempts=attempts+1 WHERE id=?", [
      job.id,
    ]);
    return job;
  });
}

export async function processWhatsApp(send = fetch, version = process.env.META_API_VERSION) {
  if (!/^v\d+\.\d+$/.test(version))
    throw Error("Set META_API_VERSION to the supported Meta Graph API version.");
  for (let i = 0; i < 100; i++) {
    const job = await claim();
    if (!job) break;
    let external = null,
      failure = "DELIVERY_UNCERTAIN",
      retry = false;
    try {
      if (
        !/^\d{5,30}$/.test(job.phone_number_id) ||
        !/^\+?[1-9]\d{7,14}$/.test(job.recipient_phone)
      ) {
        failure = "INVALID_CONFIGURATION";
      } else {
        const result = await send(
          "https://graph.facebook.com/" + version + "/" + job.phone_number_id + "/messages",
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(15000),
            headers: { Authorization: "Bearer " + job.api_key, "Content-Type": "application/json" },
            body: JSON.stringify({
              messaging_product: "whatsapp",
              to: job.recipient_phone.replace(/^\+/, ""),
              type: "text",
              text: { body: job.message_content },
            }),
          },
        );
        if (result.ok) {
          external = (await result.json()).messages?.[0]?.id;
          if (typeof external === "string" && external.length) failure = null;
          else external = null;
        } else {
          retry = result.status === 429;
          failure = "HTTP_" + result.status;
        }
      }
    } catch {
      // A timed-out provider request may have been accepted. Review before retrying.
    }
    const status = !failure
      ? "sent"
      : retry && job.attempts + 1 < job.max_attempts
        ? "pending"
        : "failed";
    await transaction(async (db) => {
      const [result] = await db.execute(
        `UPDATE whatsapp_queue SET status=?,external_id=?,error_message=?,
 sent_at=IF(?='sent',UTC_TIMESTAMP(6),NULL),scheduled_at=UTC_TIMESTAMP(6)+INTERVAL 10 MINUTE
 WHERE id=? AND status='sending' AND attempts=?`,
        [status, external, failure, status, job.id, job.attempts + 1],
      );
      if (result.affectedRows !== 1) throw Error("WhatsApp claim is stale.");
      await db.execute(
        `INSERT INTO whatsapp_logs(queue_id,recipient_phone,recipient_name,message_type,message_content,status,external_id,error_message)
 VALUES(?,?,?,?,?,?,?,?)`,
        [
          job.id,
          job.recipient_phone,
          job.recipient_name,
          job.message_type,
          job.message_content,
          status,
          external,
          failure,
        ],
      );
    });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await processWhatsApp();
  } finally {
    await pool.end();
  }
}
