-- Fix: Allow authenticated users to read user display names
-- Needed for PurchaseRequest page to show "Requested By" and "Approved By"
-- The public.users table only contains: id, name, role, created_at, updated_at
-- (no sensitive data like passwords or tokens)

DROP POLICY IF EXISTS "users read own" ON public.users;
CREATE POLICY "users read all names" ON public.users
  FOR SELECT TO authenticated USING (true);

-- SECURITY DEFINER function to get user names for a set of IDs
-- Bypasses RLS for cases where the broad policy isn't desired
CREATE OR REPLACE FUNCTION public.get_user_display_names(p_ids UUID[])
RETURNS TABLE(id UUID, name TEXT, role TEXT)
LANGUAGE SQL
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT u.id, u.name, u.role
  FROM public.users u
  WHERE u.id = ANY(p_ids);
$$;
