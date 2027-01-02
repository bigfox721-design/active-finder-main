import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import pg from "pg";

const tables = {
  accounts: [
    "auth.users",
    "id email encrypted_password email_confirmed_at banned_until deleted_at is_sso_user is_anonymous aud role created_at updated_at",
  ],
  users: ["public.users", "id name email role branch_id created_at updated_at"],
  branches: ["public.branches", "id name created_at"],
  profiles: ["public.profiles", "id display_name avatar_url created_at updated_at"],
  selections: ["public.user_branch_selection", "user_id selected_branch_id updated_at"],
  factors: ["auth.mfa_factors", "user_id status"],
};
const statusFields = [
  "active",
  "is_active",
  "disabled",
  "is_disabled",
  "disabled_at",
  "status",
  "account_status",
  "deleted_at",
  "banned_until",
  "suspended_at",
  "is_suspended",
  "suspended_until",
];
const expected = 6;
let stage = "arguments";
let connected = false;

const systemErrors = new Map([
  ["ECONNREFUSED", "Connection refused"],
  ["ECONNRESET", "Connection reset"],
  ["ETIMEDOUT", "Connection timed out"],
  ["ENOTFOUND", "Host lookup failed"],
  ["EAI_AGAIN", "Host lookup temporarily unavailable"],
  ["ENETUNREACH", "Network unreachable"],
  ["EHOSTUNREACH", "Host unreachable"],
  ["EACCES", "Access denied"],
  ["EPERM", "Permission denied"],
  ["ENOENT", "Required file or executable missing"],
  ["CERT_HAS_EXPIRED", "TLS certificate expired"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "TLS hostname mismatch"],
  ["SELF_SIGNED_CERT_IN_CHAIN", "Untrusted TLS certificate chain"],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", "Untrusted TLS certificate"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "TLS certificate verification failed"],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "TLS issuer unavailable"],
]);
function describeFailure(error) {
  const code = error?.code;
  if (error instanceof pg.DatabaseError && /^[0-9A-Z]{5}$/.test(code)) {
    // Match known messages locally. Never forward the raw message or its parameters.
    if (code === "XX000") {
      const message = error.message ?? "";
      const categories = [
        [
          /tenant(?:\/user| or user).*not found/i,
          "Pooler could not match the project and database user",
        ],
        [
          /password authentication failed|invalid (?:login )?credentials/i,
          "Database authentication rejected",
        ],
        [
          /unsupported startup parameter|unsupported startup option/i,
          "Pooler rejected a startup setting",
        ],
        [
          /too many connections|max client connections|maximum.*connections/i,
          "Connection limit reached",
        ],
        [
          /circuit breaker|too many authentication attempts/i,
          "Pooler temporarily blocking connections",
        ],
        [/database .*does not exist/i, "Requested database unavailable"],
        [/timeout|timed out/i, "Pooler timeout"],
      ];
      const category = categories.find(([pattern]) => pattern.test(message));
      return "PostgreSQL SQLSTATE XX000 — " + (category?.[1] ?? "Unclassified server error");
    }
    const reasons = {
      42501: "Insufficient database privileges",
      "28P01": "Database authentication rejected",
      28000: "Database authorization rejected",
      "42P01": "Table unavailable",
      42703: "Column unavailable",
      "3D000": "Database unavailable",
      57014: "Query cancelled or statement timeout",
    };
    return "PostgreSQL SQLSTATE " + code + " — " + (reasons[code] ?? "Database error");
  }
  if (systemErrors.has(code)) return code + " — " + systemErrors.get(code);
  if (error?.message === "timeout expired") return "PostgreSQL connection timeout (15 seconds)";
  if (
    error?.message === "The server does not support SSL connections" ||
    error?.message === "There was an error establishing an SSL connection"
  )
    return "PostgreSQL SSL negotiation failed";
  if (typeof code === "string" && /^(ERR_SSL_|ERR_TLS_)/.test(code)) return "TLS handshake failed";
  if (error instanceof URIError || code === "ERR_INVALID_URL") return "Invalid source URL encoding";
  return "Check the failing stage. Raw error details withheld.";
}
const powershell = String.raw`
$ErrorActionPreference = 'Stop'
$step = 'DPAPI initialization'
try {
Add-Type -AssemblyName System.Security
$step = 'Export directory access and ACL'
$dir = Join-Path $env:LOCALAPPDATA 'BigFoxPulse-Account-Exports'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
function Check-Private($path) {
  $acl = Get-Acl -LiteralPath $path
  if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Invalid path'}
  if ($acl.Access.Count -ne 1 -or $acl.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -ne $owner) {throw 'ACL'}
}
Check-Private $dir
if (!(Get-Acl -LiteralPath $dir).AreAccessRulesProtected) {throw 'ACL'}
$dpapi = [Security.Cryptography.ProtectedData]
if ($env:BIGFOX_EXPORT_ACTION -eq 'baseline') {
  $step = 'Baseline access and ACL'
  $file = Join-Path $dir 'accounts-partial-20261231-044622.json.dpapi'
  Check-Private $file
  $step = 'Baseline DPAPI decryption'
  $bytes = $dpapi::Unprotect([IO.File]::ReadAllBytes($file),$null,'CurrentUser')
  $step = 'Baseline JSON structure'
  $previous = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
  [Console]::WriteLine(($previous.records.accounts.id | ConvertTo-Json -Compress))
} elseif ($env:BIGFOX_EXPORT_ACTION -eq 'check') {
  $step = 'DPAPI in-memory test'
  $probe = [byte[]](1,2,3)
  $protected = $dpapi::Protect($probe,$null,'CurrentUser')
  $plain = $dpapi::Unprotect($protected,$null,'CurrentUser')
  if (![Linq.Enumerable]::SequenceEqual([byte[]]$probe,[byte[]]$plain)) {throw 'Integrity'}
  [Console]::WriteLine('DPAPI passed')
} elseif ($env:BIGFOX_EXPORT_ACTION -eq 'save') {
  $step = 'DPAPI encryption'
  $stream = New-Object IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($stream)
  $bytes = $stream.ToArray()
  $encrypted = $dpapi::Protect($bytes,$null,'CurrentUser')
  $step = 'Archive creation and write'
  $file = Join-Path $dir ('accounts-complete-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '.json.dpapi')
  $out = [IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try {$out.Write($encrypted,0,$encrypted.Length)} finally {$out.Dispose()}
  $step = 'Archive ACL and integrity verification'
  Check-Private $file
  $verified = $dpapi::Unprotect([IO.File]::ReadAllBytes($file),$null,'CurrentUser')
  if (![Linq.Enumerable]::SequenceEqual([byte[]]$verified,[byte[]]$bytes)){throw 'Integrity'}
  [Console]::WriteLine($file)
} else {throw 'Invalid action'}
} catch {
  $reason = 'failed'
  if ($_.Exception -is [UnauthorizedAccessException]) {$reason = 'permission denied'}
  if ($_.Exception -is [Management.Automation.ItemNotFoundException]) {$reason = 'path missing'}
  [Console]::Error.WriteLine($step + ': ' + $reason)
  exit 1
}`;
function localProtection(action, input) {
  stage = "Local protection: " + action;
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", powershell],
    {
      input,
      encoding: "utf8",
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        BIGFOX_EXPORT_ACTION: action,
      },
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const diagnostic = result.stderr.trim();
    if (
      /^(DPAPI initialization|Export directory access and ACL|Baseline access and ACL|Baseline DPAPI decryption|Baseline JSON structure|DPAPI in-memory test|DPAPI encryption|Archive creation and write|Archive ACL and integrity verification): (failed|permission denied|path missing)$/.test(
        diagnostic,
      )
    )
      stage = diagnostic;
    throw Error("Local encryption or ACL verification failed.");
  }
  return result.stdout.trim();
}

export function sourceConnection(types) {
  stage = "Source URL parsing";
  const url = new URL(process.env.SOURCE_DATABASE_URL);
  stage = "Linked project reference";
  const ref = readFileSync(
    new URL("../supabase/.temp/project-ref", import.meta.url),
    "utf8",
  ).trim();
  if (!/^[a-z0-9]+$/.test(ref)) throw Error("Invalid project reference");
  stage = "PostgreSQL URL protocol";
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw Error("Unsupported protocol");
  stage = "Source username encoding";
  const username = decodeURIComponent(url.username);
  if (url.hostname.endsWith(".pooler.supabase.com")) {
    if (!username.includes(".")) {
      stage = "Pooler username missing project suffix";
      throw Error("Missing project reference");
    }
    stage = "Pooler username project suffix differs from linked project";
    if (!username.endsWith("." + ref)) throw Error("Project mismatch");
    console.log("Pooler project suffix verified.");
    if (process.argv[2] === "--diagnose") {
      const saved = new URL(
        readFileSync(new URL("../supabase/.temp/pooler-url", import.meta.url), "utf8").trim(),
      );
      console.log("Pooler comparison with local project link", {
        hostMatches: url.hostname === saved.hostname,
        roleMatches: username === decodeURIComponent(saved.username),
        databaseMatches: url.pathname === saved.pathname,
        sessionPort: (url.port || "5432") === "5432",
        passwordPlaceholder: /^\[?(?:YOUR[-_ ]PASSWORD|PASSWORD)\]?$/i.test(
          decodeURIComponent(url.password),
        ),
      });
    }
  } else if (url.hostname.startsWith("db.") && url.hostname.endsWith(".supabase.co")) {
    stage = "Direct database hostname differs from linked project";
    if (url.hostname !== "db." + ref + ".supabase.co") throw Error("Project mismatch");
    console.log("Direct database project verified.");
  } else {
    stage = "Unsupported database hostname format";
    throw Error("Unsupported host");
  }
  stage = "Source URL protocol and required connection fields";
  if (!url.password || !username || !url.pathname.slice(1)) throw Error("Incomplete URL");
  const ssl = { rejectUnauthorized: true };
  if (process.env.SOURCE_DATABASE_CA_FILE) {
    stage = "Read Supabase database CA certificate";
    const certificate = new X509Certificate(readFileSync(process.env.SOURCE_DATABASE_CA_FILE));
    stage = "Validate Supabase database CA certificate";
    if (!certificate.ca) throw Error("Expected a CA certificate");
    ssl.ca = certificate.toString();
    console.log("Database CA certificate loaded. TLS verification remains enabled.");
  }
  stage = "PostgreSQL driver configuration";
  return new pg.Client({
    types,
    host: url.hostname,
    port: Number(url.port || 5432),
    user: username,
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl,
    connectionTimeoutMillis: 15000,
    query_timeout: 30000,
  });
}
async function readSnapshot(client) {
  stage = "BEGIN read-only repeatable-read transaction";
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  let failed = false;
  try {
    stage = "SET LOCAL TIME ZONE";
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    stage = "SET LOCAL statement_timeout";
    await client.query("SET LOCAL statement_timeout = '30s'");
    stage = "Inspect source tables and permissions";
    const relations = Object.values(tables).map(([relation]) => relation);
    const { rows: access } = await client.query(
      `SELECT name, to_regclass(name) IS NOT NULL AS present,
        has_table_privilege(to_regclass(name), 'SELECT') AS readable
       FROM unnest($1::text[]) AS names(name)`,
      [relations],
    );
    const absent = access.filter((row) => !row.present).map((row) => row.name);
    const restricted = access.filter((row) => row.present && !row.readable).map((row) => row.name);
    if (absent.length) {
      console.error("Missing tables", absent);
      throw Error("Missing relations");
    }
    if (restricted.length) console.error("No table-wide SELECT grant", restricted);
    stage = "Inspect information_schema.columns";
    const { rows: columns } = await client.query(
      `SELECT table_schema || '.' || table_name AS relation, column_name, data_type
      FROM information_schema.columns WHERE table_schema || '.' || table_name = ANY($1::text[])`,
      [relations],
    );
    const projections = {},
      missing = [];
    for (const [key, [relation, required]] of Object.entries(tables)) {
      const present = new Map(
        columns.filter((c) => c.relation === relation).map((c) => [c.column_name, c.data_type]),
      );
      const names = required.split(" ");
      for (const name of names) if (!present.has(name)) missing.push(relation + "." + name);
      if (key === "users") for (const name of statusFields) if (present.has(name)) names.push(name);
      projections[key] = names.map((name) => {
        const column = '"' + name + '"';
        return present.get(name) === "timestamp with time zone"
          ? `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ${column}`
          : column;
      });
    }
    if (missing.length) {
      console.error("Missing or inaccessible required columns", missing);
      throw Error("Incomplete source schema");
    }
    stage = "Inspect pg_catalog.pg_constraint";
    const { rows: constraints } = await client.query(
      `SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent,
      convalidated AS validated FROM pg_catalog.pg_constraint
      WHERE contype='f' AND conrelid=ANY($1::regclass[])`,
      [relations],
    );
    const data = {};
    for (const [key, [relation]] of Object.entries(tables)) {
      if (key === "factors") continue;
      stage = "SELECT " + relation + (key === "accounts" ? " with auth.mfa_factors" : "");
      const extra =
        key === "accounts"
          ? ", EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=a.id AND f.status='verified') AS mfa_required"
          : "";
      const { rows } = await client.query(
        "SELECT " + projections[key].join(",") + extra + " FROM " + relation + " a ORDER BY 1",
      );
      data[key] = rows;
    }
    stage = "Count orphan auth.mfa_factors";
    const {
      rows: [{ orphan_factors }],
    } = await client.query(`SELECT COUNT(*) AS orphan_factors FROM auth.mfa_factors f
      WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=f.user_id)`);
    return { data, constraints, orphanFactors: Number(orphan_factors) };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch (error) {
      if (!failed) {
        stage = "ROLLBACK";
        throw error;
      }
      console.error("ROLLBACK also failed.", describeFailure(error));
    }
  }
}
function validate(data, previous, orphanFactors) {
  const counts = {},
    duplicates = {},
    missing = {},
    ids = {};
  for (const [key, records] of Object.entries(data)) {
    const keys = records.map((r) => (key === "selections" ? r.user_id : r.id));
    ids[key] = new Set(keys);
    counts[key] = keys.length;
    duplicates[key] = keys.length - ids[key].size;
    const required = tables[key][1].split(" ");
    if (key === "accounts") required.push("mfa_required");
    for (const field of required) {
      const absent = records.filter(
        (row) => !Object.hasOwn(row, field) || row[field] === undefined,
      ).length;
      if (absent) missing[key + "." + field] = absent;
    }
  }
  const users = new Map(data.users.map((u) => [u.id, u]));
  const emailMap = new Map(data.accounts.map((a) => [a.id, a.email?.trim().toLowerCase()]));
  const emails = [...emailMap.values()].filter(Boolean);
  const broken = {
    orphanFactors,
    userAccount: data.users.filter((u) => !ids.accounts.has(u.id)).length,
    profileAccount: data.profiles.filter((p) => !ids.accounts.has(p.id)).length,
    userBranch: data.users.filter((u) => u.branch_id && !ids.branches.has(u.branch_id)).length,
    selections: data.selections.filter(
      (s) =>
        !users.has(s.user_id) ||
        !ids.branches.has(s.selected_branch_id) ||
        (users.get(s.user_id)?.role !== "manager" &&
          users.get(s.user_id)?.branch_id !== s.selected_branch_id),
    ).length,
    emailMismatch: data.users.filter(
      (u) => u.email && emailMap.get(u.id) !== u.email.trim().toLowerCase(),
    ).length,
    duplicateEmails: emails.length - new Set(emails).size,
  };
  const formats = { compatible: 0, absent: 0, unsupported: 0 };
  for (const a of data.accounts) {
    if (a.encrypted_password === null || a.encrypted_password === "") formats.absent++;
    else if (/^\$2[aby]\$(?:0[4-9]|1[0-6])\$[./A-Za-z0-9]{53}$/.test(a.encrypted_password))
      formats.compatible++;
    else formats.unsupported++;
  }
  const expectedMatch =
    previous.length === expected &&
    new Set(previous).size === expected &&
    counts.accounts === expected &&
    previous.every((id) => ids.accounts.has(id));
  const audit = {
    counts,
    duplicates,
    missing,
    broken,
    formats,
    expectedMatch,
    missingExpectedIds: previous.filter((id) => !ids.accounts.has(id)).length,
    unexpectedIds: data.accounts.filter((a) => !previous.includes(a.id)).length,
    missingEmail: data.accounts.filter((a) => !a.email).length,
    missingNames: data.users.filter((u) => !u.name).length,
    missingRoles: data.users.filter((u) => !u.role).length,
    missingDisplayProfiles: data.accounts.filter((a) => !ids.profiles.has(a.id)).length,
    missingUsers: data.accounts.filter((a) => !users.has(a.id)).length,
    unassigned: data.users.filter((u) => u.role !== "manager" && !u.branch_id).length,
    sso: data.accounts.filter((a) => a.is_sso_user).length,
    banned: data.accounts.filter((a) => a.banned_until && Date.parse(a.banned_until) > Date.now())
      .length,
    deleted: data.accounts.filter((a) => a.deleted_at).length,
    confirmed: data.accounts.filter((a) => a.email_confirmed_at).length,
    mfaRequired: data.accounts.filter((a) => a.mfa_required).length,
  };
  console.log("Validation", JSON.stringify(audit));
  if (
    !expectedMatch ||
    Object.keys(missing).length ||
    Object.values(duplicates).some(Boolean) ||
    Object.values(broken).some(Boolean) ||
    formats.unsupported
  )
    throw Error("Export validation failed.");
  return audit;
}
async function run() {
  const mode = process.argv[2];
  if (process.argv.length > 3 || (mode && !["--check-baseline", "--diagnose"].includes(mode)))
    throw Error("Unexpected arguments.");
  const previous = JSON.parse(localProtection("baseline"));
  stage = "Validate encrypted baseline IDs";
  if (
    !Array.isArray(previous) ||
    previous.length !== expected ||
    new Set(previous).size !== expected
  )
    throw Error("Unexpected baseline.");
  console.log("Protected baseline contains six distinct account IDs.");
  if (mode) {
    localProtection("check");
    console.log("Directory ACL and DPAPI in-memory round trip passed.");
  }
  if (mode === "--check-baseline") return;
  if (!process.env.SOURCE_DATABASE_URL?.trim()) {
    console.error("SOURCE_DATABASE_URL is missing. No connection or export attempted.");
    process.exitCode = 1;
    return;
  }
  const client = sourceConnection();
  let result;
  let failed = false;
  try {
    stage = "Connect to PostgreSQL with verified TLS";
    await client.connect();
    connected = true;
    console.log("PostgreSQL connection succeeded.");
    result = await readSnapshot(client);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await client.end();
    } catch (error) {
      if (!failed) {
        stage = "Close PostgreSQL connection";
        throw error;
      }
      console.error("Connection cleanup also failed.", describeFailure(error));
    }
  }
  stage = "Validate source records and six expected account IDs";
  const audit = validate(result.data, previous, result.orphanFactors);
  if (mode === "--diagnose") {
    console.log("Read-only diagnostics passed. No archive written.");
    return;
  }
  const encrypted = localProtection(
    "save",
    Buffer.from(
      JSON.stringify({
        format: "BigFox Pulse authentication archive v1",
        exportedAt: new Date().toISOString(),
        audit,
        foreignKeys: result.constraints,
        records: result.data,
      }),
    ),
  );
  console.log("Encrypted export verified", encrypted);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  run().catch((error) => {
    // Never print database errors, rows, configuration or child process output.
    const connection = connected
      ? "succeeded"
      : stage.startsWith("Connect to")
        ? "failed"
        : "not attempted";
    console.error(
      "Stopped at " + stage + ". Connection " + connection + ". " + describeFailure(error),
    );
    process.exitCode = 1;
  });
