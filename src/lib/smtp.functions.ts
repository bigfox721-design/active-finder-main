import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import nodemailer from "nodemailer";
import { requireManagerRole } from "@/integrations/supabase/role-middleware";

function smtpPassword(host: string, password: string) {
  if (host.toLowerCase() !== "smtp.gmail.com") return password;
  const normalized = password.replace(/\s/g, "");
  if (normalized.length !== 16) {
    throw new Error(
      "Gmail requires a 16-character App Password. Check the full code and save again.",
    );
  }
  return normalized;
}

const ConfigSchema = z.object({
  smtp_email: z.string().trim().email().max(255),
  smtp_password: z.string().min(1).max(500),
  smtp_host: z.string().trim().min(1).max(255),
  smtp_port: z.number().int().min(1).max(65535),
  smtp_secure: z.boolean().optional().default(false),
});

export const saveSmtpConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => ConfigSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await requireManagerRole(context.supabase, userId);
    const supabase = context.serverDb;
    const { error } = await (supabase as any).from("smtp_config").upsert(
      {
        user_id: userId,
        ...data,
        smtp_password: smtpPassword(data.smtp_host, data.smtp_password),
      },
      { onConflict: "user_id" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const getSmtpConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    await requireManagerRole(context.supabase, userId);
    const supabase = context.serverDb;
    const { data, error } = await (supabase as any)
      .from("smtp_config")
      .select("smtp_email, smtp_host, smtp_port, smtp_secure")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return { config: data ?? null };
  });

export const sendTestEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ to: z.string().trim().email().max(255) }).parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await requireManagerRole(context.supabase, userId);
    const supabase = context.serverDb;
    const { data: cfg, error } = await (supabase as any)
      .from("smtp_config")
      .select("smtp_email, smtp_password, smtp_host, smtp_port, smtp_secure")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!cfg) throw new Error("No SMTP configuration saved. Please save your settings first.");

    const c = cfg as unknown as {
      smtp_email: string;
      smtp_password: string;
      smtp_host: string;
      smtp_port: number;
      smtp_secure: boolean;
    };

    const transporter = nodemailer.createTransport({
      host: c.smtp_host,
      port: c.smtp_port,
      secure: c.smtp_secure || c.smtp_port === 465,
      auth: { user: c.smtp_email, pass: smtpPassword(c.smtp_host, c.smtp_password) },
    });

    try {
      const info = await transporter.sendMail({
        from: c.smtp_email,
        to: data.to,
        subject: "SMTP test email",
        text: "Your SMTP configuration is working correctly.",
        html: "<p>Your <strong>SMTP configuration</strong> is working correctly.</p>",
      });
      return { ok: true, messageId: info.messageId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to send";
      const smtpError = err as { code?: string; responseCode?: number };
      if (smtpError?.code === "EAUTH" || smtpError?.responseCode === 535) {
        throw new Error(
          c.smtp_host.toLowerCase() === "smtp.gmail.com"
            ? "Gmail sign-in failed. Save a new 16-character App Password from the same Google account as your SMTP email, then retry."
            : "SMTP sign-in failed. Check the saved email and password.",
        );
      }
      throw new Error(msg);
    }
  });
