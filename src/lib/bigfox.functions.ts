import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { BIGFOX_SO_BUCKET } from "@/lib/bigfox-sales-order";

/**
 * Client-side `storage.createSignedUrl()` evaluates EVERY SELECT policy on
 * storage.objects. One legacy policy (incoming_po_storage_select) subqueries
 * public.incoming_production_order_documents as the caller, and the
 * `authenticated` role no longer has column privileges for the columns that
 * policy reads. Postgres therefore aborts the whole query with
 * "permission denied for table incoming_production_order_documents" — even
 * though the object belongs to the BIGFOX bucket.
 *
 * Signing on the server with the service-role client bypasses storage RLS, so
 * we re-implement the authorization check here: resolve the owning branch from
 * the registered document row, then ask the same database helper the storage
 * policy uses (bigfox_so_user_can_view_documents) whether this caller may read
 * it. No schema, grant or policy changes are required.
 */

const admin = supabaseAdmin as unknown as SupabaseClient;

const SIGNED_URL_TTL_SECONDS = 300;

type DocumentOwnerRow = { id: string; branch_id: string | null };

async function findDocumentBranch(bucket: string, path: string): Promise<string | null> {
  const sources: Array<"bigfox_sales_order_documents" | "bigfox_sales_order_invoice_documents"> = [
    "bigfox_sales_order_documents",
    "bigfox_sales_order_invoice_documents",
  ];

  for (const table of sources) {
    const { data, error } = await admin
      .from(table)
      .select("id, branch_id")
      .eq("storage_bucket", bucket)
      .eq("storage_path", path)
      .maybeSingle();

    if (error) {
      console.error(`[bigfox] Could not resolve ${table} for a signed URL:`, error.message);
      throw new Error("Could not verify the document.");
    }
    const row = data as DocumentOwnerRow | null;
    if (row?.branch_id) return row.branch_id;
  }

  return null;
}

/** Create a short-lived viewing URL for a registered BIGFOX document. */
export const getBigfoxSoDocumentUrlServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        bucket: z.string().min(1).max(128).optional(),
        path: z.string().trim().min(1).max(512),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const bucket = data.bucket ?? BIGFOX_SO_BUCKET;
    if (bucket !== BIGFOX_SO_BUCKET) {
      throw new Error("Refusing to sign a document outside the BIGFOX storage bucket.");
    }

    const branchId = await findDocumentBranch(bucket, data.path);
    if (!branchId) throw new Error("Document not found.");

    // SECURITY DEFINER helper, granted to authenticated. It is the same rule
    // the BIGFOX document RLS policy uses.
    const { data: allowed, error: accessError } = await (supabase as any).rpc(
      "bigfox_so_user_can_view_documents",
      { p_branch_id: branchId },
    );
    if (accessError) {
      console.error("[bigfox] Document access check failed:", accessError.message);
      throw new Error("Could not verify document access.");
    }
    if (allowed !== true) throw new Error("You do not have access to this document.");

    const { data: signed, error } = await admin.storage
      .from(bucket)
      .createSignedUrl(data.path, SIGNED_URL_TTL_SECONDS);
    if (error || !signed?.signedUrl) {
      console.error("[bigfox] Could not create a signed URL:", error?.message);
      throw new Error("Could not create a secure viewing link.");
    }

    return {
      signedUrl: signed.signedUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    };
  });
