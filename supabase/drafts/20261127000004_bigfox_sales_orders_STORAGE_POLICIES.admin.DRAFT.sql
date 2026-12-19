-- ============================================================================
-- DRAFT ONLY (DO NOT APPLY IN PRODUCTION WITHOUT AUTHORIZED EXECUTION)
--
-- BIGFOX Sales Orders - Storage Policies (Phase 2 artifact)
--
--   Target migration  : 20261127000001_bigfox_sales_orders.DRAFT.sql
--   Phase 1 companion: 20261127000003_bigfox_sales_orders_PREFLIGHT_GAP.sql
--
--   PURPOSE
--     The main migration intentionally contains NO CREATE/DROP POLICY
--     statements on storage.objects, because the migration execution role
--     cannot create them (it is not the table owner and not a superuser).
--     This draft holds ONLY the two BIGFOX storage policies, to be applied
--     by the role that actually owns storage.objects (the owner recorded as
--     supabase_storage_admin, or an authorized superuser, e.g. supabase_admin).
--
--   EXECUTION ROLE
--     OWNER of storage.objects OR SUPERUSER only. The execution role must NOT
--     be treated as sufficient merely because it holds BYPASSRLS: BYPASSRLS
--     affects row-level security evaluation for that role's own sessions and
--     does NOT grant the DDL capability required for CREATE/DROP POLICY.
--
--   SCOPE
--     * bfso_storage_select : SELECT for authenticated, bucket-scoped to
--       'bigfox-sales-orders', branch-authorized via
--       public.bigfox_so_user_can_view_documents().
--     * bfso_storage_insert  : INSERT for authenticated, bucket-scoped,
--       exactly two folder segments, PDF suffix, Accounts/Manager branch
--       authorization, matching branch+order, current order, draft/confirmed.
--     * NO UPDATE, NO DELETE policy (original PDFs are append-only).
--     * The shared branch workspace is the approved upload rule; storage
--       objects are NOT restricted by owner. Do not add an owner-based
--       restriction here.
--     * No broad privileges are granted here; no ownership changes are made;
--       no broad Storage policies are created.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.bigfox_so_user_can_view_documents(uuid)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_user_can_view_documents(uuid) is missing. Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first.';
  END IF;
  IF to_regprocedure('public.bigfox_so_user_can_access_branch(uuid)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_user_can_access_branch(uuid) is missing. Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first.';
  END IF;
  IF to_regprocedure('public.bigfox_so_safe_uuid(text)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_safe_uuid(text) is missing. Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'bigfox-sales-orders') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: storage bucket bigfox-sales-orders does not exist. Apply 20261127000001 (Phase 1) first.';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'bigfox-sales-orders' AND "public") THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: storage bucket bigfox-sales-orders must be private ("public" = false).';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id = 'bigfox-sales-orders'
      AND file_size_limit = 26214400
      AND allowed_mime_types <@ ARRAY['application/pdf']::TEXT[]
  ) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: storage bucket bigfox-sales-orders must keep file_size_limit = 26214400 and allowed_mime_types restricted to application/pdf.';
  END IF;

  -- Policy DDL capability check. Fail with a clear message rather than letting
  -- the CREATE POLICY below fail with a bare ownership error.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname = 'objects'
      AND (
        c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        OR (SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user)
      )
  ) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED: current role cannot CREATE POLICY on storage.objects (neither owner nor superuser). Postgres BYPASSRLS alone is insufficient for policy DDL.';
  END IF;
END
$$;

DROP POLICY IF EXISTS bfso_storage_select ON storage.objects;

CREATE POLICY bfso_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'bigfox-sales-orders'
    AND public.bigfox_so_user_can_view_documents(public.bigfox_so_safe_uuid((storage.foldername(name))[1]))
  );

DROP POLICY IF EXISTS bfso_storage_insert ON storage.objects;

CREATE POLICY bfso_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'bigfox-sales-orders'
    AND array_length(storage.foldername(name), 1) = 2
    AND lower(right(name, 4)) = '.pdf'
    AND public.bigfox_so_user_can_access_branch(public.bigfox_so_safe_uuid((storage.foldername(name))[1]))
    AND EXISTS (
      SELECT 1
      FROM public.bigfox_sales_orders o
      WHERE o.id = public.bigfox_so_safe_uuid((storage.foldername(name))[2])
        AND o.branch_id = public.bigfox_so_safe_uuid((storage.foldername(name))[1])
        AND o.is_current = true
        AND o.status IN ('draft', 'confirmed')
    )
  );

COMMIT;
