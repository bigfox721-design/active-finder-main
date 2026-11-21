-- Add manager-only INSERT/UPDATE/DELETE policies to whatsapp_contacts.
-- The RLS audit (20260912000001) dropped the old permissive FOR ALL policy
-- and only recreated a SELECT policy, leaving INSERT blocked.

DO $$
BEGIN
  -- INSERT: managers only
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'whatsapp_contacts'
      AND policyname = 'whatsapp_contacts_insert_manager'
  ) THEN
    CREATE POLICY "whatsapp_contacts_insert_manager" ON public.whatsapp_contacts
      FOR INSERT TO authenticated
      WITH CHECK (get_current_user_role() = 'manager');
  END IF;

  -- UPDATE: managers only
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'whatsapp_contacts'
      AND policyname = 'whatsapp_contacts_update_manager'
  ) THEN
    CREATE POLICY "whatsapp_contacts_update_manager" ON public.whatsapp_contacts
      FOR UPDATE TO authenticated
      USING (get_current_user_role() = 'manager')
      WITH CHECK (get_current_user_role() = 'manager');
  END IF;

  -- DELETE: managers only
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'whatsapp_contacts'
      AND policyname = 'whatsapp_contacts_delete_manager'
  ) THEN
    CREATE POLICY "whatsapp_contacts_delete_manager" ON public.whatsapp_contacts
      FOR DELETE TO authenticated
      USING (get_current_user_role() = 'manager');
  END IF;
END $$;
