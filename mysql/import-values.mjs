import { encode } from "./database.mjs";

export const accountQuery = `SELECT a.id,a.email,a.encrypted_password,a.created_at,a.email_confirmed_at,
  a.banned_until,a.deleted_at,a.is_sso_user,a.is_anonymous,
  EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=a.id AND f.status='verified') AS mfa_required
  FROM auth.users a`;

export function accountValues(account) {
  const date = (value) => encode("timestamp with time zone", value);
  const hash = account.encrypted_password || null;
  if (hash && !/^\$2[aby]\$\d{2}\$[.\/A-Za-z0-9]{53}$/.test(hash))
    throw Error("Unsupported password format");
  return [
    account.id,
    account.email?.trim().toLowerCase() || null,
    hash,
    date(account.created_at),
    date(account.email_confirmed_at),
    date(account.banned_until),
    date(account.deleted_at),
    account.is_sso_user,
    account.is_anonymous,
    account.mfa_required,
  ];
}

export function importedValue(column, value) {
  if (value == null) return null;
  if (column.type === "jsonb") return value;
  if (column.type === "numeric") {
    const [whole, fraction = ""] = String(value).replace(/^-/, "").split(".");
    const scale = column.scale ?? 30,
      precision = column.precision ?? 65;
    if (
      whole.replace(/^0+/, "").length > precision - scale ||
      fraction.replace(/0+$/, "").length > scale
    )
      throw Error("Decimal value exceeds target precision");
  }
  return encode(column.type, value);
}
