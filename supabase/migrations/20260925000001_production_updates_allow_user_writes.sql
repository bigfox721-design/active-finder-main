-- Production Updates: allow the production 'user' role to add, edit and
-- delete update records too (previously manager-only writes).
-- Mirrors the production_entries write policies: role IN ('manager','user').
-- SELECT policy (managers see all branches, users their own branch) unchanged.

DROP POLICY IF EXISTS "production_updates_insert_manager" ON public.production_updates;
CREATE POLICY "production_updates_insert_manager_user"
  ON public.production_updates
  FOR INSERT TO authenticated
  WITH CHECK (get_current_user_role() IN ('manager', 'user'));

DROP POLICY IF EXISTS "production_updates_update_manager" ON public.production_updates;
CREATE POLICY "production_updates_update_manager_user"
  ON public.production_updates
  FOR UPDATE TO authenticated
  USING (get_current_user_role() IN ('manager', 'user'))
  WITH CHECK (get_current_user_role() IN ('manager', 'user'));

DROP POLICY IF EXISTS "production_updates_delete_manager" ON public.production_updates;
CREATE POLICY "production_updates_delete_manager_user"
  ON public.production_updates
  FOR DELETE TO authenticated
  USING (get_current_user_role() IN ('manager', 'user'));
