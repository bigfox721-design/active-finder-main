-- RECTIFICATION (3): Ensure the manager user row exists in public.users
-- AFTER USING "Clear All Data" (clear_all_data) and then adding a branch.
--
-- Background:
--   * clear_all_data() does NOT delete public.users rows (it only nulls
--     users.branch_id and deletes operational data tables).
--   * The branches INSERT RLS policy ("branches_insert_manager") checks:
--       EXISTS (SELECT 1 FROM public.users u
--               WHERE u.id = auth.uid() AND u.role = 'manager')
--     via the SECURITY DEFINER helper public.is_manager().
--   * If the public.users row for the authenticated manager is missing (or its
--     role is not 'manager'), the check evaluates to FALSE, so the INSERT INTO
--     public.branches is rejected with:
--       "new row violates row-level security policy for table branches"
--
-- Rectification (forward-only, new migration — no edits to existing migrations):
--   Re-create / re-assert the manager user row from auth.users so the manager
--   role resolution (get_current_user_role / is_manager) works again.

INSERT INTO public.users (id, name, role)
SELECT
  au.id,
  COALESCE(au.raw_user_meta_data->>'name', split_part(au.email, '@', 1)),
  'manager'
FROM auth.users au
WHERE au.email = 'karthikbigfox@gmail.com'
   OR au.raw_user_meta_data->>'name' = 'karthikbigfox'
ON CONFLICT (id) DO UPDATE
SET role = 'manager';

-- Verify the manager user row(s)
SELECT u.id, u.name, u.email, u.role, u.branch_id
FROM public.users u
LEFT JOIN auth.users au ON au.id = u.id
ORDER BY u.created_at;
