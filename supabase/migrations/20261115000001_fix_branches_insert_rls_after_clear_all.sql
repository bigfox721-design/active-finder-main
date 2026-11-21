-- RECTIFICATION: "new row violates row-level security policy for table branches"
-- AFTER USING "Clear All Data" (clear_all_data) and then adding a branch.
--
-- Background:
--   * clear_all_data() permanently DELETEs operational rows (including branches)
--     via a SECURITY DEFINER function, so the DELETE itself is not RLS-blocked.
--   * The subsequent branch INSERT is RLS-guarded by:
--       branches_insert_manager FOR INSERT TO authenticated
--         WITH CHECK (get_current_user_role() = 'manager');
--     where get_current_user_role() reads public.users via auth.uid().
--   * After the clear operation, the manager branch-insert can be rejected with:
--       "new row violates row-level security policy for table branches"
--     which surfaces as an RLS violation on INSERT INTO public.branches.
--
-- Rectification:
--   Recreate the user-role helper and replace the branches INSERT policy with a
--   robust EXISTS-based manager check so manager branch inserts are evaluated
--   correctly and do not fail with an RLS violation.

CREATE OR REPLACE FUNCTION public.get_current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.users WHERE id = auth.uid();
$$;

DROP POLICY IF EXISTS "branches_insert_manager" ON public.branches;

CREATE POLICY "branches_insert_manager" ON public.branches
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = auth.uid()
      AND u.role = 'manager'
  ));
