-- ============================================================================
-- READ-ONLY PREFLIGHT (DO NOT APPLY)
-- Target draft: 20261127000001_bigfox_sales_orders.DRAFT.sql
--
-- This file contains SELECT statements only. It must not be run as part of the
-- migration. Review every result set before applying the draft.
--
-- The draft itself is wrapped in BEGIN/COMMIT and MUST be executed as ONE
-- transaction (single statement batch / single Supabase SQL editor run).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Session / version
-- ---------------------------------------------------------------------------
SELECT current_user AS execution_role,
       session_user AS login_role,
       current_setting('server_version') AS pg_version,
       version() AS full_version;

-- ---------------------------------------------------------------------------
-- 1. Helper functions
--    set_updated_at() must already exist and must NOT be redefined by the draft.
--    bigfox_* functions must not exist yet (fresh apply).
-- ---------------------------------------------------------------------------
SELECT n.nspname AS schema_name,
       p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS args,
       pg_get_function_result(p.oid) AS returns,
       p.prosecdef AS security_definer,
       p.provolatile AS volatility,
       p.proconfig AS settings,
       pg_get_userbyid(p.proowner) AS owner
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND (p.proname = 'set_updated_at' OR p.proname LIKE 'bigfox\_%' ESCAPE '\')
ORDER BY p.proname;

-- Exact definition of the existing production helper (must be unchanged).
SELECT CASE
         WHEN to_regprocedure('public.set_updated_at()') IS NULL THEN
           'MISSING: public.set_updated_at()'
         ELSE pg_get_functiondef(to_regprocedure('public.set_updated_at()'))
       END AS set_updated_at_definition;

-- Optional UUID helper from another draft: NOT required by this migration.
SELECT n.nspname AS schema_name,
       p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'safe_uuid';

-- ---------------------------------------------------------------------------
-- 2. Required relations (public tables + storage schema objects)
-- ---------------------------------------------------------------------------
SELECT n.nspname AS schema_name,
       c.relname AS relation_name,
       c.relkind,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE (n.nspname = 'public'
        AND c.relname IN (
          'branches', 'customers', 'products', 'sub_products', 'users',
          'sales_entries', 'dispatches'
        ))
   OR (n.nspname = 'storage' AND c.relname IN ('buckets', 'objects'))
ORDER BY n.nspname, c.relname;

-- Required columns on pre-existing relations.
SELECT table_schema, table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE (table_schema = 'public' AND (
         (table_name = 'customers'    AND column_name IN ('id','branch_id','name','gst_number','status'))
      OR (table_name = 'products'     AND column_name IN ('id','branch_id','name'))
      OR (table_name = 'sub_products' AND column_name IN ('id','product_id','name'))
      OR (table_name = 'branches'     AND column_name IN ('id','name'))
      OR (table_name = 'users'        AND column_name IN ('id','role','branch_id'))
      OR (table_name = 'sales_entries' AND column_name IN ('id','branch_id'))
      OR (table_name = 'dispatches'    AND column_name IN ('id','branch_id'))
      ))
   OR (table_schema = 'storage' AND table_name = 'buckets'
       AND column_name IN ('id','name','public','file_size_limit','allowed_mime_types'))
ORDER BY table_schema, table_name, column_name;

-- storage helper functions used by the policies.
SELECT n.nspname AS schema_name,
       p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'storage'
  AND p.proname IN ('foldername', 'filename', 'extension');

-- ---------------------------------------------------------------------------
-- 3. Existing BIGFOX objects (must be empty before the first apply)
-- ---------------------------------------------------------------------------
SELECT 'relation' AS object_type, n.nspname AS schema_name, c.relname AS object_name
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relname LIKE 'bigfox\_%' ESCAPE '\'
   OR c.relname LIKE 'bfso\_%' ESCAPE '\'
UNION ALL
SELECT 'function', n.nspname, p.proname
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.proname LIKE 'bigfox\_%' ESCAPE '\'
UNION ALL
SELECT 'policy', schemaname, policyname
FROM pg_policies
WHERE policyname LIKE 'bfso\_%' ESCAPE '\'
   OR policyname LIKE 'bigfox\_%' ESCAPE '\'
ORDER BY object_type, schema_name, object_name;

-- Existing indexes/triggers that would collide with the draft's names.
SELECT 'index' AS object_type, schemaname AS schema_name, indexname AS object_name
FROM pg_indexes
WHERE indexname LIKE 'idx\_bfso\_%' ESCAPE '\'
   OR indexname LIKE 'uq\_bfso\_%' ESCAPE '\'
UNION ALL
SELECT 'trigger', n.nspname, t.tgname
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE t.tgname LIKE 'trg\_bfso\_%' ESCAPE '\'
ORDER BY object_type, schema_name, object_name;

-- ---------------------------------------------------------------------------
-- 4. Storage bucket configuration
-- ---------------------------------------------------------------------------
SELECT id, name, "public", file_size_limit, allowed_mime_types
FROM storage.buckets
WHERE id = 'bigfox-sales-orders';

-- Expected for a NEW bucket: public = false, limit = 26214400,
-- allowed_mime_types = {application/pdf}.
-- If the bucket already exists, the draft raises unless these match exactly
-- (or allowed_mime_types is a subset of application/pdf).

-- ---------------------------------------------------------------------------
-- 5. ALL policies on storage.objects (not only BIGFOX-related ones)
--    Existing permissive policies can defeat the new restrictive ones.
-- ---------------------------------------------------------------------------
SELECT policyname,
       permissive,
       roles,
       cmd,
       qual,
       with_check
FROM pg_policies
WHERE schemaname = 'storage'
  AND tablename = 'objects'
ORDER BY policyname;

-- ---------------------------------------------------------------------------
-- 6. storage.objects ownership / RLS / privileges
--    CREATE POLICY requires ownership of the table (or superuser).
-- ---------------------------------------------------------------------------
SELECT n.nspname AS schema_name,
       c.relname AS relation_name,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       current_user = pg_get_userbyid(c.relowner) AS current_user_is_owner,
       (SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user) AS current_user_is_superuser
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage' AND c.relname = 'objects';

-- Effective privileges for the roles used by the frontend.
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'storage' AND table_name = 'objects'
  AND grantee IN ('anon', 'authenticated')
ORDER BY grantee, privilege_type;

-- ---------------------------------------------------------------------------
-- 7. Existing table privileges and default privileges
--    New tables are created read-only for clients by the draft. Verify that
--    no broad default privileges would re-grant writes to future tables.
-- ---------------------------------------------------------------------------
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'branches', 'customers', 'products', 'sub_products', 'users',
    'sales_entries', 'dispatches'
  )
  AND grantee IN ('anon', 'authenticated')
ORDER BY table_name, grantee, privilege_type;

SELECT pg_get_userbyid(d.defaclrole) AS owner,
       n.nspname AS schema_name,
       d.defaclobjtype AS object_type,
       d.defaclacl AS acl
FROM pg_default_acl d
LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
WHERE d.defaclobjtype IN ('r', 'f', 'S')
  AND (n.nspname IN ('public', 'storage') OR n.nspname IS NULL)
ORDER BY n.nspname, d.defaclobjtype;

-- Does the execution role own schema public (needed to create objects)?
SELECT n.nspname AS schema_name,
       pg_get_userbyid(n.nspowner) AS owner,
       has_schema_privilege(current_user, n.oid, 'CREATE') AS can_create
FROM pg_namespace n
WHERE n.nspname IN ('public', 'storage')
ORDER BY n.nspname;

-- ---------------------------------------------------------------------------
-- 8. Collision check for the partial unique index name and composite keys
-- ---------------------------------------------------------------------------
SELECT conname, conrelid::regclass AS relation, contype
FROM pg_constraint
WHERE conname LIKE 'bfso\_%' ESCAPE '\'
   OR conname LIKE 'bigfox\_%' ESCAPE '\';

-- ---------------------------------------------------------------------------
-- 9. Pre-apply summary
-- ---------------------------------------------------------------------------
SELECT
  (SELECT count(*) FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE (c.relname LIKE 'bigfox\_%' ESCAPE '\' OR c.relname LIKE 'bfso\_%' ESCAPE '\')) AS existing_bigfox_relations,
  (SELECT count(*) FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.proname LIKE 'bigfox\_%' ESCAPE '\') AS existing_bigfox_functions,
  (SELECT count(*) FROM pg_policies
    WHERE policyname LIKE 'bfso\_%' ESCAPE '\') AS existing_bfso_policies,
  (SELECT count(*) FROM storage.buckets WHERE id = 'bigfox-sales-orders') AS existing_bucket,
  (SELECT count(*) FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_updated_at') AS set_updated_at_present,
  (SELECT count(*) FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_current_user_role') AS get_current_user_role_present;
