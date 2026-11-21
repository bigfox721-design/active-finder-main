-- Notifications RLS: branch-scoped policies (manager sees all branches)
-- Drop ALL old policies, including the unnamed permissive insert policy
DROP POLICY IF EXISTS "notifications_select_auth" ON public.notifications;
DROP POLICY IF EXISTS "notifications_insert_auth" ON public.notifications;
DROP POLICY IF EXISTS "notifications_update_auth" ON public.notifications;
DROP POLICY IF EXISTS "notifications_delete_auth" ON public.notifications;
DROP POLICY IF EXISTS "Users can insert notifications" ON public.notifications;

-- SELECT: manager sees all branches; everyone else only their branch
CREATE POLICY "notifications_select_branch" ON public.notifications
  FOR SELECT TO authenticated
  USING (get_current_user_role() = 'manager' OR branch_id = user_branch_id());

-- INSERT: manager can insert for any branch; others only their branch
CREATE POLICY "notifications_insert_branch" ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (get_current_user_role() = 'manager' OR branch_id = user_branch_id());

-- UPDATE: manager can update any branch; others only their branch
CREATE POLICY "notifications_update_branch" ON public.notifications
  FOR UPDATE TO authenticated
  USING (get_current_user_role() = 'manager' OR branch_id = user_branch_id())
  WITH CHECK (get_current_user_role() = 'manager' OR branch_id = user_branch_id());

-- DELETE: manager can delete any branch; others only their branch
CREATE POLICY "notifications_delete_branch" ON public.notifications
  FOR DELETE TO authenticated
  USING (get_current_user_role() = 'manager' OR branch_id = user_branch_id());
