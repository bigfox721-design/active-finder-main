-- =============================================================================
-- BIGFOX Sales Orders — private Storage policies (PDF access)
-- =============================================================================
-- Resolves the "PDF permission error" class of failures: the bucket and its
-- object rows exist, but signed URLs / uploads are rejected because no SELECT
-- (or INSERT) policy was ever applied on storage.objects for this bucket.
--
-- This migration is idempotent and safe to re-run. Creating policies requires
-- ownership of storage.objects (or superuser). When the migration runner lacks
-- that (the base migration explicitly documented this possibility), the block
-- raises a WARNING instead of aborting the whole migration, and the operator
-- must run:
--   supabase/drafts/20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql
-- as the storage owner.
--
-- Scope:
--   * bigfox-sales-orders only (private, PDF, max 25 MB).
--   * SELECT governed by public.bigfox_so_user_can_view_documents(branch).
--   * INSERT restricted to {branch}/{order}/{file}.pdf, branch-authorized,
--     matching branch+order, current order, draft/confirmed.
--   * No UPDATE/DELETE: documents are append-only; replacements add versions.
-- =============================================================================

DO $outer$
DECLARE
  v_is_owner BOOLEAN;
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE WARNING 'storage.objects is missing; skipping BIGFOX storage policies.';
    RETURN;
  END IF;

  IF to_regprocedure('public.bigfox_so_user_can_view_documents(uuid)') IS NULL
     OR to_regprocedure('public.bigfox_so_user_can_access_branch(uuid)') IS NULL
     OR to_regprocedure('public.bigfox_so_safe_uuid(text)') IS NULL THEN
    RAISE WARNING 'BIGFOX helper functions are missing; skipping storage policies. Apply 20261209000002 first.';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname = 'objects'
      AND (
        c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        OR EXISTS (
          SELECT 1 FROM pg_roles r WHERE r.rolname = current_user AND r.rolsuper
        )
      )
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    RAISE WARNING
      'BIGFOX storage policies were NOT applied: current role cannot CREATE POLICY on storage.objects. Run supabase/drafts/20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql as the storage owner.';
    RETURN;
  END IF;

  EXECUTE 'DROP POLICY IF EXISTS bfso_storage_select ON storage.objects';
  EXECUTE $policy$
    CREATE POLICY bfso_storage_select ON storage.objects
      FOR SELECT TO authenticated
      USING (
        bucket_id = 'bigfox-sales-orders'
        AND public.bigfox_so_user_can_view_documents(
          public.bigfox_so_safe_uuid((storage.foldername(name))[1])
        )
      )
  $policy$;

  EXECUTE 'DROP POLICY IF EXISTS bfso_storage_insert ON storage.objects';
  EXECUTE $policy$
    CREATE POLICY bfso_storage_insert ON storage.objects
      FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'bigfox-sales-orders'
        AND array_length(storage.foldername(name), 1) = 2
        AND lower(right(name, 4)) = '.pdf'
        AND public.bigfox_so_user_can_access_branch(
          public.bigfox_so_safe_uuid((storage.foldername(name))[1])
        )
        AND EXISTS (
          SELECT 1
          FROM public.bigfox_sales_orders o
          WHERE o.id = public.bigfox_so_safe_uuid((storage.foldername(name))[2])
            AND o.branch_id = public.bigfox_so_safe_uuid((storage.foldername(name))[1])
            AND o.is_current = true
            AND o.status IN ('draft', 'confirmed')
        )
      )
  $policy$;

  RAISE NOTICE 'BIGFOX storage policies applied (bfso_storage_select, bfso_storage_insert).';
END
$outer$;
