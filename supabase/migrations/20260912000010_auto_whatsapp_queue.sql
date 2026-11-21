-- Auto-queue WhatsApp messages when notifications are inserted
-- Covers ALL sources: frontend, SQL functions, triggers

CREATE OR REPLACE FUNCTION public.auto_queue_whatsapp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contacts RECORD;
  v_config_id UUID;
BEGIN
  -- Only queue if target_role is set
  IF NEW.target_role IS NULL THEN
    RETURN NEW;
  END IF;

  -- Find active WhatsApp config for this branch (fallback to any)
  SELECT id INTO v_config_id
  FROM public.whatsapp_config
  WHERE is_active = true
    AND (branch_id = NEW.branch_id OR branch_id IS NULL)
  LIMIT 1;

  IF v_config_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Find contacts matching the target role (or 'all') for this branch
  FOR v_contacts IN
    SELECT phone_number, name
    FROM public.whatsapp_contacts
    WHERE is_active = true
      AND role IN (NEW.target_role, 'all')
      AND (branch_id = NEW.branch_id OR branch_id IS NULL)
  LOOP
    INSERT INTO public.whatsapp_queue (
      recipient_phone,
      recipient_name,
      message_type,
      message_content,
      status,
      max_attempts
    ) VALUES (
      v_contacts.phone_number,
      v_contacts.name,
      NEW.type,
      NEW.title || E'\n\n' || COALESCE(NEW.message, ''),
      'pending',
      3
    );
  END LOOP;

  RETURN NEW;
END;
$$;

-- Create the trigger
DROP TRIGGER IF EXISTS trg_auto_queue_whatsapp ON public.notifications;
CREATE TRIGGER trg_auto_queue_whatsapp
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_queue_whatsapp();
