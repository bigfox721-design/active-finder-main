import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import nodemailer from "nodemailer";
import { digest, enabledAccount, pool, transaction } from "./database.mjs";

const windowMinutes = 15;
export async function limitAuth(action, email, peer) {
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  const scopes = [[digest(action + ":peer:" + peer), action === "login" ? 60 : 20]];
  if (normalized)
    scopes.push([digest(action + ":account:" + normalized), action === "login" ? 8 : 3]);
  return transaction(async (db) => {
    for (const [key, max] of scopes) {
      await db.execute(
        `INSERT INTO app_auth_limits VALUES (?,UTC_TIMESTAMP(6),1)
        ON DUPLICATE KEY UPDATE
        attempts=IF(window_start<=UTC_TIMESTAMP(6)-INTERVAL 15 MINUTE,1,LEAST(attempts+1,1000000)),
        window_start=IF(window_start<=UTC_TIMESTAMP(6)-INTERVAL 15 MINUTE,UTC_TIMESTAMP(6),window_start)`,
        [key],
      );
      const [[row]] = await db.execute("SELECT attempts FROM app_auth_limits WHERE scope_hash=?", [
        key,
      ]);
      if (row.attempts > max) return false;
    }
    return true;
  }, "session");
}
export const limitSeconds = windowMinutes * 60;

export async function recoveryMailer() {
  const { APP_ORIGIN, RESET_SMTP_URL, RESET_FROM, BIGFOX_LOCAL_RECOVERY } = process.env;
  if (!APP_ORIGIN) return null;
  const origin = new URL(APP_ORIGIN);
  const local = BIGFOX_LOCAL_RECOVERY === "1" && origin.hostname === "127.0.0.1" &&
    process.env.MYSQL_HOST === "127.0.0.1" && process.env.MYSQL_DATABASE === "bigfox_pulse_dev";
  if (origin.protocol !== "https:" && !local && origin.hostname !== "127.0.0.1") return null;
  if (RESET_SMTP_URL && RESET_FROM)
    return message => nodemailer.createTransport(RESET_SMTP_URL).sendMail(message);
  if (!local || RESET_SMTP_URL || RESET_FROM) return null;
  const [rows] = await pool.query(`SELECT s.smtp_email,s.smtp_password,s.smtp_host,s.smtp_port
    FROM smtp_config s JOIN users u ON u.id=s.user_id JOIN app_accounts a ON a.id=u.id
    WHERE u.role='manager' AND ${enabledAccount} LIMIT 2`);
  if (rows.length !== 1) return null;
  const config = rows[0];
  if (config.smtp_host.toLowerCase() !== "smtp.gmail.com" || ![465,587].includes(config.smtp_port)) return null;
  const pass = config.smtp_password.replace(/\s/g,"");
  if (pass.length !== 16) return null;
  return message => nodemailer.createTransport({
    host:"smtp.gmail.com", port:config.smtp_port, secure:config.smtp_port===465, requireTLS:true,
    auth:{user:config.smtp_email,pass}, connectionTimeout:15000, socketTimeout:30000,
  }).sendMail({...message,from:config.smtp_email});
}

export async function sendReset(
  email,
  send = (message) => nodemailer.createTransport(process.env.RESET_SMTP_URL).sendMail(message),
) {
  const [[account]] = await pool.execute(
    `SELECT a.id,a.email FROM app_accounts a JOIN users u ON a.id=u.id WHERE a.email=? AND ${enabledAccount}`,
    [email.trim().toLowerCase()],
  );
  if (!account) return;
  const key = randomBytes(32).toString("hex");
  await transaction(db => db.execute(
    "INSERT INTO app_password_resets VALUES (?,?,UTC_TIMESTAMP(6)+INTERVAL 30 MINUTE) ON DUPLICATE KEY UPDATE token_hash=VALUES(token_hash),expires_at=VALUES(expires_at)",
    [account.id, digest(key)],
  ));
  const url = new URL("/reset-password", process.env.APP_ORIGIN);
  url.hash = key;
  try {
    await send({
      from: process.env.RESET_FROM,
      to: account.email,
      subject: "Reset your BigFox Pulse password",
      text: "Use this link within 30 minutes to reset your password.\n" + url,
    });
  } catch (error) {
    await transaction(db => db.execute("DELETE FROM app_password_resets WHERE token_hash=?", [digest(key)]));
    throw error;
  }
}
export async function resetPassword(key, password) {
  if (
    typeof key !== "string" ||
    !/^[a-f0-9]{64}$/.test(key) ||
    typeof password !== "string" ||
    password.length < 6 ||
    Buffer.byteLength(password) > 72
  )
    return false;
  const [[candidate]] = await pool.execute(
    "SELECT user_id FROM app_password_resets WHERE token_hash=? AND expires_at>UTC_TIMESTAMP(6)",
    [digest(key)],
  );
  if (!candidate) return false;
  const hash = await bcrypt.hash(password, 12);
  return transaction(async (db) => {
    const [[account]] = await db.execute(
      `SELECT a.id FROM app_accounts a JOIN users u ON u.id=a.id WHERE a.id=? AND ${enabledAccount} FOR UPDATE`,
      [candidate.user_id],
    );
    if (!account) return false;
    const [record] = await db.execute(
      "DELETE FROM app_password_resets WHERE user_id=? AND token_hash=? AND expires_at>UTC_TIMESTAMP(6)",
      [account.id, digest(key)],
    );
    if (!record.affectedRows) return false;
    await db.execute("UPDATE app_accounts SET password_hash=? WHERE id=?", [hash, account.id]);
    await db.execute("DELETE FROM app_sessions WHERE user_id=?", [account.id]);
    return true;
  });
}
