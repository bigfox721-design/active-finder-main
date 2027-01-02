import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createReadStream, openSync, closeSync } from "node:fs";
import { mkdir, stat, realpath, chmod } from "node:fs/promises";
import { isAbsolute, join, resolve, posix, win32 } from "node:path";
import { check } from "./permissions.mjs";
import { protectedTables, resetTables } from "./reset-plan.mjs";

const run = promisify(execFile);
export async function verifyDump(file, expectedViews = 16) {
  const hash = createHash("sha256");
  const size = (await stat(file)).size;
  let tail = "",
    tables = 0,
    views = 0,
    completed = false;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    const lines = (tail + chunk.toString("utf8")).split("\n");
    tail = lines.pop();
    for (const line of lines) {
      if (line.startsWith("CREATE TABLE ")) tables++;
      if (line.startsWith("/*!50001 VIEW ")) views++;
      if (line.trim()) completed = line.startsWith("-- Dump completed");
    }
  }
  check(
    size > 0 &&
      tables === resetTables.length + protectedTables.length + 1 &&
      views === expectedViews &&
      completed &&
      !tail.trim(),
    "Incomplete database backup.",
  );
  return { size, sha: hash.digest("hex") };
}

export function mariadbCommand({ bin, defaultsFile, platform = process.platform }, tool, database) {
  check(["mariadb-dump", "mariadb"].includes(tool) && /^[a-zA-Z0-9_]{1,64}$/.test(database));
  const paths = platform === "win32" ? win32 : posix;
  check(paths.isAbsolute(bin));
  const executable = paths.join(bin, tool + (platform === "win32" ? ".exe" : ""));
  const target = tool === "mariadb-dump" ? database : "--database=" + database;
  if (defaultsFile) {
    check(paths.isAbsolute(defaultsFile));
    return { executable, args: ["--defaults-file=" + defaultsFile, target] };
  }
  check(
    platform === "win32" &&
      process.env.BIGFOX_RESET_TEST === "1" &&
      /^(phase_reset_\d+|restore_fixture_[a-f0-9]{32})$/.test(database),
  );
  return {
    executable,
    args: ["--no-defaults", "-h", "127.0.0.1", "-P", "34317", "-u", "root", target],
  };
}

async function checkPrivate(path, directory) {
  check(isAbsolute(path) && (await realpath(path)) === resolve(path), "Invalid backup location.");
  const info = await stat(path);
  check(directory ? info.isDirectory() : info.isFile());
  if (process.platform !== "win32")
    check(
      info.uid === process.getuid() && !(info.mode & 0o077),
      "Private owner permissions required.",
    );
}

async function validate(config) {
  await checkPrivate(config.base, true);
  if (config.defaultsFile) await checkPrivate(config.defaultsFile, false);
  else check(process.platform === "win32" && process.env.BIGFOX_RESET_TEST === "1");
}

export async function dumpDatabase(config, database, operationId) {
  await validate(config);
  check(/^[a-f0-9-]{36}$/.test(operationId));
  const folder = join(config.base, "reset-" + operationId);
  await mkdir(folder, { mode: 0o700 });
  const file = join(folder, "database.sql");
  const { executable, args } = mariadbCommand(config, "mariadb-dump", database);
  args.splice(
    -1,
    0,
    "--single-transaction",
    "--quick",
    "--skip-lock-tables",
    "--hex-blob",
    "--triggers",
    "--max-allowed-packet=256M",
    "--result-file=" + file,
  );
  try {
    await run(executable, args, { timeout: 120000, windowsHide: true });
  } catch {
    throw new Error("Database backup failed.");
  }
  if (process.platform !== "win32") await chmod(file, 0o600);
  return verifyDump(file);
}

export async function restoreDisposable(config, database, operationId, expected) {
  check(
    /^(?:[a-zA-Z0-9]+_)?restore_fixture_[a-f0-9]{32}$/.test(database) &&
      /^[a-f0-9-]{36}$/.test(operationId),
  );
  await validate(config);
  const file = join(config.base, "reset-" + operationId, "database.sql");
  await checkPrivate(file, false);
  const actual = await verifyDump(file);
  check(
    expected.sha === actual.sha && expected.size === actual.size,
    "Backup verification failed.",
  );
  const { executable, args } = mariadbCommand(config, "mariadb", database);
  const options = { timeout: 120000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] };
  const empty = execFileSync(
    executable,
    [
      ...args,
      "--batch",
      "--skip-column-names",
      "--execute=SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()",
    ],
    options,
  );
  check(empty.toString().trim() === "0", "Restore target must be empty.");
  const fd = openSync(file, "r");
  try {
    execFileSync(executable, [...args, "--max-allowed-packet=256M"], {
      ...options,
      stdio: [fd, "ignore", "ignore"],
    });
  } finally {
    closeSync(fd);
  }
}
