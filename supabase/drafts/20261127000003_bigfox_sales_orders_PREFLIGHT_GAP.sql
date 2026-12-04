-- ============================================================================
-- READ-ONLY PREFLIGHT GAP CLOSURE (DO NOT APPLY)
--
-- Target migration   : 20261127000001_bigfox_sales_orders.DRAFT.sql
-- Existing preflight : 20261127000002_bigfox_sales_orders_PREFLIGHT.sql
--
-- PURPOSE
--   Close the permission gaps left open by the first preflight pass:
--     S1  storage.objects owner / relrowsecurity / relforcerowsecurity /
--         current_user_is_owner / current_user_is_superuser  (the missing
--         result set from preflight section 6) + can-CREATE-POLICY verdict
--     S2  storage.buckets INSERT privilege and RLS status
--     S3  REFERENCES on auth.users and FK-target uniqueness
--     S4  identity, return type, SECURITY DEFINER, search_path, owner and
--         ACL of public.get_current_user_role()
--     S5  definition and ACL of public.set_updated_at()
--     S6  EXECUTE for authenticated on storage.foldername(...)
--     S7  privileges required by the migration's foreign keys and by the
--         SECURITY DEFINER RPC bodies
--     S8  auth.uid() and gen_random_uuid() availability
--     S9  one consolidated PASS / FAIL / UNKNOWN summary (run last)
--     S10 PHASE 1 / PHASE 2 SECURITY CORRECTIONS: phase-aware checks
--          (FIX 1 phase labels, FIX 2 broad-policy audit, FIX 3 phase-aware
--          summary). Post-Phase-1 helper/table/bucket/privilege checks and
--          pre-Phase-2 policy checks. Read-only. Run S10 before Phase 2.
--
-- RULES
--   * Every statement is a SELECT. Nothing here creates, alters, drops,
--     inserts, updates, deletes, grants, revokes or truncates anything, and
--     no function is executed. Safe to run in the Supabase SQL Editor.
--   * No assumption is made about role ownership or default privileges:
--     every gate reports an OBSERVED value next to a REQUIRED value and an
--     explicit verdict.
--
-- VERDICT MEANINGS
--   PASS     observed catalog state satisfies the requirement
--   FAIL     it does not; the migration will fail or will be unsafe
--   UNKNOWN  not determinable from catalog state (object/role not found, or
--            a runtime expression that cannot be evaluated statically)
--   INFO     observation only, no gate
--
-- HOW TO RUN
--   If the editor shows only the last result grid of a multi-statement
--   batch, run each numbered section on its own and finish with S9.
--   S9 is self-contained and repeats every gate, so S9 alone answers the
--   question when only one grid can be captured.
--
-- COPY BACK
--   S1 (Q1-Q5 grid), S1 raw detail, S2, S3, S4, S5, S6, S7, S9 and the new S10.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- S0. SESSION CONTEXT
--     Establishes which role the verdicts below actually apply to.
-- ----------------------------------------------------------------------------
SELECT 'S0 CONTEXT' AS section,
       current_user                      AS execution_role,
       session_user                      AS login_role,
       current_setting('server_version') AS server_version,
       (SELECT rolsuper     FROM pg_roles WHERE rolname = current_user) AS is_superuser,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypassrls,
       (SELECT rolinherit   FROM pg_roles WHERE rolname = current_user) AS inherit_privileges;

SELECT 'S0 CONTEXT' AS section,
       'role memberships of ' || current_user AS check_name,
       COALESCE((SELECT string_agg(g.rolname::text, ', ' ORDER BY g.rolname)
                 FROM pg_auth_members m
                 JOIN pg_roles g ON g.oid = m.roleid
                 WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)),
                '(no memberships)') AS observed,
       'informational: explains ownership and privilege inheritance' AS required,
       'INFO' AS verdict;


-- ----------------------------------------------------------------------------
-- S1. storage.objects - OWNERSHIP, RLS, POLICY-CREATION ABILITY
--     Answers Q1-Q5 of the review. This is the result set that was missing
--     from the first preflight run.
-- ----------------------------------------------------------------------------
WITH obj AS (
  SELECT c.oid,
         c.relowner,
         c.relrowsecurity,
         c.relforcerowsecurity,
         pg_get_userbyid(c.relowner)::text AS owner_name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage'
    AND c.relname = 'objects'
),
me AS (
  SELECT oid AS role_oid, rolsuper, rolbypassrls
  FROM pg_roles
  WHERE rolname = current_user
),
g AS (
  SELECT o.owner_name,
         o.relrowsecurity,
         o.relforcerowsecurity,
         o.relowner,
         m.role_oid,
         m.rolsuper,
         m.rolbypassrls,
         (o.relowner = m.role_oid) AS is_owner,
         pg_has_role(m.role_oid, o.relowner, 'USAGE') AS has_privs_of_owner
  FROM obj o
  CROSS JOIN me m
)
SELECT 'S1 storage.objects' AS section,
       'Q1 who owns storage.objects' AS check_name,
       COALESCE((SELECT owner_name FROM g), 'NOT FOUND') AS observed,
       'role that owns the table' AS required,
       CASE WHEN EXISTS (SELECT 1 FROM g) THEN 'INFO'
            ELSE 'UNKNOWN (storage.objects not found)' END AS verdict
UNION ALL
SELECT 'S1 storage.objects',
       'Q2 RLS enabled on storage.objects',
       COALESCE((SELECT relrowsecurity::text FROM g), 'NOT FOUND'),
       'true (the draft''s storage policies are inert without RLS)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM g) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT relrowsecurity FROM g) THEN 'PASS'
            ELSE 'FAIL (RLS disabled)' END
UNION ALL
SELECT 'S1 storage.objects',
       'Q3 current_user owns storage.objects',
       COALESCE((SELECT is_owner::text FROM g), 'NOT FOUND'),
       'true (direct ownership permits CREATE/DROP POLICY)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM g) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT is_owner FROM g) THEN 'PASS'
            ELSE 'FAIL' END
UNION ALL
SELECT 'S1 storage.objects',
       'Q4 current_user is superuser',
       COALESCE((SELECT rolsuper::text FROM g), 'NOT FOUND'),
       'true (superuser is the alternative to ownership)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM g) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT rolsuper FROM g) THEN 'PASS'
            ELSE 'FAIL' END
UNION ALL
SELECT 'S1 storage.objects',
       'Q5 can CREATE/DROP POLICY on storage.objects',
       COALESCE((SELECT (is_owner OR rolsuper OR has_privs_of_owner)::text FROM g), 'NOT FOUND'),
       'true (owner, superuser, or privileges of the owning role)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM g) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT (is_owner OR rolsuper OR has_privs_of_owner) FROM g) THEN 'PASS'
            ELSE 'FAIL (not owner, not superuser, no privileges of the owning role)' END;

-- Exact preflight section 6 query, plus three diagnostic columns.
SELECT n.nspname AS schema_name,
       c.relname AS relation_name,
       pg_get_userbyid(c.relowner)::text AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       current_user = pg_get_userbyid(c.relowner) AS current_user_is_owner,
       (SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user) AS current_user_is_superuser,
       (SELECT r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user) AS current_user_bypassrls,
       pg_has_role((SELECT oid FROM pg_roles WHERE rolname = current_user),
                   c.relowner, 'USAGE') AS current_user_has_privs_of_owner
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage' AND c.relname = 'objects';


-- ----------------------------------------------------------------------------
-- S2. storage.buckets - INSERT PRIVILEGE AND RLS
--     The migration inserts the bigfox-sales-orders bucket from a DO block,
--     so the execution role needs INSERT plus an RLS path.
-- ----------------------------------------------------------------------------
WITH me AS (
  SELECT oid AS role_oid, rolsuper, rolbypassrls
  FROM pg_roles WHERE rolname = current_user
),
b AS (
  SELECT c.oid, c.relowner, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage' AND c.relname = 'buckets'
)
SELECT 'S2 storage.buckets' AS section,
       'bucket INSERT prerequisite' AS check_name,
       'rls=' || COALESCE((SELECT relrowsecurity::text FROM b), 'NOT FOUND')
         || ', force_rls=' || COALESCE((SELECT relforcerowsecurity::text FROM b), 'NOT FOUND')
         || ', can_insert=' || COALESCE((SELECT (CASE
                                                    WHEN to_regclass('storage.buckets') IS NULL THEN NULL
                                                    ELSE has_table_privilege(current_user, 'storage.buckets', 'INSERT')
                                                  END)::text
                                         FROM b), 'NOT FOUND')
         || ', policies=' || COALESCE((SELECT count(*)::text
                                       FROM pg_policy p JOIN b ON b.oid = p.polrelid), '0') AS observed,
       'can_insert = true and (RLS disabled or owner/superuser/BYPASSRLS or an applicable permissive policy)' AS required,
       CASE
         WHEN NOT EXISTS (SELECT 1 FROM b) THEN 'UNKNOWN (storage.buckets not found)'
         WHEN NOT (SELECT (CASE
                             WHEN to_regclass('storage.buckets') IS NULL THEN false
                             ELSE has_table_privilege(current_user, 'storage.buckets', 'INSERT')
                           END)
                   FROM b)
           THEN 'FAIL (missing INSERT privilege on storage.buckets)'
         WHEN NOT (SELECT relrowsecurity FROM b) THEN 'PASS (RLS disabled; grants govern)'
         WHEN EXISTS (SELECT 1 FROM me WHERE rolsuper OR rolbypassrls) THEN 'PASS (superuser or BYPASSRLS)'
         WHEN EXISTS (SELECT 1 FROM b, me
                      WHERE b.relowner = me.role_oid AND NOT b.relforcerowsecurity)
           THEN 'PASS (table owner bypasses RLS)'
         WHEN EXISTS (SELECT 1 FROM pg_policy p, b, me
                      WHERE p.polrelid = b.oid
                        AND p.polpermissive
                        AND p.polcmd IN ('a', '*')
                        AND (0::oid = ANY(p.polroles)
                             OR me.role_oid = ANY(p.polroles)
                             OR EXISTS (SELECT 1 FROM pg_auth_members am
                                        WHERE am.roleid = ANY(p.polroles)
                                          AND am.member = me.role_oid)))
           THEN 'PASS (applicable permissive INSERT policy; expression still evaluated at runtime)'
         ELSE 'FAIL (RLS enabled and no applicable permissive INSERT policy)'
       END AS verdict;

-- Every existing policy on storage.buckets, for manual review.
SELECT 'S2 storage.buckets' AS section,
       p.polname AS policy_name,
       CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE'
                     WHEN 'd' THEN 'DELETE' WHEN '*' THEN 'ALL' ELSE p.polcmd::text END AS command,
       CASE WHEN p.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END AS permissive,
       CASE WHEN 0::oid = ANY(p.polroles) THEN 'PUBLIC'
            ELSE (SELECT string_agg(r.rolname::text, ', ' ORDER BY r.rolname)
                  FROM pg_roles r WHERE r.oid = ANY(p.polroles)) END AS applies_to
FROM pg_policy p
WHERE p.polrelid = to_regclass('storage.buckets')
ORDER BY p.polname;


-- ----------------------------------------------------------------------------
-- S3. auth.users - REFERENCES PRIVILEGE AND FK-TARGET UNIQUENESS
--     The migration declares eight foreign keys to auth.users(id).
-- ----------------------------------------------------------------------------
SELECT 'S3 auth.users' AS section,
       (to_regclass('auth.users') IS NOT NULL)::text AS relation_exists,
       (CASE WHEN to_regclass('auth.users') IS NULL THEN NULL
             ELSE has_schema_privilege(current_user, 'auth', 'USAGE') END)::text AS auth_schema_usage,
       (CASE WHEN to_regclass('auth.users') IS NULL THEN NULL
             ELSE has_table_privilege(current_user, 'auth.users', 'REFERENCES') END)::text AS can_reference,
       CASE
         WHEN to_regclass('auth.users') IS NULL THEN 'UNKNOWN (auth.users not found)'
         WHEN NOT has_schema_privilege(current_user, 'auth', 'USAGE')
           THEN 'FAIL (no USAGE on schema auth)'
         WHEN NOT has_table_privilege(current_user, 'auth.users', 'REFERENCES')
           THEN 'FAIL (no REFERENCES on auth.users; CREATE TABLE ... REFERENCES will be rejected)'
         ELSE 'PASS'
       END AS verdict;

-- auth.users(id) must have a single-column PRIMARY KEY or UNIQUE constraint
-- for the foreign keys to be valid.
SELECT 'S3 auth.users' AS section,
       COALESCE((SELECT c.conname
                 FROM pg_constraint c
                 WHERE c.conrelid = to_regclass('auth.users')
                   AND c.contype IN ('p', 'u')
                   AND c.conkey = ARRAY[(SELECT a.attnum
                                         FROM pg_attribute a
                                         WHERE a.attrelid = to_regclass('auth.users')
                                           AND a.attname = 'id')]::smallint[]
                 LIMIT 1), 'NONE') AS id_unique_constraint,
       CASE
         WHEN to_regclass('auth.users') IS NULL THEN 'UNKNOWN (auth.users not found)'
         WHEN EXISTS (SELECT 1 FROM pg_constraint c
                      WHERE c.conrelid = to_regclass('auth.users')
                        AND c.contype IN ('p', 'u')
                        AND c.conkey = ARRAY[(SELECT a.attnum
                                              FROM pg_attribute a
                                              WHERE a.attrelid = to_regclass('auth.users')
                                                AND a.attname = 'id')]::smallint[])
           THEN 'PASS'
         ELSE 'FAIL (auth.users(id) has no single-column unique or primary key constraint)'
       END AS verdict;


-- ----------------------------------------------------------------------------
-- S4. public.get_current_user_role()
--     Called by nine RPCs. Must take no arguments, return TEXT, be
--     SECURITY DEFINER, and pin search_path to public.
-- ----------------------------------------------------------------------------
WITH f AS (
  SELECT p.*
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'get_current_user_role'
)
SELECT 'S4 get_current_user_role' AS section,
       (SELECT count(*) FROM f) AS overload_count,
       COALESCE((SELECT string_agg(pg_get_function_identity_arguments(oid), ' | ') FROM f), '(none)') AS identity_args,
       COALESCE((SELECT string_agg(pg_get_function_result(oid), ' | ') FROM f), '(none)') AS returns,
       COALESCE((SELECT string_agg(prosecdef::text, ' | ') FROM f), '(none)') AS security_definer,
       COALESCE((SELECT string_agg(COALESCE(array_to_string(proconfig, ','), 'NULL'), ' | ') FROM f), '(none)') AS search_path_settings,
       COALESCE((SELECT string_agg(COALESCE(proacl::text, 'NULL (default privileges)'), ' | ') FROM f), '(none)') AS acl,
       COALESCE((SELECT string_agg(pg_get_userbyid(proowner)::text, ' | ') FROM f), '(none)') AS owner,
       CASE
         WHEN NOT EXISTS (SELECT 1 FROM f) THEN 'UNKNOWN (function not found)'
         WHEN (SELECT count(*) FROM f) > 1
           THEN 'UNKNOWN (multiple overloads; expected exactly one public.get_current_user_role())'
         WHEN NOT EXISTS (SELECT 1 FROM f
                          WHERE pg_get_function_identity_arguments(oid) = ''
                            AND pg_get_function_result(oid) = 'text'
                            AND prosecdef
                            AND 'search_path=public' = ANY(COALESCE(proconfig, ARRAY[]::text[])))
           THEN 'FAIL (signature, return type, SECURITY DEFINER or search_path mismatch)'
         WHEN NOT EXISTS (SELECT 1 FROM f
                          WHERE has_function_privilege(current_user, oid, 'EXECUTE'))
           THEN 'FAIL (execution role cannot EXECUTE)'
         ELSE 'PASS'
       END AS verdict;


-- ----------------------------------------------------------------------------
-- S5. public.set_updated_at()
--     The migration must NOT redefine it; it only attaches two BEFORE UPDATE
--     triggers. The existing contract must be: returns trigger, executable by
--     the migration role, and assigns NEW.updated_at.
-- ----------------------------------------------------------------------------
WITH f AS (
  SELECT p.*
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'set_updated_at'
)
SELECT 'S5 set_updated_at' AS section,
       (SELECT count(*) FROM f) AS overload_count,
       COALESCE((SELECT string_agg(pg_get_function_identity_arguments(oid), ' | ') FROM f), '(none)') AS identity_args,
       COALESCE((SELECT string_agg(pg_get_function_result(oid), ' | ') FROM f), '(none)') AS returns,
       COALESCE((SELECT string_agg(prosecdef::text, ' | ') FROM f), '(none)') AS security_definer,
       COALESCE((SELECT string_agg(COALESCE(array_to_string(proconfig, ','), 'NULL'), ' | ') FROM f), '(none)') AS search_path_settings,
       COALESCE((SELECT string_agg(COALESCE(proacl::text, 'NULL (default privileges)'), ' | ') FROM f), '(none)') AS acl,
       COALESCE((SELECT string_agg(pg_get_userbyid(proowner)::text, ' | ') FROM f), '(none)') AS owner,
       CASE
         WHEN NOT EXISTS (SELECT 1 FROM f) THEN 'UNKNOWN (function not found)'
         WHEN NOT EXISTS (SELECT 1 FROM f WHERE pg_get_function_result(oid) = 'trigger')
           THEN 'FAIL (not a trigger function)'
         WHEN NOT EXISTS (SELECT 1 FROM f WHERE has_function_privilege(current_user, oid, 'EXECUTE'))
           THEN 'FAIL (execution role cannot EXECUTE; CREATE TRIGGER will be rejected)'
         WHEN NOT EXISTS (SELECT 1 FROM f WHERE pg_get_functiondef(oid) ILIKE '%updated_at%')
           THEN 'FAIL (body does not reference updated_at)'
         ELSE 'PASS'
       END AS verdict;

-- Exact live definition. Repository baseline for comparison
-- (supabase/migrations/20260516070000_consolidated_schema.sql):
--   CREATE OR REPLACE FUNCTION public.set_updated_at()
--   RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS
--   BEGIN NEW.updated_at = now(); RETURN NEW; END;
SELECT pg_get_functiondef(p.oid) AS set_updated_at_definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'set_updated_at';


-- ----------------------------------------------------------------------------
-- S6. storage.foldername(...) - EXECUTE FOR authenticated
--     Policy expressions run as the querying role, so authenticated needs
--     EXECUTE on every foldername overload the migration calls.
-- ----------------------------------------------------------------------------
WITH f AS (
  SELECT p.*
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'storage'
    AND p.proname = 'foldername'
)
SELECT 'S6 storage.foldername' AS section,
       (SELECT count(*) FROM f) AS overload_count,
       COALESCE((SELECT string_agg(oid::regprocedure::text, ' | ') FROM f), '(none)') AS signatures,
       COALESCE((SELECT string_agg(COALESCE(proacl::text, 'NULL (default privileges)'), ' | ') FROM f), '(none)') AS acl,
       COALESCE((SELECT string_agg(pg_get_userbyid(proowner)::text, ' | ') FROM f), '(none)') AS owner,
       CASE
         WHEN NOT EXISTS (SELECT 1 FROM f) THEN 'UNKNOWN (function not found)'
         WHEN to_regrole('authenticated') IS NULL THEN 'UNKNOWN (role authenticated not found)'
         WHEN EXISTS (SELECT 1 FROM f
                      WHERE has_function_privilege('authenticated'::name, oid, 'EXECUTE'))
           THEN 'PASS'
         ELSE 'FAIL (authenticated cannot EXECUTE; storage policies would raise at query time)'
       END AS verdict;


-- ----------------------------------------------------------------------------
-- S7. PRIVILEGES REQUIRED BY THE MIGRATION'S FOREIGN KEYS AND RPC BODIES
--     REFERENCES on every existing FK target, SELECT for the SECURITY
--     DEFINER bodies, plus schema USAGE and CREATE.
-- ----------------------------------------------------------------------------
SELECT 'S7 privileges' AS section,
       v.relation,
       v.privilege,
       CASE WHEN to_regclass(v.relation) IS NULL THEN 'NOT FOUND'
            ELSE has_table_privilege(current_user, v.relation, v.privilege)::text END AS granted,
       CASE WHEN to_regclass(v.relation) IS NULL THEN 'UNKNOWN (relation not found)'
            WHEN has_table_privilege(current_user, v.relation, v.privilege) THEN 'PASS'
            ELSE 'FAIL' END AS verdict
FROM (VALUES
        ('public.branches',     'REFERENCES'),
        ('public.customers',    'REFERENCES'),
        ('public.products',     'REFERENCES'),
        ('public.sub_products', 'REFERENCES'),
        ('public.users',        'SELECT'),
        ('public.branches',     'SELECT'),
        ('public.customers',    'SELECT'),
        ('public.products',     'SELECT'),
        ('public.sub_products', 'SELECT')
     ) AS v(relation, privilege);

SELECT 'S7 privileges' AS section,
       'schema ' || n.nspname AS relation,
       'USAGE' AS privilege,
       has_schema_privilege(current_user, n.oid, 'USAGE')::text AS granted,
       CASE WHEN has_schema_privilege(current_user, n.oid, 'USAGE') THEN 'PASS' ELSE 'FAIL' END AS verdict
FROM pg_namespace n
WHERE n.nspname IN ('public', 'auth', 'storage')
UNION ALL
SELECT 'S7 privileges',
       'schema public',
       'CREATE',
       has_schema_privilege(current_user, 'public', 'CREATE')::text,
       CASE WHEN has_schema_privilege(current_user, 'public', 'CREATE') THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S7 privileges',
       'schema storage',
       'CREATE',
       COALESCE(has_schema_privilege(current_user, 'storage', 'CREATE')::text, 'NULL'),
       'INFO (not required: this migration creates no objects in the storage schema)';


-- ----------------------------------------------------------------------------
-- S8. BUILT-INS USED BY THE MIGRATION
-- ----------------------------------------------------------------------------
SELECT 'S8 built-ins' AS section,
       'auth.uid()' AS object,
       COALESCE(to_regprocedure('auth.uid()')::text, 'NOT FOUND') AS resolved,
       (CASE WHEN to_regprocedure('auth.uid()') IS NULL THEN NULL
             ELSE has_function_privilege(current_user, to_regprocedure('auth.uid()'), 'EXECUTE') END)::text AS executable_by_current_user,
       CASE WHEN to_regprocedure('auth.uid()') IS NULL THEN 'UNKNOWN (not found)'
            WHEN has_function_privilege(current_user, to_regprocedure('auth.uid()'), 'EXECUTE') THEN 'PASS'
            ELSE 'FAIL' END AS verdict
UNION ALL
SELECT 'S8 built-ins',
       'gen_random_uuid()',
       COALESCE(to_regprocedure('gen_random_uuid()')::text, 'NOT FOUND'),
       (to_regprocedure('gen_random_uuid()') IS NOT NULL)::text,
       CASE WHEN to_regprocedure('gen_random_uuid()') IS NULL
            THEN 'FAIL (not found; requires PostgreSQL 13+)' ELSE 'PASS' END;


-- ----------------------------------------------------------------------------
-- S9. CONSOLIDATED SUMMARY - RUN THIS LAST
--     One row per gate. Every row is self-contained, so this grid alone
--     answers the execution-readiness question.
-- ----------------------------------------------------------------------------
WITH
me AS (
  SELECT oid AS role_oid, rolsuper, rolbypassrls
  FROM pg_roles WHERE rolname = current_user
),
so AS (
  SELECT c.oid, c.relowner, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage' AND c.relname = 'objects'
),
sb AS (
  SELECT c.oid, c.relowner, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage' AND c.relname = 'buckets'
),
gcur AS (
  SELECT p.* FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'get_current_user_role'
),
gset AS (
  SELECT p.* FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'set_updated_at'
),
gfold AS (
  SELECT p.* FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'storage' AND p.proname = 'foldername'
),
fkref AS (
  SELECT bool_and(CASE WHEN to_regclass(t.relation) IS NULL THEN false
                       ELSE has_table_privilege(current_user, t.relation, 'REFERENCES') END) AS ok
  FROM (VALUES ('public.branches'), ('public.customers'),
               ('public.products'), ('public.sub_products')) AS t(relation)
)
SELECT 'S9 SUMMARY' AS section,
       'G01 storage.objects owner' AS gate,
       COALESCE((SELECT pg_get_userbyid(relowner)::text FROM so), 'NOT FOUND') AS observed,
       'informational' AS required,
       CASE WHEN EXISTS (SELECT 1 FROM so) THEN 'INFO'
            ELSE 'UNKNOWN (storage.objects not found)' END AS verdict
UNION ALL
SELECT 'S9 SUMMARY', 'G02 storage.objects RLS enabled',
       COALESCE((SELECT relrowsecurity::text FROM so), 'NOT FOUND'),
       'true',
       CASE WHEN NOT EXISTS (SELECT 1 FROM so) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT relrowsecurity FROM so) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G03 current_user owns storage.objects',
       COALESCE((SELECT (so.relowner = me.role_oid)::text FROM so, me), 'NOT FOUND'),
       'true',
       CASE WHEN NOT EXISTS (SELECT 1 FROM so) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT so.relowner = me.role_oid FROM so, me) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G04 current_user is superuser',
       COALESCE((SELECT rolsuper::text FROM me), 'NOT FOUND'),
       'true',
       CASE WHEN (SELECT rolsuper FROM me) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G05 can CREATE/DROP POLICY on storage.objects',
       COALESCE((SELECT (so.relowner = me.role_oid
                         OR me.rolsuper
                         OR pg_has_role(me.role_oid, so.relowner, 'USAGE'))::text
                 FROM so, me), 'NOT FOUND'),
       'true (owner, superuser, or privileges of the owning role)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM so) THEN 'UNKNOWN (storage.objects not found)'
            WHEN (SELECT so.relowner = me.role_oid
                         OR me.rolsuper
                         OR pg_has_role(me.role_oid, so.relowner, 'USAGE')
                  FROM so, me) THEN 'PASS'
            ELSE 'FAIL (not owner, not superuser, no privileges of the owning role)' END
UNION ALL
SELECT 'S9 SUMMARY', 'G06 storage.buckets INSERT privilege',
       COALESCE((SELECT (CASE WHEN to_regclass('storage.buckets') IS NULL THEN NULL
                              ELSE has_table_privilege(current_user, 'storage.buckets', 'INSERT')
                         END)::text
                 FROM sb), 'NOT FOUND'),
       'true',
       CASE WHEN NOT EXISTS (SELECT 1 FROM sb) THEN 'UNKNOWN (storage.buckets not found)'
            WHEN NOT (SELECT (CASE WHEN to_regclass('storage.buckets') IS NULL THEN false
                                   ELSE has_table_privilege(current_user, 'storage.buckets', 'INSERT')
                              END)
                      FROM sb)
              THEN 'FAIL (missing INSERT privilege)'
            ELSE 'PASS' END
UNION ALL
SELECT 'S9 SUMMARY', 'G07 storage.buckets RLS allows INSERT',
       COALESCE((SELECT relrowsecurity::text FROM sb), 'NOT FOUND'),
       'true (or an RLS path exists)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM sb) THEN 'UNKNOWN (storage.buckets not found)'
            WHEN NOT (SELECT relrowsecurity FROM sb) THEN 'PASS (RLS disabled)'
            WHEN EXISTS (SELECT 1 FROM me WHERE rolsuper OR rolbypassrls)
              THEN 'PASS (superuser or BYPASSRLS)'
            WHEN EXISTS (SELECT 1 FROM sb, me
                         WHERE sb.relowner = me.role_oid AND NOT sb.relforcerowsecurity)
              THEN 'PASS (table owner bypasses RLS)'
            WHEN EXISTS (SELECT 1 FROM pg_policy p, sb, me
                         WHERE p.polrelid = sb.oid
                           AND p.polpermissive
                           AND p.polcmd IN ('a', '*')
                           AND (0::oid = ANY(p.polroles)
                                OR me.role_oid = ANY(p.polroles)
                                OR EXISTS (SELECT 1 FROM pg_auth_members am
                                           WHERE am.roleid = ANY(p.polroles)
                                             AND am.member = me.role_oid)))
              THEN 'PASS (applicable permissive policy; expression evaluated at runtime)'
            ELSE 'FAIL (RLS on, no applicable permissive INSERT policy)' END
UNION ALL
SELECT 'S9 SUMMARY', 'G08 REFERENCES on auth.users',
       CASE WHEN to_regclass('auth.users') IS NULL THEN 'NOT FOUND'
            WHEN has_table_privilege(current_user, 'auth.users', 'REFERENCES') THEN 'true'
            ELSE 'false' END,
       'true',
       CASE WHEN to_regclass('auth.users') IS NULL THEN 'UNKNOWN (auth.users not found)'
            WHEN NOT has_schema_privilege(current_user, 'auth', 'USAGE')
              THEN 'FAIL (no USAGE on schema auth)'
            WHEN NOT has_table_privilege(current_user, 'auth.users', 'REFERENCES') THEN 'FAIL'
            ELSE 'PASS' END
UNION ALL
SELECT 'S9 SUMMARY', 'G09 auth.users(id) is unique (FK target)',
       COALESCE((SELECT c.conname::text
                 FROM pg_constraint c
                 WHERE c.conrelid = to_regclass('auth.users')
                   AND c.contype IN ('p', 'u')
                   AND c.conkey = ARRAY[(SELECT a.attnum
                                         FROM pg_attribute a
                                         WHERE a.attrelid = to_regclass('auth.users')
                                           AND a.attname = 'id')]::smallint[]
                 LIMIT 1), 'NONE'),
       'a primary key or unique constraint on (id)',
       CASE WHEN to_regclass('auth.users') IS NULL THEN 'UNKNOWN (auth.users not found)'
            WHEN EXISTS (SELECT 1 FROM pg_constraint c
                         WHERE c.conrelid = to_regclass('auth.users')
                           AND c.contype IN ('p', 'u')
                           AND c.conkey = ARRAY[(SELECT a.attnum
                                                 FROM pg_attribute a
                                                 WHERE a.attrelid = to_regclass('auth.users')
                                                   AND a.attname = 'id')]::smallint[])
              THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G10 get_current_user_role() contract',
       COALESCE((SELECT string_agg(pg_get_function_identity_arguments(oid) || ' -> '
                                   || pg_get_function_result(oid)
                                   || ', secdef=' || prosecdef::text
                                   || ', settings=' || COALESCE(array_to_string(proconfig, ','), 'NULL'),
                                   ' | ')
                 FROM gcur), 'NOT FOUND'),
       '() -> text, secdef=true, settings=search_path=public',
       CASE WHEN NOT EXISTS (SELECT 1 FROM gcur) THEN 'UNKNOWN (function not found)'
            WHEN EXISTS (SELECT 1 FROM gcur
                         WHERE pg_get_function_identity_arguments(oid) = ''
                           AND pg_get_function_result(oid) = 'text'
                           AND prosecdef
                           AND 'search_path=public' = ANY(COALESCE(proconfig, ARRAY[]::text[])))
              THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G11 get_current_user_role() EXECUTE',
       COALESCE((SELECT string_agg(has_function_privilege(current_user, oid, 'EXECUTE')::text, ' | ')
                 FROM gcur), 'NOT FOUND'),
       'true',
       CASE WHEN NOT EXISTS (SELECT 1 FROM gcur) THEN 'UNKNOWN (function not found)'
            WHEN EXISTS (SELECT 1 FROM gcur
                         WHERE has_function_privilege(current_user, oid, 'EXECUTE'))
              THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G12 set_updated_at() contract',
       COALESCE((SELECT string_agg(pg_get_function_result(oid)
                                   || ', exec=' || has_function_privilege(current_user, oid, 'EXECUTE')::text
                                   || ', assigns_updated_at=' || (pg_get_functiondef(oid) ILIKE '%updated_at%')::text,
                                   ' | ')
                 FROM gset), 'NOT FOUND'),
       'trigger, exec=true, assigns_updated_at=true',
       CASE WHEN NOT EXISTS (SELECT 1 FROM gset) THEN 'UNKNOWN (function not found)'
            WHEN NOT EXISTS (SELECT 1 FROM gset WHERE pg_get_function_result(oid) = 'trigger')
              THEN 'FAIL (not a trigger function)'
            WHEN NOT EXISTS (SELECT 1 FROM gset
                             WHERE has_function_privilege(current_user, oid, 'EXECUTE'))
              THEN 'FAIL (no EXECUTE)'
            WHEN NOT EXISTS (SELECT 1 FROM gset WHERE pg_get_functiondef(oid) ILIKE '%updated_at%')
              THEN 'FAIL (body ignores updated_at)'
            ELSE 'PASS' END
UNION ALL
SELECT 'S9 SUMMARY', 'G13 storage.foldername EXECUTE for authenticated',
       COALESCE((SELECT string_agg(oid::regprocedure::text || ' = '
                                   || CASE WHEN to_regrole('authenticated') IS NULL THEN 'ROLE NOT FOUND'
                                           ELSE has_function_privilege('authenticated'::name, oid, 'EXECUTE')::text
                                      END, ' | ')
                 FROM gfold), 'NOT FOUND'),
       'true',
       CASE WHEN NOT EXISTS (SELECT 1 FROM gfold) THEN 'UNKNOWN (function not found)'
            WHEN to_regrole('authenticated') IS NULL THEN 'UNKNOWN (role authenticated not found)'
            WHEN EXISTS (SELECT 1 FROM gfold
                         WHERE has_function_privilege('authenticated'::name, oid, 'EXECUTE'))
              THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G14 REFERENCES on public FK targets',
       COALESCE((SELECT ok::text FROM fkref), 'NOT FOUND'),
       'true for branches, customers, products, sub_products',
       CASE WHEN (SELECT ok FROM fkref) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G15 SELECT on public.users',
       CASE WHEN to_regclass('public.users') IS NULL THEN 'NOT FOUND'
            ELSE has_table_privilege(current_user, 'public.users', 'SELECT')::text END,
       'true (used by the SECURITY DEFINER bodies)',
       CASE WHEN to_regclass('public.users') IS NULL THEN 'UNKNOWN (public.users not found)'
            WHEN has_table_privilege(current_user, 'public.users', 'SELECT') THEN 'PASS'
            ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G16 USAGE on schemas public, auth, storage',
       COALESCE((SELECT bool_and(has_schema_privilege(current_user, n.oid, 'USAGE'))::text
                 FROM pg_namespace n
                 WHERE n.nspname IN ('public', 'auth', 'storage')), 'NOT FOUND'),
       'true for all three',
       CASE WHEN (SELECT count(*) FROM pg_namespace
                  WHERE nspname IN ('public', 'auth', 'storage')) <> 3
              THEN 'UNKNOWN (schema missing)'
            WHEN (SELECT bool_and(has_schema_privilege(current_user, n.oid, 'USAGE'))
                  FROM pg_namespace n
                  WHERE n.nspname IN ('public', 'auth', 'storage'))
              THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G17 CREATE on schema public',
       has_schema_privilege(current_user, 'public', 'CREATE')::text,
       'true',
       CASE WHEN has_schema_privilege(current_user, 'public', 'CREATE')
            THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G18 auth.uid() EXECUTE',
       COALESCE(to_regprocedure('auth.uid()')::text, 'NOT FOUND'),
       'resolved and executable',
       CASE WHEN to_regprocedure('auth.uid()') IS NULL THEN 'UNKNOWN (not found)'
            WHEN has_function_privilege(current_user, to_regprocedure('auth.uid()'), 'EXECUTE')
              THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'S9 SUMMARY', 'G19 gen_random_uuid() available',
       COALESCE(to_regprocedure('gen_random_uuid()')::text, 'NOT FOUND'),
       'resolved',
       CASE WHEN to_regprocedure('gen_random_uuid()') IS NULL
            THEN 'FAIL (not found; requires PostgreSQL 13+)' ELSE 'PASS' END;

-- ============================================================================
-- S10. PHASE 1 / PHASE 2 SECURITY CORRECTIONS - CHECKS (READ-ONLY)
--    FIX 1 - Phase labelling.
--    FIX 2 - conservative fail-closed broad-policy audit via explicit
--            allowlist comparison against the 16 known production
--            storage.objects policies (text-pattern heuristic removed).
--    FIX 3 - phase-aware consolidated summary.
--    This file mutates nothing.
-- ============================================================================

-- S10.1 (POST_PHASE_1) storage.objects: postgres SELECT privilege required by
--      the Phase-1 registration RPC (object-existence verification).
SELECT 'S10 storage.objects' AS section,
       'POST_PHASE_1' AS phase,
       has_table_privilege(current_user, 'storage.objects', 'SELECT')::text AS current_user_has_select,
       has_table_privilege('postgres', 'storage.objects', 'SELECT')::text AS postgres_has_select,
       CASE WHEN to_regclass('storage.objects') IS NULL THEN 'UNKNOWN (storage.objects not found)'
            WHEN has_table_privilege('postgres', 'storage.objects', 'SELECT') THEN 'PASS'
            ELSE 'FAIL (postgres cannot SELECT storage.objects; register_bigfox_so_document cannot verify object existence)' END AS verdict;

-- S10.2 (POST_PHASE_1) helper contracts; missing helpers => NOT YET APPLICABLE,
--      or FAIL when Phase 1 is partially applied.
WITH expected(fn, want_args, want_result, want_secdef, want_auth_exec) AS (
  VALUES ('bigfox_so_user_can_access_branch', 'p_branch_id uuid', 'boolean', TRUE, TRUE),
         ('bigfox_so_safe_uuid', 'p_value text', 'uuid', FALSE, TRUE),
         ('bigfox_so_user_can_view_documents', 'p_branch_id uuid', 'boolean', TRUE, TRUE)
),
got AS (
  SELECT p.proname AS fn,
         count(*) AS overloads,
         string_agg(DISTINCT pg_get_function_identity_arguments(p.oid), ' | ') AS identities,
         string_agg(DISTINCT pg_get_function_result(p.oid), ' | ') AS results,
         string_agg(DISTINCT prosecdef::text, ' | ') AS secdefs,
         string_agg(DISTINCT COALESCE(array_to_string(proconfig, ','), 'NULL'), ' | ') AS settings,
         string_agg(DISTINCT has_function_privilege('authenticated', p.oid, 'EXECUTE')::text, ' | ') AS auth_exec
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('bigfox_so_user_can_access_branch', 'bigfox_so_safe_uuid', 'bigfox_so_user_can_view_documents')
  GROUP BY p.proname
),
anygot AS (SELECT count(*) AS n FROM got)
SELECT 'S10 helpers' AS section,
       'POST_PHASE_1' AS phase,
       e.fn AS helper,
       COALESCE(g.overloads, 0) AS overloads,
       COALESCE(g.identities, 'NOT_YET_APPLICABLE') AS identities,
       COALESCE(g.results, 'NOT_YET_APPLICABLE') AS results,
       COALESCE(g.secdefs, 'NOT_YET_APPLICABLE') AS secdefs,
       COALESCE(g.settings, 'NOT_YET_APPLICABLE') AS settings,
       COALESCE(g.auth_exec, 'NOT_YET_APPLICABLE') AS auth_exec,
       CASE
         WHEN g.fn IS NULL THEN
           CASE WHEN (SELECT n FROM anygot) = 0 THEN 'NOT YET APPLICABLE (Phase 1 not applied)'
                ELSE 'FAIL (Phase 1 partially applied: helper missing while another Phase-1 helper exists)' END
         WHEN g.identities = e.want_args
              AND g.results = e.want_result
              AND g.secdefs = (CASE WHEN e.fn = 'bigfox_so_safe_uuid' THEN 'false' ELSE 'true' END)
              AND g.settings = 'search_path=public'
              AND g.auth_exec = 'true'
           THEN 'PASS'
         ELSE 'FAIL (helper contract mismatch)' END AS verdict
FROM expected e
LEFT JOIN got g ON g.fn = e.fn
ORDER BY e.fn;

-- S10.3 (POST_PHASE_1) authenticated grants + RLS on the BIGFOX tables; missing
--      tables => NOT YET APPLICABLE or FAIL when Phase 1 is partially applied.
WITH expected(tblname) AS (
  VALUES ('bigfox_sales_orders'), ('bigfox_sales_order_lines'), ('bigfox_sales_order_documents'),
         ('bigfox_sales_order_invoice_links'), ('bigfox_sales_order_audit_events')
),
bf AS (
  SELECT c.oid, c.relname, c.relrowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN (SELECT tblname FROM expected)
),
present_count AS (SELECT count(*) AS n FROM bf),
total AS (SELECT count(*) AS n FROM expected)
SELECT 'S10 bigfox tables' AS section,
       'POST_PHASE_1' AS phase,
       e.tblname AS table_name,
       COALESCE(has_table_privilege(current_user, bf.oid, 'SELECT')::text, 'NOT_YET_APPLICABLE') AS select_by_current_user,
       COALESCE(bf.relrowsecurity, FALSE) AS relrowsecurity,
       CASE
         WHEN bf.oid IS NULL THEN
           CASE WHEN (SELECT n FROM present_count) = 0 THEN 'NOT YET APPLICABLE (Phase 1 not applied)'
                ELSE 'FAIL (Phase 1 partially applied: BIGFOX table missing while another BIGFOX table exists)' END
         WHEN bf.relrowsecurity THEN 'PASS'
         ELSE 'FAIL (RLS must be enabled for client reads)' END AS verdict
FROM expected e
LEFT JOIN bf ON bf.relname = e.tblname;

-- S10.4 (PRE_PHASE_1) public.users SELECT privilege and the users_select_all RLS
--      assumption.
SELECT 'S10 public.users' AS section,
       'PRE_PHASE_1' AS phase,
       to_regclass('public.users') IS NOT NULL AS users_exist,
       has_table_privilege(current_user, 'public.users', 'SELECT') AS users_select,
       EXISTS (SELECT 1 FROM pg_policies pp
               WHERE pp.schemaname = 'public' AND pp.tablename = 'users'
                 AND pp.policyname = 'users_select_all' AND pp.qual IS NOT NULL) AS users_select_all_ok,
       CASE WHEN to_regclass('public.users') IS NULL THEN 'UNKNOWN (public.users not found)'
            WHEN has_table_privilege(current_user, 'public.users', 'SELECT')
                 AND EXISTS (SELECT 1 FROM pg_policies pp
                             WHERE pp.schemaname = 'public' AND pp.tablename = 'users'
                               AND pp.policyname = 'users_select_all' AND pp.qual IS NOT NULL)
              THEN 'PASS'
            ELSE 'FAIL (missing SELECT privilege or missing users_select_all policy)' END AS verdict;

-- S10.5 (POST_PHASE_1) bucket private configuration; NOT YET APPLICABLE only when
--      no Phase-1 artifact is present, FAIL when Phase 1 is partially applied.
WITH expected(bucket_id) AS (VALUES ('bigfox-sales-orders')),
bb AS (
  SELECT b.id, b."public" AS is_public, b.file_size_limit AS size_limit, b.allowed_mime_types AS mimes
  FROM storage.buckets b
  WHERE b.id = 'bigfox-sales-orders'
),
phase1_any AS (
  SELECT (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname IN ('bigfox_so_user_can_access_branch', 'bigfox_so_safe_uuid', 'bigfox_so_user_can_view_documents')) AS helper_cnt,
         (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN ('bigfox_sales_orders', 'bigfox_sales_order_lines', 'bigfox_sales_order_documents', 'bigfox_sales_order_invoice_links', 'bigfox_sales_order_audit_events')) AS table_cnt,
         (SELECT count(*) FROM storage.buckets WHERE id = 'bigfox-sales-orders') AS bucket_cnt
)
SELECT 'S10 bucket' AS section,
       'POST_PHASE_1' AS phase,
       e.bucket_id AS bucket_id,
       b.is_public AS is_public,
       b.size_limit AS size_limit,
       b.mimes AS mimes,
       CASE WHEN b.id IS NULL THEN
         CASE WHEN (SELECT helper_cnt FROM phase1_any) + (SELECT table_cnt FROM phase1_any) + (SELECT bucket_cnt FROM phase1_any) = 0
              THEN 'NOT YET APPLICABLE (Phase 1 not applied)'
              ELSE 'FAIL (Phase 1 partially applied: bucket missing while Phase-1 artifacts exist)' END
       WHEN b.is_public IS DISTINCT FROM false THEN 'FAIL (bucket must be private)'
       WHEN b.size_limit IS DISTINCT FROM 26214400 THEN 'FAIL (bucket file_size_limit mismatch)'
       WHEN b.mimes IS NULL OR NOT (b.mimes <@ ARRAY['application/pdf']::TEXT[]) THEN 'FAIL (bucket MIME restriction)'
       ELSE 'PASS' END AS verdict
FROM expected e
LEFT JOIN bb b ON b.id = e.bucket_id;

-- S10.6 (PRE_PHASE_2) conservative explicit allowlist comparison against the
--       10-policy SELECT/INSERT/ALL allowlist, with missing-expected detection,
--       unknown/additional detection, duplicate handling and NULL-safe
--       normalized expression comparison. Fails closed.
WITH allowlist(policy_name, cmd, roles, qual, with_check) AS (
  VALUES
    ('Avatar images publicly readable', 'r', '{public}',   $$bucket_id = 'avatars'$$, NULL),
    ('Users upload own avatar',          'a', '{authenticated}', NULL, $$bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid::text$$),
    ('Allow authenticated upload',      'a', '{authenticated}', NULL, $$bucket_id = 'qc-photos'$$),
    ('Allow public read',                'r', '{public}',   $$bucket_id = 'qc-photos'$$, NULL),
    ('Authenticated upload proforma',   'a', '{authenticated}', NULL, $$bucket_id = 'proforma-invoices'$$),
    ('Authenticated read proforma',     'r', '{authenticated}', $$bucket_id = 'proforma-invoices'$$, NULL),
    ('Accounts can upload supplier invoices', 'a', '{authenticated}', NULL, $$bucket_id = 'supplier-invoices'$$),
    ('Authenticated can read supplier invoices', 'r', '{authenticated}', $$bucket_id = 'supplier-invoices'$$, NULL),
    ('incoming_po_storage_insert',      'a', '{authenticated}', NULL, $$bucket_id = 'incoming-production-orders' AND public.user_can_access_incoming_po_branch(public.safe_uuid((storage.foldername(name))[1])) AND ((public.get_current_user_role() IN ('manager', 'user') AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name)) OR (public.get_current_user_role() = 'accounts' AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d JOIN public.incoming_production_orders o ON o.id = d.order_id WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name AND o.status = 'confirmed')))$$),
    ('incoming_po_storage_select',      'r', '{authenticated}', $$bucket_id = 'incoming-production-orders' AND public.user_can_access_incoming_po_branch(public.safe_uuid((storage.foldername(name))[1])) AND ((public.get_current_user_role() IN ('manager', 'user') AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name)) OR (public.get_current_user_role() = 'accounts' AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d JOIN public.incoming_production_orders o ON o.id = d.order_id WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name AND o.status = 'confirmed')))$$, NULL)
),
live AS (
  SELECT p.policyname AS policy_name, lower(p.cmd) AS cmd, p.roles AS roles,
         p.qual AS qual,
         p.with_check AS with_check
  FROM pg_policies p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
    AND upper(p.permissive) = 'PERMISSIVE' AND (lower(p.cmd) = 'r' OR lower(p.cmd) = 'a' OR lower(p.cmd) = '*')
),
dup AS (
  SELECT policy_name, cmd
  FROM live
  GROUP BY policy_name, cmd
  HAVING count(*) > 1
),
marked AS (
  SELECT l.policy_name AS policy_name,
         l.cmd AS cmd,
         l.roles AS roles,
         l.qual AS qual,
         l.with_check AS with_check,
         a.policy_name AS allow_name,
         a.roles AS allow_roles,
         a.qual AS allow_qual,
         a.with_check AS allow_with_check,
         regexp_replace(lower(COALESCE(l.roles, '')), '\s+', '', 'g') AS roles_norm,
         regexp_replace(lower(COALESCE(a.roles, '')), '\s+', '', 'g') AS allowlist_roles_norm,
         d.policy_name AS dup_name
  FROM live l
  LEFT JOIN allowlist a ON a.policy_name = l.policy_name AND lower(a.cmd) = lower(l.cmd)
  LEFT JOIN dup d ON d.policy_name = l.policy_name AND d.cmd = l.cmd
),
missing AS (
  SELECT e.policy_name AS policy_name, e.cmd AS cmd, e.roles AS roles, e.qual AS qual, e.with_check AS with_check
  FROM (SELECT DISTINCT policy_name, cmd, roles, qual, with_check FROM allowlist) e
  WHERE NOT EXISTS (SELECT 1 FROM live l WHERE l.policy_name = e.policy_name AND lower(l.cmd) = lower(e.cmd))
)
SELECT 'S10 broad policies' AS section,
       'PRE_PHASE_2' AS phase,
       m.policy_name AS policy_name,
       m.cmd AS command,
       COALESCE(m.roles, '') AS roles,
       COALESCE(m.qual, '') AS qual,
       COALESCE(m.with_check, '') AS with_check,
       CASE
         WHEN m.allow_name IS NULL THEN 'FAIL (unknown or additional permissive SELECT/INSERT policy on storage.objects)'
         WHEN m.dup_name IS NOT NULL THEN 'FAIL (duplicate policy definition)'
         WHEN m.cmd = 'r' AND regexp_replace(m.qual, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(m.allow_qual, '\s+', ' ', 'g') THEN 'FAIL (policy USING expression drift)'
         WHEN m.cmd = 'a' AND regexp_replace(m.with_check, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(m.allow_with_check, '\s+', ' ', 'g') THEN 'FAIL (policy WITH CHECK expression drift)'
         WHEN m.cmd = '*' AND (regexp_replace(m.qual, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(m.allow_qual, '\s+', ' ', 'g') OR regexp_replace(m.with_check, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(m.allow_with_check, '\s+', ' ', 'g')) THEN 'FAIL (policy expression drift)'
         WHEN m.roles_norm IS DISTINCT FROM m.allowlist_roles_norm THEN 'FAIL (policy role mismatch)'
         ELSE 'PASS (allowlisted bucket-scoped policy)' END AS verdict
FROM marked m
UNION ALL
SELECT 'S10 broad policies' AS section,
       'PRE_PHASE_2' AS phase,
       e.policy_name AS policy_name,
       e.cmd AS command,
       e.roles AS roles,
       e.qual AS qual,
       e.with_check AS with_check,
       'FAIL (missing expected permissive SELECT/INSERT policy on storage.objects)' AS verdict
FROM missing e;
-- S10.6b (PRE_PHASE_2) baseline-presence and definition-drift check for the six
--       known UPDATE/DELETE storage.objects policies (outside the deep
--       permissive SELECT/INSERT predicate audit). Fails closed.
WITH ud_allowlist(policy_name, cmd, roles, qual) AS (
  VALUES
    ('Users update own avatar',   'w', '{authenticated}', $$bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid::text$$),
    ('Users delete own avatar',   'd', '{authenticated}', $$bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid::text$$),
    ('Authenticated update proforma', 'w', '{authenticated}', $$bucket_id = 'proforma-invoices'$$),
    ('Authenticated delete proforma', 'd', '{authenticated}', $$bucket_id = 'proforma-invoices'$$),
    ('Accounts can update supplier invoices', 'w', '{authenticated}', $$bucket_id = 'supplier-invoices'$$),
    ('Accounts can delete supplier invoices', 'd', '{authenticated}', $$bucket_id = 'supplier-invoices'$$)
),
ud_live AS (
  SELECT p.policyname AS policy_name, lower(p.cmd) AS cmd, p.roles AS roles,
         p.qual AS qual
  FROM pg_policies p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
    AND upper(p.permissive) = 'PERMISSIVE' AND (lower(p.cmd) = 'w' OR lower(p.cmd) = 'd')
),
ud_dup AS (
  SELECT policy_name, cmd FROM ud_live GROUP BY policy_name, cmd HAVING count(*) > 1
),
ud_marked AS (
  SELECT l.policy_name AS policy_name,
         l.cmd AS cmd,
         l.roles AS roles,
         l.qual AS qual,
         a.policy_name AS allow_name,
         regexp_replace(lower(COALESCE(l.roles, '')), '\s+', '', 'g') AS roles_norm,
         regexp_replace(lower(COALESCE(a.roles, '')), '\s+', '', 'g') AS allowlist_roles_norm,
         regexp_replace(l.qual, '\s+', ' ', 'g') AS qual_norm,
         regexp_replace(a.qual, '\s+', ' ', 'g') AS allowlist_qual_norm,
         d.policy_name AS dup_name
  FROM ud_live l
  LEFT JOIN ud_allowlist a ON a.policy_name = l.policy_name AND lower(a.cmd) = lower(l.cmd)
  LEFT JOIN ud_dup d ON d.policy_name = l.policy_name AND d.cmd = l.cmd
),
ud_missing AS (
  SELECT e.policy_name AS policy_name, e.cmd AS cmd
  FROM (SELECT DISTINCT policy_name, cmd FROM ud_allowlist) e
  WHERE NOT EXISTS (SELECT 1 FROM ud_live l WHERE l.policy_name = e.policy_name AND lower(l.cmd) = lower(e.cmd))
)
SELECT 'S10 update_delete policies' AS section,
       'PRE_PHASE_2' AS phase,
       m.policy_name AS policy_name,
       m.cmd AS command,
       COALESCE(m.roles, '') AS roles,
       COALESCE(m.qual, '') AS qual,
       CASE
         WHEN m.allow_name IS NULL THEN 'FAIL (unknown or additional permissive UPDATE/DELETE policy on storage.objects)'
         WHEN m.dup_name IS NOT NULL THEN 'FAIL (duplicate policy definition)'
         WHEN m.roles_norm IS DISTINCT FROM m.allowlist_roles_norm THEN 'FAIL (policy role mismatch)'
         WHEN m.qual_norm IS DISTINCT FROM m.allowlist_qual_norm THEN 'FAIL (policy expression drift)'
         ELSE 'PASS (allowlisted UPDATE/DELETE policy)' END AS verdict
FROM ud_marked m
UNION ALL
SELECT 'S10 update_delete policies' AS section,
       'PRE_PHASE_2' AS phase,
       e.policy_name AS policy_name,
       e.cmd AS command,
       '' AS roles,
       '' AS qual,
       'FAIL (missing expected UPDATE/DELETE storage policy on storage.objects)' AS verdict
FROM ud_missing e;

-- S10.7 (PRE_PHASE_2) pre-existing BIGFOX storage policies must be absent.
SELECT 'S10 existing bfso policies' AS section,
       'PRE_PHASE_2' AS phase,
       COALESCE((SELECT count(*) FROM pg_policies p
                  WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                    AND p.policyname LIKE 'bfso_storage_%'), 0) AS observed,
       '0' AS required,
       CASE WHEN COALESCE((SELECT count(*) FROM pg_policies p
                             WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                               AND p.policyname LIKE 'bfso_storage_%'), 0) = 0
            THEN 'PASS' ELSE 'FAIL (Phase 2 policy should not pre-exist)' END AS verdict;

-- S10.8 phase-aware consolidated summary (FIX 3: NOT YET APPLICABLE is never
--       counted as PASS/FAIL; REVIEW_REQUIRED cannot be summarized as PASS).
WITH
pso AS (
  SELECT to_regclass('storage.objects') IS NOT NULL AS exists_,
         has_table_privilege('postgres', 'storage.objects', 'SELECT') AS postgres_can_select
),
expected(fn, want_args, want_result, want_secdef, want_auth_exec) AS (
  VALUES ('bigfox_so_user_can_access_branch', 'p_branch_id uuid', 'boolean', TRUE, TRUE),
         ('bigfox_so_safe_uuid', 'p_value text', 'uuid', FALSE, TRUE),
         ('bigfox_so_user_can_view_documents', 'p_branch_id uuid', 'boolean', TRUE, TRUE)
),
got AS (
  SELECT p.proname AS fn,
         count(*) AS overloads,
         string_agg(DISTINCT pg_get_function_identity_arguments(p.oid), ' | ') AS identities,
         string_agg(DISTINCT pg_get_function_result(p.oid), ' | ') AS results,
         string_agg(DISTINCT prosecdef::text, ' | ') AS secdefs,
         string_agg(DISTINCT COALESCE(array_to_string(proconfig, ','), 'NULL'), ' | ') AS settings,
         string_agg(DISTINCT has_function_privilege('authenticated', p.oid, 'EXECUTE')::text, ' | ') AS auth_exec
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('bigfox_so_user_can_access_branch', 'bigfox_so_safe_uuid', 'bigfox_so_user_can_view_documents')
  GROUP BY p.proname
),
hvd AS (SELECT (g.overloads = 1 AND g.results = 'boolean' AND g.secdefs = 'true' AND g.settings = 'search_path=public' AND g.auth_exec = 'true') AS ok
        FROM got g WHERE g.fn = 'bigfox_so_user_can_view_documents'),
hab AS (SELECT (g.overloads = 1 AND g.results = 'boolean' AND g.secdefs = 'true' AND g.settings = 'search_path=public' AND g.auth_exec = 'true') AS ok
        FROM got g WHERE g.fn = 'bigfox_so_user_can_access_branch'),
hsv AS (SELECT (g.overloads = 1 AND g.results = 'uuid' AND g.secdefs = 'false' AND g.settings = 'search_path=public' AND g.auth_exec = 'true') AS ok
        FROM got g WHERE g.fn = 'bigfox_so_safe_uuid'),
u AS (
  SELECT to_regclass('public.users') IS NOT NULL AS users_exist,
         has_table_privilege(current_user, 'public.users', 'SELECT') AS users_select,
         EXISTS (SELECT 1 FROM pg_policies pp
                 WHERE pp.schemaname = 'public' AND pp.tablename = 'users'
                   AND pp.policyname = 'users_select_all' AND pp.qual IS NOT NULL) AS users_rls_ok
),
bb AS (
  SELECT b.id, b."public" AS is_public, b.file_size_limit AS size_limit, b.allowed_mime_types AS mimes
  FROM storage.buckets b
  WHERE b.id = 'bigfox-sales-orders'
),
blo AS (
  SELECT p.policyname, p.cmd, COALESCE(p.qual, '') AS qual,
         COALESCE(p.with_check, '') AS with_check
  FROM pg_policies p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
),
broad AS (
  SELECT count(*) AS n
  FROM blo
  WHERE (lower(blo.cmd) = 'r' AND COALESCE(blo.qual, '') = '')
     OR (lower(blo.cmd) = 'a' AND COALESCE(blo.with_check, '') = '')
     OR (lower(blo.cmd) = '*' AND (COALESCE(blo.qual, '') = '' OR COALESCE(blo.with_check, '') = ''))
),
bfso AS (
  SELECT count(*) AS n
  FROM pg_policies p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
    AND p.policyname LIKE 'bfso_storage_%'
),
al(policy_name, cmd, roles, qual, with_check) AS (
  VALUES
    ('Avatar images publicly readable', 'r', '{public}',   $$bucket_id = 'avatars'$$, NULL),
    ('Users upload own avatar',          'a', '{authenticated}', NULL, $$bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid::text$$),
    ('Allow authenticated upload',      'a', '{authenticated}', NULL, $$bucket_id = 'qc-photos'$$),
    ('Allow public read',                'r', '{public}',   $$bucket_id = 'qc-photos'$$, NULL),
    ('Authenticated upload proforma',   'a', '{authenticated}', NULL, $$bucket_id = 'proforma-invoices'$$),
    ('Authenticated read proforma',     'r', '{authenticated}', $$bucket_id = 'proforma-invoices'$$, NULL),
    ('Accounts can upload supplier invoices', 'a', '{authenticated}', NULL, $$bucket_id = 'supplier-invoices'$$),
    ('Authenticated can read supplier invoices', 'r', '{authenticated}', $$bucket_id = 'supplier-invoices'$$, NULL),
    ('incoming_po_storage_insert',      'a', '{authenticated}', NULL, $$bucket_id = 'incoming-production-orders' AND public.user_can_access_incoming_po_branch(public.safe_uuid((storage.foldername(name))[1])) AND ((public.get_current_user_role() IN ('manager', 'user') AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name)) OR (public.get_current_user_role() = 'accounts' AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d JOIN public.incoming_production_orders o ON o.id = d.order_id WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name AND o.status = 'confirmed')))$$),
    ('incoming_po_storage_select',      'r', '{authenticated}', $$bucket_id = 'incoming-production-orders' AND public.user_can_access_incoming_po_branch(public.safe_uuid((storage.foldername(name))[1])) AND ((public.get_current_user_role() IN ('manager', 'user') AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name)) OR (public.get_current_user_role() = 'accounts' AND EXISTS (SELECT 1 FROM public.incoming_production_order_documents d JOIN public.incoming_production_orders o ON o.id = d.order_id WHERE d.storage_bucket = 'incoming-production-orders' AND d.storage_path = storage.objects.name AND o.status = 'confirmed')))$$, NULL)
),
allive AS (
  SELECT p.policyname AS policy_name, lower(p.cmd) AS cmd, p.roles AS roles,
         p.qual AS qual,
         p.with_check AS with_check
  FROM pg_policies p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
    AND upper(p.permissive) = 'PERMISSIVE' AND (lower(p.cmd) = 'r' OR lower(p.cmd) = 'a' OR lower(p.cmd) = '*')
),
amarmarked AS (
  SELECT l.policy_name AS policy_name, l.cmd AS cmd, l.roles AS roles, l.qual AS qual, l.with_check AS with_check,
         a.policy_name AS allow_name, regexp_replace(lower(COALESCE(l.roles, '')), '\s+', '', 'g') AS roles_norm,
         regexp_replace(lower(COALESCE(a.roles, '')), '\s+', '', 'g') AS allowlist_roles_norm,
         regexp_replace(l.qual, '\s+', ' ', 'g') AS qual_norm,
         regexp_replace(a.qual, '\s+', ' ', 'g') AS allowlist_qual_norm,
         regexp_replace(l.with_check, '\s+', ' ', 'g') AS with_check_norm,
         regexp_replace(a.with_check, '\s+', ' ', 'g') AS allowlist_with_check_norm,
         d.policy_name AS dup_name,
         CASE
           WHEN a.policy_name IS NULL THEN 'FAIL (unknown or additional permissive SELECT/INSERT policy on storage.objects)'
           WHEN d.policy_name IS NOT NULL THEN 'FAIL (duplicate policy definition)'
           WHEN l.cmd = 'r' AND regexp_replace(l.qual, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(a.qual, '\s+', ' ', 'g') THEN 'FAIL (policy USING expression drift)'
           WHEN l.cmd = 'a' AND regexp_replace(l.with_check, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(a.with_check, '\s+', ' ', 'g') THEN 'FAIL (policy WITH CHECK expression drift)'
           WHEN l.cmd = '*' AND (regexp_replace(l.qual, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(a.qual, '\s+', ' ', 'g') OR regexp_replace(l.with_check, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(a.with_check, '\s+', ' ', 'g')) THEN 'FAIL (policy expression drift)'
           WHEN regexp_replace(lower(COALESCE(l.roles, '')), '\s+', '', 'g') IS DISTINCT FROM regexp_replace(lower(COALESCE(a.roles, '')), '\s+', '', 'g') THEN 'FAIL (policy role mismatch)'
           ELSE 'PASS (allowlisted bucket-scoped policy)' END AS verdict
  FROM allive l
  LEFT JOIN al a ON a.policy_name = l.policy_name AND lower(a.cmd) = lower(l.cmd)
  LEFT JOIN (SELECT policy_name, cmd FROM allive GROUP BY policy_name, cmd HAVING count(*) > 1) dd ON dd.policy_name = l.policy_name AND dd.cmd = l.cmd
),
amissing AS (
  SELECT e.policy_name AS policy_name, e.cmd AS cmd
  FROM (SELECT DISTINCT policy_name, cmd FROM al) e
  WHERE NOT EXISTS (SELECT 1 FROM allive l WHERE l.policy_name = e.policy_name AND lower(l.cmd) = lower(e.cmd))
),
ud_allowlist(policy_name, cmd, roles, qual) AS (
  VALUES
    ('Users update own avatar',   'w', '{authenticated}', $$bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid::text$$),
    ('Users delete own avatar',   'd', '{authenticated}', $$bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid::text$$),
    ('Authenticated update proforma', 'w', '{authenticated}', $$bucket_id = 'proforma-invoices'$$),
    ('Authenticated delete proforma', 'd', '{authenticated}', $$bucket_id = 'proforma-invoices'$$),
    ('Accounts can update supplier invoices', 'w', '{authenticated}', $$bucket_id = 'supplier-invoices'$$),
    ('Accounts can delete supplier invoices', 'd', '{authenticated}', $$bucket_id = 'supplier-invoices'$$)
),
ud_live AS (
  SELECT p.policyname AS policy_name, lower(p.cmd) AS cmd, p.roles AS roles, p.qual AS qual
  FROM pg_policies p
  WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND upper(p.permissive) = 'PERMISSIVE' AND (lower(p.cmd) = 'w' OR lower(p.cmd) = 'd')
),
ud_dup AS (
  SELECT policy_name, cmd FROM ud_live GROUP BY policy_name, cmd HAVING count(*) > 1
),
ud_marked AS (
  SELECT l.policy_name AS policy_name, l.cmd AS cmd, l.roles AS roles, l.qual AS qual,
         a.policy_name AS allow_name,
         regexp_replace(lower(COALESCE(l.roles, '')), '\s+', '', 'g') AS roles_norm,
         regexp_replace(lower(COALESCE(a.roles, '')), '\s+', '', 'g') AS allowlist_roles_norm,
         regexp_replace(l.qual, '\s+', ' ', 'g') AS qual_norm,
         regexp_replace(a.qual, '\s+', ' ', 'g') AS allowlist_qual_norm,
         d.policy_name AS dup_name,
         CASE
           WHEN a.policy_name IS NULL THEN 'FAIL (unknown or additional permissive UPDATE/DELETE policy on storage.objects)'
           WHEN d.policy_name IS NOT NULL THEN 'FAIL (duplicate policy definition)'
           WHEN regexp_replace(lower(COALESCE(l.roles, '')), '\s+', '', 'g') IS DISTINCT FROM regexp_replace(lower(COALESCE(a.roles, '')), '\s+', '', 'g') THEN 'FAIL (policy role mismatch)'
           WHEN regexp_replace(l.qual, '\s+', ' ', 'g') IS DISTINCT FROM regexp_replace(a.qual, '\s+', ' ', 'g') THEN 'FAIL (policy expression drift)'
           ELSE 'PASS (allowlisted UPDATE/DELETE policy)' END AS verdict
  FROM ud_live l
  LEFT JOIN ud_allowlist a ON a.policy_name = l.policy_name AND lower(a.cmd) = lower(l.cmd)
  LEFT JOIN ud_dup d ON d.policy_name = l.policy_name AND d.cmd = l.cmd
),
ud_missing AS (
  SELECT e.policy_name AS policy_name, e.cmd AS cmd
  FROM (SELECT DISTINCT policy_name, cmd FROM ud_allowlist) e
  WHERE NOT EXISTS (SELECT 1 FROM ud_live l WHERE l.policy_name = e.policy_name AND lower(l.cmd) = lower(e.cmd))
)
SELECT 'S10 SUMMARY' AS section,
       'G20 postgres SELECT on storage.objects' AS gate,
       'POST_PHASE_1' AS phase,
       COALESCE(pso.postgres_can_select, FALSE)::text AS observed,
       'true' AS required,
       CASE WHEN NOT pso.exists_ THEN 'UNKNOWN (storage.objects not found)'
            WHEN pso.postgres_can_select THEN 'PASS' ELSE 'FAIL' END AS verdict
FROM pso
UNION ALL
SELECT 'S10 SUMMARY', 'G21 helper bigfox_so_user_can_view_documents', 'POST_PHASE_1', COALESCE((SELECT ok FROM hvd), FALSE)::text, 'true', CASE WHEN NOT EXISTS (SELECT 1 FROM got WHERE fn = 'bigfox_so_user_can_view_documents') THEN 'NOT YET APPLICABLE (Phase 1 not applied)' WHEN (SELECT ok FROM hvd) THEN 'PASS' ELSE 'FAIL (helper contract mismatch)' END
UNION ALL
SELECT 'S10 SUMMARY', 'G22 helper bigfox_so_user_can_access_branch', 'POST_PHASE_1', COALESCE((SELECT ok FROM hab), FALSE)::text, 'true', CASE WHEN NOT EXISTS (SELECT 1 FROM got WHERE fn = 'bigfox_so_user_can_access_branch') THEN 'NOT YET APPLICABLE (Phase 1 not applied)' WHEN (SELECT ok FROM hab) THEN 'PASS' ELSE 'FAIL (helper contract mismatch)' END
UNION ALL
SELECT 'S10 SUMMARY', 'G23 helper bigfox_so_safe_uuid', 'POST_PHASE_1', COALESCE((SELECT ok FROM hsv), FALSE)::text, 'true', CASE WHEN NOT EXISTS (SELECT 1 FROM got WHERE fn = 'bigfox_so_safe_uuid') THEN 'NOT YET APPLICABLE (Phase 1 not applied)' WHEN (SELECT ok FROM hsv) THEN 'PASS' ELSE 'FAIL (helper contract mismatch)' END
UNION ALL
SELECT 'S10 SUMMARY', 'G24 public.users SELECT + users_select_all RLS', 'PRE_PHASE_1', CASE WHEN NOT (SELECT users_exist FROM u) THEN 'NOT_FOUND' WHEN (SELECT users_select FROM u) AND (SELECT users_rls_ok FROM u) THEN 'true' ELSE 'false' END, 'true', CASE WHEN NOT (SELECT users_exist FROM u) THEN 'UNKNOWN (public.users not found)' WHEN (SELECT users_select FROM u) AND (SELECT users_rls_ok FROM u) THEN 'PASS' ELSE 'FAIL (missing SELECT privilege or missing users_select_all policy)' END
UNION ALL
SELECT 'S10 SUMMARY', 'G25 bucket bigfox-sales-orders privacy', 'POST_PHASE_1', COALESCE((SELECT (b.is_public AND b.size_limit = 26214400 AND b.mimes <@ ARRAY['application/pdf']::TEXT[]) FROM bb b), FALSE)::text, 'true', CASE WHEN NOT EXISTS (SELECT 1 FROM bb) THEN 'NOT YET APPLICABLE (Phase 1 not applied)' WHEN (SELECT (b.is_public AND b.size_limit = 26214400 AND b.mimes <@ ARRAY['application/pdf']::TEXT[]) FROM bb b) THEN 'PASS' ELSE 'FAIL (bucket must be private with PDF-only MIME)' END
UNION ALL
SELECT 'S10 SUMMARY' AS section, 'G26 storage.objects permissive policy allowlist audit (S10.6)' AS gate, 'PRE_PHASE_2' AS phase, (SELECT count(*) FROM al)::text AS observed, (SELECT count(*) FROM al)::text AS required, CASE WHEN (SELECT count(*) FROM amarmarked WHERE verdict <> 'PASS (allowlisted bucket-scoped policy)') = 0 AND NOT EXISTS (SELECT 1 FROM amissing) THEN 'PASS (permissive policy allowlist audit clean)' ELSE 'FAIL (permissive policy allowlist audit failed)' END AS verdict
FROM (SELECT 1) AS x
UNION ALL
SELECT 'S10 SUMMARY' AS section, 'G29 storage.objects UPDATE/DELETE baseline policy check (S10.6b)' AS gate, 'PRE_PHASE_2' AS phase, (SELECT count(*) FROM ud_allowlist)::text AS observed, (SELECT count(*) FROM ud_allowlist)::text AS required, CASE WHEN (SELECT count(*) FROM ud_marked WHERE verdict <> 'PASS (allowlisted UPDATE/DELETE policy)') = 0 AND NOT EXISTS (SELECT 1 FROM ud_missing) THEN 'PASS (UPDATE/DELETE baseline policy check clean)' ELSE 'FAIL (UPDATE/DELETE baseline policy check failed)' END AS verdict
FROM (SELECT 1) AS x
UNION ALL
SELECT 'S10 SUMMARY', 'G27 pre-existing bfso_storage policies', 'PRE_PHASE_2', COALESCE((SELECT n FROM bfso), 0)::text, '0', CASE WHEN COALESCE((SELECT n FROM bfso), 0) = 0 THEN 'PASS' ELSE 'FAIL (Phase 2 policy should not pre-exist)' END;
