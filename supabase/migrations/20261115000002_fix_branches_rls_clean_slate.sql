-- RECTIFICATION (2): "new row violates row-level security policy for table branches"
-- AFTER USING "Clear All Data" (clear_all_data) and then adding a branch.
--
-- Background:
--   * clear_all_data() permanently DELETEs operational rows (including branches)
--     via a SECURITY DEFINER function, so the DELETE itself is not RLS-blocked.
--   * The branch INSERT is RLS-guarded by branches INSERT policies.
--   * The previous rectification replaced only the branches_insert_manager policy
--     with an inline EXISTS manager check; the error persisted afterwards.
--
-- Rectification (forward-only, new migration — no edits to existing migrations):
--   1. Recreate the get_current_user_role() helper.
--   2. Add a SECURITY DEFINER manager-check helper (immune to RLS on users).
--   3. Drop ALL existing policies on public.branches (clean slate).
--   4. Recreate the branch policy set:
--        - SELECT: authenticated -> all
--        - INSERT: authenticated -> manager only
--        - DELETE: authenticated -> manager only

CREATE OR REPLACE FUNCTION public.get_current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.users WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_manager()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = auth.uid()
      AND u.role = 'manager'
  );
$$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'branches'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.branches', r.policyname);
  END LOOP;
END
$$;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;

CREATE POLICY "branches_select_auth" ON public.branches
  FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "branches_insert_manager" ON public.branches
  FOR INSERT TO authenticated
  WITH CHECK (public.is_manager());

CREATE POLICY "branches_delete_manager" ON public.branches
  FOR DELETE TO authenticated
  USING (public.is_manager());
