-- STEP 1B-1: Fix critical WhatsApp foundation issues
-- Part 1: API Key Security — manager-only SELECT on whatsapp_config
-- Part 2: Fix message_type CHECK constraint
-- Part 3: Remove cross-branch fallback
-- Part 4: Duplicate queue protection (reference_id column)
-- Part 5: Atomic queue claim RPC (FOR UPDATE SKIP LOCKED)
-- Part 6: Retry limits in claim function

-- ============================================================
-- PART 1: API KEY SECURITY
-- ============================================================
-- Only managers should SELECT whatsapp_config (it contains api_key)
-- Everyone else only needs to know if WhatsApp is active, not the credential

DROP POLICY IF EXISTS "whatsapp_config_select_auth" ON public.whatsapp_config;

CREATE POLICY "whatsapp_config_select_manager" ON public.whatsapp_config
  FOR SELECT TO authenticated
  USING (get_current_user_role() = 'manager');

-- ============================================================
-- PART 2: FIX message_type CHECK CONSTRAINT
-- ============================================================
-- The trigger uses NEW.type from notifications which can be any string.
-- A restrictive CHECK breaks ~90% of notification types.
-- Remove the CHECK entirely — message_type is informational, not a gate.

DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  SELECT c.conname INTO v_constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON c.conrelid = t.oid
  JOIN pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'whatsapp_queue'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%message_type%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.whatsapp_queue DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END $$;

-- ============================================================
-- PART 3 + 4: FIX auto_queue_whatsapp() TRIGGER
-- ============================================================
-- Part 3: Remove cross-branch fallback
-- Part 4: Add reference_id dedup check
-- Part 6: Fail-safe — WhatsApp failure never rolls back notification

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

  -- Find active WhatsApp config for THIS branch ONLY (no cross-branch fallback)
  SELECT id INTO v_config_id
  FROM public.whatsapp_config
  WHERE is_active = true
    AND branch_id = NEW.branch_id
  LIMIT 1;

  IF v_config_id IS NULL THEN
    -- No WhatsApp config for this branch — skip silently
    RETURN NEW;
  END IF;

  -- Find contacts matching the target role (or 'all') for this branch ONLY
  FOR v_contacts IN
    SELECT phone_number, name
    FROM public.whatsapp_contacts
    WHERE is_active = true
      AND role IN (NEW.target_role, 'all')
      AND branch_id = NEW.branch_id
  LOOP
    -- Dedup: skip if a pending/sending item already exists for this recipient + notification
    IF EXISTS (
      SELECT 1 FROM public.whatsapp_queue
      WHERE recipient_phone = v_contacts.phone_number
        AND reference_id = NEW.id
        AND status IN ('pending', 'sending')
    ) THEN
      CONTINUE;
    END IF;

    INSERT INTO public.whatsapp_queue (
      recipient_phone,
      recipient_name,
      message_type,
      message_content,
      reference_id,
      branch_id,
      status,
      max_attempts
    ) VALUES (
      v_contacts.phone_number,
      v_contacts.name,
      NEW.type,
      NEW.title || E'\n\n' || COALESCE(NEW.message, ''),
      NEW.id,
      NEW.branch_id,
      'pending',
      3
    );
  END LOOP;

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    -- WhatsApp queue failure must NEVER rollback the notification
    RAISE WARNING 'auto_queue_whatsapp failed: %', SQLERRM;
    RETURN NEW;
END;
$$;

-- ============================================================
-- PART 4: Add reference_id column for dedup
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'whatsapp_queue' AND column_name = 'reference_id'
  ) THEN
    ALTER TABLE public.whatsapp_queue ADD COLUMN reference_id UUID;
    CREATE INDEX idx_whatsapp_queue_reference ON public.whatsapp_queue(reference_id);
  END IF;
END $$;

-- ============================================================
-- PART 5: Atomic queue claim RPC
-- ============================================================
-- Atomically claims one pending queue item using FOR UPDATE SKIP LOCKED
-- Prevents duplicate processing across browser tabs

CREATE OR REPLACE FUNCTION public.claim_whatsapp_queue_item()
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item RECORD;
  v_caller_role TEXT;
BEGIN
  -- Only authenticated users can claim (processor runs in browser)
  SELECT role INTO v_caller_role
  FROM public.users
  WHERE id = auth.uid();

  IF v_caller_role IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  -- Atomic claim: lock one pending item, skip if already locked
  SELECT id, recipient_phone, recipient_name, message_content, message_type, attempts, max_attempts
  INTO v_item
  FROM public.whatsapp_queue
  WHERE status = 'pending'
    AND scheduled_at <= NOW()
  ORDER BY scheduled_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_item IS NULL THEN
    RETURN json_build_object('claimed', false);
  END IF;

  -- Mark as sending
  UPDATE public.whatsapp_queue
  SET status = 'sending',
      attempts = attempts + 1
  WHERE id = v_item.id;

  RETURN json_build_object(
    'claimed', true,
    'id', v_item.id,
    'recipient_phone', v_item.recipient_phone,
    'recipient_name', v_item.recipient_name,
    'message_content', v_item.message_content,
    'message_type', v_item.message_type,
    'attempts', v_item.attempts + 1,
    'max_attempts', v_item.max_attempts
  );
END;
$$;

-- ============================================================
-- PART 6: Mark failed items after max attempts
-- ============================================================
-- Update the retry failure path to permanently fail items

CREATE OR REPLACE FUNCTION public.fail_whatsapp_queue_item(
  p_queue_id UUID,
  p_error_message TEXT
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item RECORD;
  v_new_attempts INT;
  v_failed BOOLEAN;
BEGIN
  SELECT attempts, max_attempts INTO v_item
  FROM public.whatsapp_queue
  WHERE id = p_queue_id;

  IF v_item IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Item not found');
  END IF;

  v_new_attempts := v_item.attempts;
  v_failed := v_new_attempts >= v_item.max_attempts;

  UPDATE public.whatsapp_queue
  SET status = CASE WHEN v_failed THEN 'failed' ELSE 'pending' END,
      error_message = p_error_message
  WHERE id = p_queue_id;

  -- Log the failure
  INSERT INTO public.whatsapp_logs (
    recipient_phone, recipient_name, message_type, message_content,
    status, error_message, branch_id
  )
  SELECT recipient_phone, recipient_name, message_type, message_content,
         'failed', p_error_message, branch_id
  FROM public.whatsapp_queue
  WHERE id = p_queue_id;

  RETURN json_build_object(
    'success', true,
    'failed', v_failed,
    'attempts', v_new_attempts,
    'max_attempts', v_item.max_attempts
  );
END;
$$;

-- ============================================================
-- PART 6: Mark successful items
-- ============================================================
CREATE OR REPLACE FUNCTION public.complete_whatsapp_queue_item(
  p_queue_id UUID,
  p_external_id TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.whatsapp_queue
  SET status = 'sent',
      sent_at = NOW(),
      external_id = p_external_id
  WHERE id = p_queue_id;

  -- Log the success
  INSERT INTO public.whatsapp_logs (
    recipient_phone, recipient_name, message_type, message_content,
    status, external_id, branch_id
  )
  SELECT recipient_phone, recipient_name, message_type, message_content,
         'sent', p_external_id, branch_id
  FROM public.whatsapp_queue
  WHERE id = p_queue_id;

  RETURN json_build_object('success', true);
END;
$$;
