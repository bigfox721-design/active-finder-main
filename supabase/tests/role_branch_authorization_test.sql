-- ============================================================================
-- pgTAP regression tests: Task 1 — Secure Role and Branch Authorization
-- Run with:  npx supabase test db   (from the project root; requires local stack)
-- Verifies migration 20261014000001_secure_role_branch_authorization.sql
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = extensions, public, pg_temp;

BEGIN;
SELECT plan(21);

-- ---------------------------------------------------------------------------
-- Fixtures (as superuser / postgres; all fixture writes have auth.uid() NULL,
-- which the new trigger explicitly allows)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_branch1 CONSTANT UUID := '11111111-1111-1111-1111-111111111111';
  v_branch2 CONSTANT UUID := '22222222-2222-2222-2222-222222222222';
BEGIN
  INSERT INTO public.branches (id, name)
  VALUES (v_branch1, 'Branch One'), (v_branch2, 'Branch Two')
  ON CONFLICT (id) DO NOTHING;
END $$;

-- auth.users rows (fires the real signup trigger handle_new_user, which
-- auto-creates each public.users row with role 'user')
INSERT INTO auth.users (id, email, encrypted_password) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'alice@test.local', crypt('password123', gen_salt('bf'))),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bob@test.local', crypt('password123', gen_salt('bf'))),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'carol@test.local', crypt('password123', gen_salt('bf'))),
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'dave@test.local', crypt('password123', gen_salt('bf'))),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'erin@test.local', crypt('password123', gen_salt('bf')))
ON CONFLICT (id) DO NOTHING;

-- Manager configures roles/branches as superuser (legitimate post-signup setup)
UPDATE public.users SET role = 'manager', branch_id = '11111111-1111-1111-1111-111111111111'
  WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
UPDATE public.users SET branch_id = '11111111-1111-1111-1111-111111111111'
  WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
UPDATE public.users SET branch_id = '22222222-2222-2222-2222-222222222222'
  WHERE id = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
-- Dave and Erin are authenticated users with no public.users row
-- (dave for the self-provision test, erin for the service-role create-user path)
DELETE FROM public.users
 WHERE id IN ('dddddddd-dddd-dddd-dddd-dddddddddddd',
              'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');

-- Branch-2 data for the branch-isolation assertions
INSERT INTO public.products (id, branch_id, name)
VALUES ('33333333-3333-3333-3333-333333333333',
        '22222222-2222-2222-2222-222222222222', 'Test Product X')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.production_entries (
  id, branch_id, product_id, entry_date, target_qty, completed_qty
) VALUES (
  '44444444-4444-4444-4444-444444444444',
  '22222222-2222-2222-2222-222222222222',
  '33333333-3333-3333-3333-333333333333',
  CURRENT_DATE, 10, 5
) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.notifications (id, branch_id, type, title, is_read)
VALUES ('55555555-5555-5555-5555-555555555555',
        '22222222-2222-2222-2222-222222222222', 'test', 'Branch two note', false)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1-3. Sanity: fixtures landed as intended
-- ---------------------------------------------------------------------------
SELECT ok(
  (SELECT role = 'manager' FROM public.users
    WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'fixture: alice is the manager') AS test_no_1;

SELECT ok(
  (SELECT role = 'user' AND branch_id = '11111111-1111-1111-1111-111111111111'
     FROM public.users
    WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  'fixture: bob is a user on branch one') AS test_no_2;

SELECT is(
  (SELECT count(*)::int FROM public.users
    WHERE id = 'dddddddd-dddd-dddd-dddd-dddddddddddd'),
  0,
  'fixture: dave has no public.users row') AS test_no_3;

-- ---------------------------------------------------------------------------
-- 4-5. C1: bob cannot self-escalate via direct UPDATE of users
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

SELECT throws_ok(
  $$ UPDATE public.users SET role = 'manager'
      WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' $$,
  'P0001',
  'Only managers can change role or branch assignment',
  'C1: bob cannot promote himself to manager (trigger)'
) AS test_no_4;

SELECT throws_ok(
  $$ UPDATE public.users SET branch_id = '22222222-2222-2222-2222-222222222222'
      WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' $$,
  'P0001',
  'Only managers can change role or branch assignment',
  'C2: bob cannot reassign his own branch (trigger)'
) AS test_no_5;

RESET ROLE;

SELECT is(
  (SELECT role FROM public.users
    WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  'user',
  'C1: bob is still role user after the blocked UPDATE') AS test_no_6;

-- ---------------------------------------------------------------------------
-- 7. C1: bob cannot touch another user through RLS (0 rows, no error)
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp._rls_updated_count(target_id UUID, new_role TEXT)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
  n INT;
BEGIN
  UPDATE public.users SET role = new_role WHERE id = target_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

CREATE FUNCTION pg_temp._rls_updated_name_count(target_id UUID, new_name TEXT)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
  n INT;
BEGIN
  UPDATE public.users SET name = new_name WHERE id = target_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

SELECT is(
  (SELECT pg_temp._rls_updated_count(
      'cccccccc-cccc-cccc-cccc-cccccccccccc', 'manager')),
  0,
  'C1: bob cannot update another user (RLS blocks, 0 rows)') AS test_no_7;

RESET ROLE;

SELECT is(
  (SELECT role FROM public.users
    WHERE id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'),
  'user',
  'C1: carol remains role user after bob''s attempt') AS test_no_8;

-- ---------------------------------------------------------------------------
-- 9-10. C2: branch isolation still holds after the fix (bob is on branch1,
--       the fixture rows live on branch2)
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

SELECT is(
  (SELECT count(*)::int FROM public.production_entries),
  0,
  'C2: bob (branch1) cannot read branch2 production_entries') AS test_no_9;

SELECT throws_ok(
  $$ INSERT INTO public.notifications (id, branch_id, type, title)
     VALUES ('66666666-6666-6666-6666-666666666666',
             '22222222-2222-2222-2222-222222222222', 'test', 'cross branch') $$,
  '42501',
  NULL,
  'C2: bob (branch1) cannot insert a notification for branch2') AS test_no_10;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 11-12. C1: the manager-only RPCs reject non-managers (including self-promotion)
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

SELECT throws_ok(
  $$ SELECT public.update_user_role(
       'cccccccc-cccc-cccc-cccc-cccccccccccc', 'manager') $$,
  'P0001',
  'Only managers can update user roles',
  'C1: non-manager cannot promote another user via RPC') AS test_no_11;

SELECT throws_ok(
  $$ SELECT public.update_user_role(
       'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'manager') $$,
  'P0001',
  'Only managers can update user roles',
  'C1: non-manager cannot self-promote via RPC') AS test_no_12;

-- ---------------------------------------------------------------------------
-- 13. Self-provision INSERT path is blocked for privileged role
-- ---------------------------------------------------------------------------
SET LOCAL request.jwt.claims
  TO '{"sub":"dddddddd-dddd-dddd-dddd-dddddddddddd","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'dddddddd-dddd-dddd-dddd-dddddddddddd';

SELECT throws_ok(
  $$ INSERT INTO public.users (id, name, role, branch_id)
     VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Dave', 'manager', NULL) $$,
  'P0001',
  'Users may only self-provision as role ''user'' with no branch',
  'C1: self-provision INSERT cannot claim manager role') AS test_no_13;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 14. create-user edge path preserved: service role may insert a manager
-- ---------------------------------------------------------------------------
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims TO '{"role":"service_role"}';

SELECT lives_ok(
  $$ INSERT INTO public.users (id, name, email, role, branch_id)
     VALUES ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'Erin', 'erin@test.local',
             'manager', NULL) $$,
  'create-user edge path: service role may insert a manager') AS test_no_14;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 15-16. Legitimate manager flows still work
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

SELECT is(
  (SELECT (public.update_user_role(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'quality')) ->> 'success'),
  'true',
  'manager flow: update_user_role(bob, quality) succeeds') AS test_no_15;

SELECT is(
  (SELECT (public.update_user_branch(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      '22222222-2222-2222-2222-222222222222')) ->> 'success'),
  'true',
  'manager flow: update_user_branch(bob, branch2) succeeds') AS test_no_16;

RESET ROLE;

SELECT is(
  (SELECT role || ':' || branch_id::text FROM public.users
    WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  'quality:22222222-2222-2222-2222-222222222222',
  'manager flow: bob persisted with role quality on branch two') AS test_no_17;

-- ---------------------------------------------------------------------------
-- 18-19. RPC validation hardening
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

SELECT throws_ok(
  $$ SELECT public.update_user_role(
       'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'superadmin') $$,
  'P0001',
  'Invalid role: superadmin',
  'update_user_role rejects roles outside the allowed set') AS test_no_18;

SELECT throws_ok(
  $$ SELECT public.update_user_branch(
       'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
       '99999999-9999-9999-9999-999999999999') $$,
  'P0001',
  'Branch 99999999-9999-9999-9999-999999999999 does not exist',
  'update_user_branch rejects a nonexistent branch') AS test_no_19;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 20-21. Regression: legitimate non-privileged self-update and manager edit
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

SELECT is(
  (SELECT pg_temp._rls_updated_name_count(
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Bobby')),
  1,
  'regression: bob can still update his own display name') AS test_no_20;

RESET ROLE;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims
  TO '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","role":"authenticated"}';
SET LOCAL request.jwt.claim.sub
  TO 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

SELECT is(
  (SELECT pg_temp._rls_updated_name_count(
      'cccccccc-cccc-cccc-cccc-cccccccccccc', 'Carol C.')),
  1,
  'regression: manager can still edit another user directly') AS test_no_21;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Finish
-- ---------------------------------------------------------------------------
SELECT * FROM finish();
ROLLBACK;
