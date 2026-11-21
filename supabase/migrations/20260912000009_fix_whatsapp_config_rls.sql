-- Fix whatsapp_config RLS: allow all authenticated to SELECT (API key is used server-side only)
-- Keep INSERT/UPDATE/DELETE manager-only

DROP POLICY IF EXISTS "manager whatsapp_config" ON public.whatsapp_config;

-- SELECT: all authenticated (config data like provider/phone_number_id is safe to read)
CREATE POLICY "whatsapp_config_select_auth" ON public.whatsapp_config
  FOR SELECT TO authenticated
  USING (true);

-- INSERT/UPDATE/DELETE: manager only
CREATE POLICY "whatsapp_config_insert_manager" ON public.whatsapp_config
  FOR INSERT TO authenticated
  WITH CHECK (get_current_user_role() = 'manager');

CREATE POLICY "whatsapp_config_update_manager" ON public.whatsapp_config
  FOR UPDATE TO authenticated
  USING (get_current_user_role() = 'manager')
  WITH CHECK (get_current_user_role() = 'manager');

CREATE POLICY "whatsapp_config_delete_manager" ON public.whatsapp_config
  FOR DELETE TO authenticated
  USING (get_current_user_role() = 'manager');
