-- Manager-all-branches RLS for whatsapp_contacts.
--
-- Design:
--   Manager → can operate on ALL branches (no branch check)
--   Other roles → SELECT only (branch-scoping enforced on other tables)
--
-- whatsapp_contacts is a config table. Only managers write to it.
-- Managers need to manage contacts across all branches.

-- ============================================================
-- 1. Add branch_id to users table (for future branch-scoped tables)
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'branch_id'
  ) THEN
    ALTER TABLE public.users
      ADD COLUMN branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================
-- 2. Helper: get current user's branch_id
--    Used by future branch-scoped tables (production_entries, etc.)
-- ============================================================
CREATE OR REPLACE FUNCTION public.user_branch_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT branch_id FROM public.users WHERE id = auth.uid();
$$;

-- ============================================================
-- 3. Drop old whatsapp_contacts policies
-- ============================================================
DROP POLICY IF EXISTS "whatsapp_contacts_select_auth" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "whatsapp_contacts_insert_manager" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "whatsapp_contacts_update_manager" ON public.whatsapp_contacts;
DROP POLICY IF EXISTS "whatsapp_contacts_delete_manager" ON public.whatsapp_contacts;

-- ============================================================
-- 4. Create policies: manager has full access to all branches
-- ============================================================

-- SELECT: all authenticated users can read
CREATE POLICY "whatsapp_contacts_select_auth" ON public.whatsapp_contacts
  FOR SELECT TO authenticated
  USING (true);

-- INSERT: managers only, any branch
CREATE POLICY "whatsapp_contacts_insert_manager" ON public.whatsapp_contacts
  FOR INSERT TO authenticated
  WITH CHECK (get_current_user_role() = 'manager');

-- UPDATE: managers only, any branch
CREATE POLICY "whatsapp_contacts_update_manager" ON public.whatsapp_contacts
  FOR UPDATE TO authenticated
  USING (get_current_user_role() = 'manager')
  WITH CHECK (get_current_user_role() = 'manager');

-- DELETE: managers only, any branch
CREATE POLICY "whatsapp_contacts_delete_manager" ON public.whatsapp_contacts
  FOR DELETE TO authenticated
  USING (get_current_user_role() = 'manager');
