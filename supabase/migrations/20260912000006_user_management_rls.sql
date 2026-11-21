-- User Management: Clean up users table RLS + add manager policies
--
-- Current state of users table policies (6 total, duplicates):
--   SELECT: "users read all names" (USING true), "users_select_all" (USING true)
--   INSERT: "users insert own" (CHECK auth.uid()=id), "users_insert_own" (CHECK auth.uid()=id)
--   UPDATE: "users update own" (USING auth.uid()=id), "users_update_own" (USING auth.uid()=id + role check)
--
-- This migration:
--   1. Drops all duplicate old policies
--   2. Creates clean set: own-row + manager-can-update-all

-- ============================================================
-- 1. Drop ALL existing policies on users table
-- ============================================================

DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'users'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.users', rec.policyname);
    RAISE NOTICE 'Dropped policy: %', rec.policyname;
  END LOOP;
END $$;

-- ============================================================
-- 2. Create clean policies
-- ============================================================

-- SELECT: all authenticated can read all users (needed for user lookup, name display)
CREATE POLICY "users_select_all" ON public.users
  FOR SELECT TO authenticated
  USING (true);

-- INSERT: users can only insert their own row (signup trigger handles this)
CREATE POLICY "users_insert_own" ON public.users
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = id);

-- UPDATE: users can update their own row
CREATE POLICY "users_update_own" ON public.users
  FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- UPDATE: managers can update ANY user's role and branch_id
CREATE POLICY "users_manager_update_all" ON public.users
  FOR UPDATE TO authenticated
  USING (get_current_user_role() = 'manager')
  WITH CHECK (get_current_user_role() = 'manager');
