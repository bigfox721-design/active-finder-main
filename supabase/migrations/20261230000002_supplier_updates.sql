BEGIN;

-- Match the existing supplier creation roles for the shared supplier directory.
CREATE POLICY suppliers_update_manager_purchase ON public.suppliers
  FOR UPDATE TO authenticated
  USING (public.get_current_user_role() IN ('manager', 'purchase'))
  WITH CHECK (public.get_current_user_role() IN ('manager', 'purchase'));

COMMIT;
