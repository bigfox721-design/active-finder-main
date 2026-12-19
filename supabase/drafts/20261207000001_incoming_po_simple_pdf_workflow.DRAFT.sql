-- ============================================================================
-- DRAFT ONLY - DO NOT EXECUTE WITHOUT REVIEW
-- ============================================================================
-- Simplified Incoming Production Orders PDF workflow (one PDF per order).
--
-- This draft is incremental on top of:
--   supabase/drafts/20261119000001_incoming_production_orders.DRAFT.sql
--
-- Why a database change is required:
--   1. Accounts must be able to read orders and PDFs for ALL order statuses in
--      their assigned branch. The base draft only lets Accounts read confirmed
--      orders.
--   2. The browser must never receive storage_path, storage_bucket, uploader /
--      verifier UUIDs, extraction payloads or internal audit rows. The app now
--      selects only safe columns, and this draft enforces that at the database
--      privilege layer for every authenticated client.
--   3. Accounts must not have direct Storage SELECT/list access; their PDF
--      viewing goes through server-issued signed URLs only.
--   4. Superseded RPCs (register/replace/save/confirm/reject/revision/delete)
--      must not be executable by `authenticated` because they bypass the new
--      server-side verification and delete paths.
--
-- No table is dropped, no data is deleted and no migration is executed by the
-- repository change. Apply this draft separately after review.

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Accounts read access for every status in their branch.
-- ----------------------------------------------------------------------------
-- p_status is kept in the signature for compatibility with existing policies.
-- Accounts are intentionally no longer filtered to 'confirmed'.
CREATE OR REPLACE FUNCTION public.user_can_read_incoming_po(
  p_branch_id UUID,
  p_status     TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.user_can_access_incoming_po_branch(p_branch_id)
    AND public.get_current_user_role() IN ('manager', 'user', 'accounts');
$$;

COMMENT ON FUNCTION public.user_can_read_incoming_po(UUID, TEXT) IS
  'Branch-scoped read access for the simplified incoming PO PDF workflow. Manager/User and Accounts can read all order statuses in an authorised branch.';

-- ----------------------------------------------------------------------------
-- 2. Column-level SELECT grants (least privilege for authenticated clients).
-- ----------------------------------------------------------------------------
-- The app no longer reads storage paths, bucket names, uploader/verifier ids or
-- extraction payloads in the browser. Server functions use the service-role
-- client after explicit role + branch checks.
--
-- NOTE: column grants apply to every `authenticated` session because all app
-- roles share that Postgres role. This is deliberate: even a Manager browser is
-- not trusted with raw storage paths or actor ids.

REVOKE ALL PRIVILEGES ON TABLE public.incoming_production_orders FROM authenticated;
GRANT SELECT (
  id,
  branch_id,
  customer_id,
  customer_name_raw,
  po_number,
  po_date,
  required_delivery_date,
  status,
  currency,
  subtotal,
  tax_total,
  grand_total,
  notes,
  uploaded_at,
  created_at,
  updated_at,
  confirmed_at,
  confirmed_customer_name
) ON TABLE public.incoming_production_orders TO authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.incoming_production_order_documents FROM authenticated;
GRANT SELECT (
  id,
  order_id,
  branch_id,
  file_name,
  mime_type,
  size_bytes,
  is_primary,
  verification_status,
  uploaded_at,
  created_at
) ON TABLE public.incoming_production_order_documents TO authenticated;

-- Item rows are not used by the simplified PDF workflow. Keep only corrected,
-- non-extraction columns readable if another reviewed feature needs them later.
REVOKE ALL PRIVILEGES ON TABLE public.incoming_production_order_items FROM authenticated;
GRANT SELECT (
  id,
  order_id,
  branch_id,
  line_no,
  product_id,
  sub_product_id,
  match_status,
  match_confidence,
  quantity,
  unit,
  unit_price,
  notes,
  confirmed_product_code,
  confirmed_product_name,
  confirmed_sub_product_code,
  confirmed_sub_product_name,
  created_at,
  updated_at
) ON TABLE public.incoming_production_order_items TO authenticated;

-- Audit rows stay protected by incoming_po_audit_select (Manager/User only).
-- No change is made to that policy or its table grant.

-- ----------------------------------------------------------------------------
-- 3. Storage read policy without exposing storage_path to clients.
-- ----------------------------------------------------------------------------
-- The existing policy subqueries incoming_production_order_documents.storage_path
-- as the calling role. After the column grants above that column is no longer
-- readable by authenticated sessions, so the policy must resolve the lookup in a
-- SECURITY DEFINER helper owned by the migration role.
--
-- Accounts have NO direct Storage SELECT/list access. Accounts still view
-- PDFs for all order statuses in their branch, but only through the short-lived
-- signed URLs issued by the server function, which uses the service-role
-- client. NOTE: the signed URL itself still contains the bucket/path, so this
-- is not full path non-disclosure; it only removes the client-side Storage
-- enumeration permission.
CREATE OR REPLACE FUNCTION public.incoming_po_can_read_storage_object(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.user_can_access_incoming_po_branch(
           public.safe_uuid((storage.foldername(p_name))[1])
         )
    AND public.get_current_user_role() IN ('manager', 'user')
    AND EXISTS (
      SELECT 1
      FROM public.incoming_production_order_documents d
      WHERE d.storage_bucket = 'incoming-production-orders'
        AND d.storage_path = p_name
    );
$$;

COMMENT ON FUNCTION public.incoming_po_can_read_storage_object(TEXT) IS
  'SECURITY DEFINER storage-read check for incoming PO PDFs. Resolves storage_path without granting that column to authenticated clients. Direct Storage SELECT/list is limited to Manager/User; Accounts view PDFs only through server-issued signed URLs (which still contain the bucket/path).';

REVOKE ALL ON FUNCTION public.incoming_po_can_read_storage_object(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.incoming_po_can_read_storage_object(TEXT) TO authenticated;

DROP POLICY IF EXISTS incoming_po_storage_select ON storage.objects;
CREATE POLICY incoming_po_storage_select
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'incoming-production-orders'
    AND public.incoming_po_can_read_storage_object(name)
  );

-- The simplified workflow uploads ONLY through server-issued signed upload URLs.
-- Remove the direct authenticated INSERT policy so a browser cannot create an
-- unverified object in the bucket by talking to Storage directly.
DROP POLICY IF EXISTS incoming_po_storage_insert ON storage.objects;

-- ----------------------------------------------------------------------------
-- 4. Retire direct authenticated access to superseded RPCs.
-- ----------------------------------------------------------------------------
-- These functions predate the simplified one-PDF workflow. They can register
-- or replace documents without the server-side byte verification, and the
-- delete/replace variants remove Storage objects and document rows directly.
-- Leaving EXECUTE granted to `authenticated` lets a browser bypass the new
-- server functions, so execution is revoked here.
--
-- The functions stay in the schema for historical reference. The functions the
-- app still calls are deliberately NOT revoked:
--   * public.create_incoming_production_order(...)
--   * public.set_selected_branch(UUID)
REVOKE EXECUTE ON FUNCTION public.register_incoming_production_order_document(UUID, TEXT, TEXT, TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.replace_incoming_production_order_document(UUID, TEXT, TEXT, TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.save_incoming_production_order_draft(UUID, JSONB, JSONB) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.confirm_incoming_production_order(UUID) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.reject_incoming_production_order(UUID, TEXT) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.create_incoming_production_order_revision(UUID) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_incoming_production_order(UUID) FROM authenticated;

COMMIT;
