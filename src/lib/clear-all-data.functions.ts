import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const BUSINESS_BUCKETS = [
  "incoming-production-orders",
  "bigfox-sales-orders",
  "accounts-documents",
  "supplier-invoices",
  "proforma-invoices",
  "qc-photos",
] as const;

export type ClearAllDataStorageFailure = { bucket: string; path: string; error: string };
export type ClearAllDataManifestItem = { bucket: string; path: string };

// Extract QC photo storage paths from a quality_checks photo value.
// Supports both raw storage paths and public URLs.
// Returns null for values that cannot be confidently classified.
export function extractQcPhotoPath(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const trimmed = value.trim();

  // Raw storage path (no protocol, contains a file extension)
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    // Must look like a storage path: contains a slash and a file extension
    if (trimmed.includes("/") && /\.\w{2,5}$/.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  // Public URL: extract path after the bucket name in the URL
  try {
    const url = new URL(trimmed);
    const pathname = url.pathname;
    // Supabase Storage public URL format: /storage/v1/object/public/{bucket}/{path}
    const match = pathname.match(/\/storage\/v1\/object\/public\/qc-photos\/(.+)$/);
    if (match && match[1]) {
      const decoded = decodeURIComponent(match[1]);
      if (decoded.includes("/") && /\.\w{2,5}$/.test(decoded)) {
        return decoded;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function listAllObjects(bucket: string, prefix = ""): Promise<string[]> {
  const results: string[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await supabaseAdmin.storage
      .from(bucket)
      .list(prefix, { limit: 100, offset });
    if (error) {
      // Buckets are created lazily on first upload, so a missing bucket is simply empty.
      if (
        error.status === 404 ||
        error.statusCode === "404" ||
        /bucket not found/i.test(error.message)
      ) {
        return results;
      }
      throw error;
    }
    if (!data || data.length === 0) break;

    for (const item of data) {
      const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id) {
        results.push(fullPath);
      } else {
        const nested = await listAllObjects(bucket, fullPath);
        results.push(...nested);
      }
    }

    if (data.length < 100) break;
    offset += 100;
  }
  return results;
}

export const getClearAllDataPreflight = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase } = context;
    // Use the authenticated user client so auth.uid() is available for the manager check.
    const { data, error } = await (supabase as any).rpc("clear_all_data_preflight");
    if (error) throw new Error(error.message);

    const storageCounts: Record<string, number> = {};
    for (const bucket of BUSINESS_BUCKETS) {
      const files = await listAllObjects(bucket);
      storageCounts[bucket] = files.length;
    }

    return {
      preflight: data ?? null,
      storageCounts,
      buckets: [...BUSINESS_BUCKETS],
    };
  });

export const getClearAllDataStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase } = context;
    // Use the authenticated user client so RLS policies can evaluate is_manager().
    const { data, error } = await (supabase as any)
      .from("system_maintenance")
      .select("*")
      .eq("operation", "clear_all_data")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return { status: data ?? null };
  });

export const clearAllData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        confirmPhrase: z.string(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    if (data.confirmPhrase !== "DELETE") {
      throw new Error("Type DELETE to confirm");
    }

    const operationId = crypto.randomUUID();

    // Use the authenticated user client so auth.uid() is available for the manager check.
    const { data: lockResult, error: lockErr } = await (supabase as any).rpc(
      "acquire_maintenance_lock",
      {
        p_operation_id: operationId,
        p_owner_user_id: userId,
        p_ttl_minutes: 30,
      },
    );
    if (lockErr) throw new Error(lockErr.message);
    if (!lockResult?.ok) {
      throw new Error(lockResult?.reason ?? "Could not acquire maintenance lock");
    }

    const fencingToken = Number(lockResult.fencing_token);

    const { data: lockRow, error: lockRowErr } = await (supabase as any)
      .from("system_maintenance")
      .select("*")
      .eq("operation_id", operationId)
      .eq("fencing_token", fencingToken)
      .maybeSingle();
    if (lockRowErr) throw new Error(lockRowErr.message);

    const dbAlreadyComplete = lockRow?.database_reset_complete === true;

    let dbResult: any = null;
    const failed: ClearAllDataStorageFailure[] = [];
    let deletedCount = 0;
    const preservedUnknown: { bucket: string; path: string }[] = [];

    try {
      await (supabase as any).rpc("heartbeat_maintenance_lock", {
        p_operation_id: operationId,
        p_fencing_token: fencingToken,
        p_ttl_minutes: 30,
      });

      if (!dbAlreadyComplete) {
        const { data: rpcResult, error: dbErr } = await (supabase as any).rpc("clear_all_data_db", {
          p_operation_id: operationId,
          p_fencing_token: fencingToken,
        });
        if (dbErr) throw new Error(dbErr.message);
        dbResult = rpcResult ?? null;
      } else {
        dbResult = {
          ok: true,
          message: "Database reset already committed; resuming Storage cleanup",
          storage_manifest: lockRow?.storage_manifest ?? [],
        };
      }

      await (supabase as any).rpc("heartbeat_maintenance_lock", {
        p_operation_id: operationId,
        p_fencing_token: fencingToken,
        p_ttl_minutes: 30,
      });

      const manifest: ClearAllDataManifestItem[] = Array.isArray(dbResult?.storage_manifest)
        ? dbResult.storage_manifest
        : Array.isArray(lockRow?.storage_manifest)
          ? lockRow.storage_manifest
          : [];

      const approved = new Set(manifest.map((m) => `${m.bucket}/${m.path}`));

      // Storage cleanup: delete only approved manifest paths.
      for (const bucket of BUSINESS_BUCKETS) {
        const allObjects = await listAllObjects(bucket);
        const approvedPaths = allObjects.filter((p) => approved.has(`${bucket}/${p}`));

        for (let i = 0; i < approvedPaths.length; i += 100) {
          await (supabase as any).rpc("heartbeat_maintenance_lock", {
            p_operation_id: operationId,
            p_fencing_token: fencingToken,
            p_ttl_minutes: 30,
          });

          const chunk = approvedPaths.slice(i, i + 100);
          const { error: delErr } = await supabaseAdmin.storage.from(bucket).remove(chunk);
          if (delErr) {
            for (const p of chunk) {
              failed.push({ bucket, path: p, error: delErr.message });
            }
          } else {
            deletedCount += chunk.length;
          }
        }

        for (const p of allObjects) {
          if (!approved.has(`${bucket}/${p}`)) {
            preservedUnknown.push({ bucket, path: p });
          }
        }
      }

      // Verify approved paths are gone.
      const leftovers: ClearAllDataStorageFailure[] = [];
      for (const bucket of BUSINESS_BUCKETS) {
        const approvedPaths = manifest.filter((m) => m.bucket === bucket).map((m) => m.path);
        if (approvedPaths.length === 0) continue;
        const remaining = await listAllObjects(bucket);
        for (const p of approvedPaths) {
          if (remaining.includes(p)) {
            leftovers.push({ bucket, path: p, error: "still present after cleanup" });
          }
        }
      }

      // Verify bucket emptiness for approved paths after cleanup.
      // NOTE: finalFailed must be declared before this loop — it is mutated below.
      const finalFailed: ClearAllDataStorageFailure[] = [];
      const alreadyFailed = new Set<string>();
      const addFailure = (failure: ClearAllDataStorageFailure) => {
        const key = `${failure.bucket}/${failure.path}`;
        if (alreadyFailed.has(key)) return;
        alreadyFailed.add(key);
        finalFailed.push(failure);
      };
      for (const f of failed) addFailure(f);
      for (const f of leftovers) addFailure(f);

      const bucketVerification: Record<
        string,
        { approvedRemaining: number; totalRemaining: number }
      > = {};
      for (const bucket of BUSINESS_BUCKETS) {
        const remaining = await listAllObjects(bucket);
        const approvedRemaining = remaining.filter((p) => approved.has(`${bucket}/${p}`)).length;
        bucketVerification[bucket] = {
          approvedRemaining,
          totalRemaining: remaining.length,
        };
        if (approvedRemaining > 0) {
          for (const p of remaining) {
            if (approved.has(`${bucket}/${p}`)) {
              addFailure({ bucket, path: p, error: "still present after cleanup" });
            }
          }
        }
      }

      const storageOk = finalFailed.length === 0;

      await (supabase as any).rpc("release_maintenance_lock", {
        p_operation_id: operationId,
        p_fencing_token: fencingToken,
        p_status: storageOk ? "completed" : "storage_failed",
        p_details: {
          db: dbResult,
          storage: { deleted: deletedCount, failed: finalFailed, preservedUnknown, leftovers },
        },
        p_failed_paths: finalFailed,
      });

      return {
        success: true,
        operationId,
        fencingToken,
        db: dbResult,
        storage: { deleted: deletedCount, failed: finalFailed, preservedUnknown, leftovers },
        maintenanceReleased: storageOk,
      };
    } catch (e: any) {
      try {
        await (supabase as any).rpc("release_maintenance_lock", {
          p_operation_id: operationId,
          p_fencing_token: fencingToken,
          p_status: "failed",
          p_details: { error: e?.message ?? "Unknown error" },
        });
      } catch {
        // Ignore release errors during failure handling.
      }
      throw new Error(e?.message ?? "Clear all data failed");
    }
  });

export const retryClearAllDataStorage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        operationId: z.string().uuid(),
        fencingToken: z.number(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: lockRow, error: lockErr } = await (supabase as any)
      .from("system_maintenance")
      .select("*")
      .eq("operation_id", data.operationId)
      .eq("fencing_token", data.fencingToken)
      .maybeSingle();
    if (lockErr) throw new Error(lockErr.message);
    if (!lockRow) throw new Error("Maintenance lock not found");

    const failed = Array.isArray(lockRow.failed_paths) ? lockRow.failed_paths : [];
    const manifest = Array.isArray(lockRow.storage_manifest) ? lockRow.storage_manifest : [];

    const approved = new Set(manifest.map((m: any) => `${m.bucket}/${m.path}`));
    const failedSet = new Set(failed.map((f: any) => `${f.bucket}/${f.path}`));

    let deletedCount = 0;
    const stillFailed: ClearAllDataStorageFailure[] = [];

    const byBucket = new Map<string, string[]>();
    for (const f of failed) {
      if (!f?.path) continue;
      if (!byBucket.has(f.bucket)) byBucket.set(f.bucket, []);
      byBucket.get(f.bucket)!.push(f.path);
    }

    for (const [bucket, paths] of byBucket.entries()) {
      for (let i = 0; i < paths.length; i += 100) {
        const chunk = paths.slice(i, i + 100);
        const { error: delErr } = await supabaseAdmin.storage.from(bucket).remove(chunk);
        if (delErr) {
          for (const p of chunk) {
            stillFailed.push({ bucket, path: p, error: delErr.message });
          }
        } else {
          deletedCount += chunk.length;
        }
      }
    }

    const storageOk = stillFailed.length === 0;
    await (supabase as any).rpc("release_maintenance_lock", {
      p_operation_id: data.operationId,
      p_fencing_token: data.fencingToken,
      p_status: storageOk ? "completed" : "storage_failed",
      p_details: { retry: true, deleted: deletedCount, failed: stillFailed },
      p_failed_paths: stillFailed,
    });

    return { deleted: deletedCount, failed: stillFailed };
  });

export const acceptClearAllDataStorageFailures = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        operationId: z.string().uuid(),
        fencingToken: z.number(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: res, error } = await (supabase as any).rpc("release_maintenance_lock", {
      p_operation_id: data.operationId,
      p_fencing_token: data.fencingToken,
      p_status: "released",
      p_details: { accepted_failures: true },
      p_failed_paths: null,
      p_accepted_by: userId,
    });
    if (error) throw new Error(error.message);
    if (!res?.ok) throw new Error(res?.reason ?? "Could not release maintenance lock");
    return res;
  });
