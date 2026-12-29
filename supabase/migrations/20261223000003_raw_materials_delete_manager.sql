-- ============================================================================
-- FIX: Manager cannot delete Raw Materials
--
-- Root cause:
--   public.raw_materials has RLS enabled and policies for SELECT (all
--   authenticated), INSERT (manager), and UPDATE (manager), but no DELETE
--   policy. The authenticated role has table-level DELETE privilege, yet RLS
--   silently filters out every row, so the delete affects 0 rows and the app
--   showed a false "Deleted" success message.
--
-- Fix:
--   Add a manager-only DELETE policy, matching the existing manager-only
--   INSERT/UPDATE policy pattern on raw_materials. Existing SELECT, INSERT
--   and UPDATE policies are unchanged.
-- ============================================================================

DROP POLICY IF EXISTS raw_materials_delete_manager ON public.raw_materials;

CREATE POLICY raw_materials_delete_manager
  ON public.raw_materials
  FOR DELETE
  TO authenticated
  USING (get_current_user_role() = 'manager');
