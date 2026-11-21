-- RECTIFICATION (4): Ensure Clear All Data preserves manager access
-- AFTER USING "Clear All Data" (clear_all_data) and then adding a branch.
--
-- clear_all_data() deletes operational DATA tables only (branches, products,
-- production, quality, purchases, sales, inventory, planning, config, etc.) and
-- does NOT delete public.users rows. It nulls users.branch_id only.
--
-- This rectification re-asserts the calling manager's user row (role = 'manager')
-- so manager access / login credentials are preserved and the branches INSERT RLS
-- check (public.is_manager()) resolves correctly after a Clear All Data.

INSERT INTO public.users (id, name, role)
SELECT
  au.id,
  COALESCE(au.raw_user_meta_data->>'name', split_part(au.email, '@', 1)),
  'manager'
FROM auth.users au
WHERE au.id = auth.uid()
ON CONFLICT (id) DO UPDATE
SET role = 'manager';

-- Verify manager user row(s)
SELECT u.id, u.name, u.email, u.role, u.branch_id
FROM public.users u
LEFT JOIN auth.users au ON au.id = u.id
ORDER BY u.created_at;
