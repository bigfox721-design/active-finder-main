import { randomUUID } from "node:crypto";
import { transaction, identity } from "./database.mjs";
import { check } from "./permissions.mjs";
import { branchFor, requireValue } from "./purchase-common.mjs";

const maxSize = 5 * 1024 * 1024;
const types = {
  "image/jpeg": bytes => bytes.length > 4 && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) &&
    bytes.subarray(-2).equals(Buffer.from([255, 217])),
  "image/png": bytes => bytes.length > 32 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex")),
  "image/webp": bytes => bytes.length > 20 && bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP" && bytes.readUInt32LE(4) + 8 === bytes.length,
};
const validId = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export async function uploadQcPhoto(request, user, token, name, mime) {
  const branch = branchFor(user, ["manager", "quality"]);
  requireValue(Object.hasOwn(types, mime) && typeof name === "string" && !/[\\/\x00-\x1f]/.test(name) &&
    name.length > 0 && name.length <= 180, "Invalid photo type or file name");
  const chunks = [];
  let length = 0;
  requireValue(request.body, "Photo required");
  for await (const chunk of request.body) {
    length += chunk.length;
    requireValue(length <= maxSize, "Photo exceeds 5 MB");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  requireValue(types[mime](bytes), "Invalid image content");
  const id = randomUUID();
  await transaction(async db => {
    const actor = await identity(token, db);
    check(actor?.id === user.id && branchFor(actor, ["manager", "quality"]) === branch);
    await db.execute("INSERT INTO app_files (bucket,path,mime,content) VALUES ('qc-photos',?,?,?)",
      [branch + "/" + user.id + "/" + id + "/" + name, mime, bytes]);
  });
  return { path: id };
}

export async function checkQcPhotos(db, user, branch, ids) {
  for (const id of [...new Set(ids)].sort()) {
    requireValue(validId(id), "Invalid photo reference");
    const prefix = branch + "/" + user.id + "/" + id + "/";
    const [[file]] = await db.execute(
      "SELECT 1 FROM app_files WHERE bucket='qc-photos' AND LEFT(path,?)=? FOR UPDATE",
      [prefix.length, prefix],
    );
    check(file, "Photo unavailable");
  }
}

export async function qcPhotoPath(db, user, id) {
  const branch = branchFor(user, ["manager", "quality", "user"]);
  check(validId(id));
  const [[file]] = await db.execute(
    `SELECT f.path FROM app_files f
      WHERE f.bucket='qc-photos' AND LEFT(f.path,?)=? AND SUBSTRING_INDEX(SUBSTRING_INDEX(f.path,'/',3),'/',-1)=?
      AND (LEFT(f.path,?)=? OR EXISTS (
        SELECT 1 FROM quality_checks q WHERE q.branch_id=? AND (
          JSON_CONTAINS(q.photo_before,JSON_QUOTE(?)) OR JSON_CONTAINS(q.photo_after,JSON_QUOTE(?))
          OR JSON_CONTAINS(q.photo_rejection,JSON_QUOTE(?)))))
      LIMIT 1`,
    [branch.length + 1, branch + "/", id, branch.length + user.id.length + 2, branch + "/" + user.id + "/",
      branch, id, id, id],
  );
  check(file, "Photo unavailable");
  return file.path;
}
