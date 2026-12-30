import nodemailer from "nodemailer";
import { pathToFileURL } from "node:url";

export function summary(items) {
  const lines = ["Products below target", ""];
  for (const [branch, rows] of Map.groupBy(items, (item) => item.branch)) {
    const total = rows.reduce((sum, row) => sum + row.target - row.completed, 0);
    lines.push(branch + " • Shortfall " + total);
    for (const row of rows) {
      lines.push(
        row.product +
          " — completed " +
          row.completed +
          " of " +
          row.target +
          " (short by " +
          (row.target - row.completed) +
          ")",
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function rpc(name, args = {}) {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  if (!SUPABASE_URL || !key) throw new Error("Missing Supabase credentials");
  const res = await fetch(new URL("/rest/v1/rpc/" + name, SUPABASE_URL), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(name + " failed with HTTP " + res.status);
  return res.status === 204 ? null : res.json();
}

async function send(config, message) {
  const transport = nodemailer.createTransport({
    host: config.smtp_host,
    port: config.smtp_port,
    secure: config.smtp_secure || config.smtp_port === 465,
    requireTLS: true,
    auth: {
      user: config.smtp_email,
      pass:
        config.smtp_host.toLowerCase() === "smtp.gmail.com"
          ? config.smtp_password.replace(/\s/g, "")
          : config.smtp_password,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  await transport.sendMail(message);
}

export async function run(call = rpc, deliver = send) {
  await call("queue_production_alerts");
  let failures = 0;
  for (let i = 0; i < 100; i++) {
    const claim = await call("claim_production_alert");
    if (!claim) break;
    const { job, items, smtp } = claim;
    if (!items) continue;
    let failure = null;
    try {
      if (!smtp) throw new Error("Missing SMTP");
      await deliver(smtp, {
        from: smtp.smtp_email,
        to: job.recipient,
        subject: "BigFox production shortfalls • " + job.report_day + " IST",
        text: summary(items),
      });
    } catch (error) {
      failure = !smtp ? "NO_SMTP" : error.code === "EAUTH" ? "AUTH_FAILED" : "SEND_FAILED";
      failures++;
    }
    await call("finish_production_alert", {
      owner_id: job.user_id,
      day_key: job.report_day,
      address: job.recipient,
      attempt: job.attempts,
      failure,
    });
  }
  if (failures) throw new Error(failures + " delivery attempts failed. Check Settings.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
