-- STEP 1A: PO → Supplier WhatsApp corrections
-- Part 0: Ensure branch_id column exists (schema drift guard)
-- Part 1: claim_whatsapp_queue_item returns branch_id (needed by Edge Function)
-- Part 2: fail_whatsapp_queue_item exponential backoff
-- Part 3: whatsapp_queue RLS branch-safe

-- ============================================================
-- PART 0: Ensure branch_id exists on whatsapp_queue
-- ============================================================
-- The column is referenced by backfill/trigger code but was never
-- added via CREATE/ALTER in migration history (schema drift).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'whatsapp_queue' AND column_name = 'branch_id'
  ) THEN
    ALTER TABLE public.whatsapp_queue
      ADD COLUMN branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
    CREATE INDEX idx_whatsapp_queue_branch ON public.whatsapp_queue(branch_id);
  END IF;
END $$;

-- ============================================================
-- PART 1: claim_whatsapp_queue_item — return branch_id
-- ============================================================
-- The processor passes branch_id to send-whatsapp so the config
-- is selected for the queue item's branch only.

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
  SELECT id, recipient_phone, recipient_name, message_content, message_type,
         attempts, max_attempts, branch_id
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
    'branch_id', v_item.branch_id,
    'attempts', v_item.attempts + 1,
    'max_attempts', v_item.max_attempts
  );
END;
$$;

-- ============================================================
-- PART 2: fail_whatsapp_queue_item — exponential backoff
-- ============================================================
-- Attempt 1 fail → retry after 30 seconds
-- Attempt 2 fail → retry after 2 minutes
-- Attempt 3 fail → terminal failure (max_attempts = 3)
-- Uses existing scheduled_at field. Does not change max_attempts.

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
  v_backoff INTERVAL;
BEGIN
  SELECT attempts, max_attempts INTO v_item
  FROM public.whatsapp_queue
  WHERE id = p_queue_id;

  IF v_item IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Item not found');
  END IF;

  v_new_attempts := v_item.attempts;
  v_failed := v_new_attempts >= v_item.max_attempts;

  -- Exponential backoff: 30s, 2m, then terminal (no further retry)
  v_backoff := CASE v_new_attempts
    WHEN 1 THEN INTERVAL '30 seconds'
    WHEN 2 THEN INTERVAL '2 minutes'
    ELSE INTERVAL '5 minutes'
  END;

  UPDATE public.whatsapp_queue
  SET status = CASE WHEN v_failed THEN 'failed' ELSE 'pending' END,
      error_message = p_error_message,
      scheduled_at = CASE
        WHEN v_failed THEN scheduled_at
        ELSE NOW() + v_backoff
      END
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
    'max_attempts', v_item.max_attempts,
    'retry_after_seconds', CASE WHEN v_failed THEN NULL ELSE EXTRACT(EPOCH FROM v_backoff)::INT END
  );
END;
$$;

-- ============================================================
-- PART 3: whatsapp_queue RLS — branch-safe
-- ============================================================
-- Replaces the permissive USING(true)/WITH CHECK(true) policies.
-- Pattern matches existing branch RLS conventions:
--   manager sees all branches; everyone else only their assigned branch.
-- The claim/complete/fail RPCs are SECURITY DEFINER and bypass RLS,
-- so the browser-side processor is unaffected.

DROP POLICY IF EXISTS "whatsapp_queue_select_auth" ON public.whatsapp_queue;
DROP POLICY IF EXISTS "whatsapp_queue_insert_auth" ON public.whatsapp_queue;
DROP POLICY IF EXISTS "whatsapp_queue_update_auth" ON public.whatsapp_queue;

CREATE POLICY "whatsapp_queue_select_branch" ON public.whatsapp_queue
  FOR SELECT TO authenticated
  USING (get_current_user_role() = 'manager' OR branch_id = user_branch_id());

CREATE POLICY "whatsapp_queue_insert_branch" ON public.whatsapp_queue
  FOR INSERT TO authenticated
  WITH CHECK (get_current_user_role() = 'manager' OR branch_id = user_branch_id());

CREATE POLICY "whatsapp_queue_update_branch" ON public.whatsapp_queue
  FOR UPDATE TO authenticated
  USING (get_current_user_role() = 'manager' OR branch_id = user_branch_id())
  WITH CHECK (get_current_user_role() = 'manager' OR branch_id = user_branch_id());
