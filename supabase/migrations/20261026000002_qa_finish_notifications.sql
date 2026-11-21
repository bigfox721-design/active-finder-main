-- Fix: "After finishing the quality check no notification reaches manager, user and accounts"
--
-- Root cause (repo history):
--   * 20260905000016 (process22) defined process_qa_result WITH approval
--     notifications:  quality_passed -> target_role NULL (manager + user via
--     ROLE_NOTIFICATION_MAP) and qa_approved_billing -> target_role 'accounts',
--     plus trigger trg_notify_accounts_on_qa_approval for accounts.
--   * 20260909000001 (process26) and 20260911000008 (qa role authorization)
--     dropped ALL overloads and rewrote process_qa_result. The rewrite kept
--     only activity_logs on the approval path — the manager/user/accounts
--     notification inserts were LOST. Accounts depended on the trigger alone.
--   * reject_finished_goods notifies manager, and user only when rework_qty>0;
--     accounts is never told a batch is not billable.
--
-- This migration recreates both functions (bodies verbatim from
-- 20260911000008, the latest definitions) with the notifications restored:
--   process_qa_result  - all-passed : quality_passed -> manager, quality_passed -> user,
--                                     qa_approved_billing -> accounts
--                      - partial    : same three for the approved portion,
--                                     (rework quality_rejection -> user kept)
--                      - full rework: quality_rejection -> manager,
--                                     billing_blocked -> accounts
--   reject_finished_goods - keeps quality_rejection -> manager,
--                      - adds quality_rejection -> user (also when rework_qty = 0)
--                      - adds billing_blocked -> accounts
--
-- The accounts-only trigger is dropped so accounts gets exactly ONE row per
-- approval (inserted explicitly by the function, which is SECURITY DEFINER so
-- RLS cannot block it).
--
-- Frontend companions (must be applied too):
--   src/hooks/useNotifications.ts  - add quality_passed/quality_rejection to the
--                                    accounts allowlist, quality_passed to quality
--   src/hooks/useQualityChecks.ts  - record-form flow now notifies manager/user/accounts
--
-- Stale overloads (process26 signatures) are dropped for safety.

-- ---------------------------------------------------------------------------
-- 1. Remove accounts-only trigger; the function inserts explicitly now.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_notify_accounts_on_qa_approval ON public.finished_goods;
DROP FUNCTION IF EXISTS public.notify_accounts_on_qa_approval();

-- ---------------------------------------------------------------------------
-- 2. Drop stale overloads from process26 so only the frontend-facing
--    signatures remain.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.process_qa_result(UUID, TEXT, INT, TEXT, INT, TEXT);
DROP FUNCTION IF EXISTS public.reject_finished_goods(UUID, INT, TEXT, INT);

-- ---------------------------------------------------------------------------
-- 3. process_qa_result — latest body + restored notifications
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_qa_result(
  p_finished_goods_id UUID,
  p_passed_qty INT,
  p_rework_qty INT DEFAULT 0,
  p_rework_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fg RECORD;
  v_product_name TEXT;
  v_user RECORD;
  v_rework_order_id UUID;
  v_new_rework_order_id UUID;
  v_rework_cycle INT;
  v_original_rework_id UUID;
BEGIN
  -- Authorization: only quality or manager can process QA results
  IF public.get_current_user_role() NOT IN ('quality', 'manager') THEN
    RAISE EXCEPTION 'Only quality or manager role can process QA results';
  END IF;

  SELECT * INTO v_fg
  FROM public.finished_goods
  WHERE id = p_finished_goods_id
    AND qa_status IN ('pending', 'pending_reinspection')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Finished goods batch not found or not in pending/pending_reinspection status';
  END IF;

  IF p_passed_qty < 0 THEN
    RAISE EXCEPTION 'Passed quantity cannot be negative';
  END IF;

  IF p_rework_qty < 0 THEN
    RAISE EXCEPTION 'Rework quantity cannot be negative';
  END IF;

  IF p_passed_qty + p_rework_qty > v_fg.quantity THEN
    RAISE EXCEPTION 'Passed (%) + Rework (%) cannot exceed batch quantity (%)',
      p_passed_qty, p_rework_qty, v_fg.quantity;
  END IF;

  IF p_passed_qty + p_rework_qty = 0 AND v_fg.quantity > 0 THEN
    RAISE EXCEPTION 'At least passed or rework quantity must be greater than 0';
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_fg.product_id;

  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  -- Determine rework cycle and parent for chained rework
  v_rework_cycle := 1;
  v_original_rework_id := NULL;

  IF v_fg.qa_status = 'pending_reinspection' THEN
    SELECT id, rework_cycle, parent_rework_id INTO v_rework_order_id, v_rework_cycle, v_original_rework_id
    FROM public.rework_orders
    WHERE completed_finished_goods_id = p_finished_goods_id
    LIMIT 1;

    IF v_rework_order_id IS NOT NULL THEN
      v_rework_cycle := v_rework_cycle + 1;
      IF v_original_rework_id IS NULL THEN
        v_original_rework_id := v_rework_order_id;
      END IF;
    END IF;
  END IF;

  -- === CASE 1: All passed (no rework) ===
  IF p_rework_qty = 0 THEN
    UPDATE public.finished_goods
    SET qa_status = 'passed', billable = TRUE
    WHERE id = p_finished_goods_id;

    INSERT INTO public.approved_stock (
      branch_id, finished_goods_id, product_id, quantity
    ) VALUES (
      v_fg.branch_id, p_finished_goods_id, v_fg.product_id, p_passed_qty
    );

    INSERT INTO public.activity_logs (
      branch_id, product_id, action, description, user_id, user_name, user_role, metadata
    ) VALUES (
      v_fg.branch_id, v_fg.product_id, 'QA_APPROVED',
      'Batch approved: ' || COALESCE(v_fg.batch_number, 'N/A') || ' (' || p_passed_qty || ' units)',
      auth.uid(),
      COALESCE(v_user.email, 'unknown'),
      COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
      jsonb_build_object(
        'finished_goods_id', p_finished_goods_id,
        'batch_number', v_fg.batch_number,
        'passed_qty', p_passed_qty,
        'product_name', v_product_name,
        'is_reinspection', v_fg.qa_status = 'pending_reinspection'
      )
    );

    IF v_fg.qa_status = 'pending_reinspection' THEN
      INSERT INTO public.activity_logs (
        branch_id, product_id, action, description, user_id, user_name, user_role, metadata
      ) VALUES (
        v_fg.branch_id, v_fg.product_id, 'QA_REINSPECTION_COMPLETED',
        'Reinspection completed: ' || COALESCE(v_fg.batch_number, 'N/A') || ' — all ' || p_passed_qty || ' units passed',
        auth.uid(),
        COALESCE(v_user.email, 'unknown'),
        COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
        jsonb_build_object(
          'finished_goods_id', p_finished_goods_id,
          'batch_number', v_fg.batch_number,
          'passed_qty', p_passed_qty,
          'rework_cycle', v_rework_cycle
        )
      );
    END IF;

    -- RESTORED: notify manager and user (quality_passed is in both allowlists)
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES
      (v_fg.branch_id, 'quality_passed',
       'QA Passed — ' || COALESCE(v_product_name, 'Product'),
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' — ' || p_passed_qty || ' units passed quality check.',
       p_finished_goods_id, 'manager'),
      (v_fg.branch_id, 'quality_passed',
       'QA Passed — ' || COALESCE(v_product_name, 'Product'),
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' — ' || p_passed_qty || ' units passed quality check.',
       p_finished_goods_id, 'user');

    -- RESTORED: notify accounts (qa_approved_billing is in the accounts allowlist)
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES
      (v_fg.branch_id, 'qa_approved_billing',
       'QA Approved — Ready for Billing',
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' — ' || p_passed_qty || ' units approved and ready for invoicing.',
       p_finished_goods_id, 'accounts');

    RETURN jsonb_build_object(
      'success', true,
      'finished_goods_id', p_finished_goods_id,
      'batch_number', v_fg.batch_number,
      'passed_qty', p_passed_qty,
      'rework_qty', 0,
      'status', 'passed',
      'is_reinspection', v_fg.qa_status = 'pending_reinspection'
    );
  END IF;

  -- === CASE 2: Partial pass + rework ===
  IF p_passed_qty > 0 THEN
    UPDATE public.finished_goods
    SET quantity = p_passed_qty,
        qa_status = 'passed',
        billable = TRUE
    WHERE id = p_finished_goods_id;

    INSERT INTO public.approved_stock (
      branch_id, finished_goods_id, product_id, quantity
    ) VALUES (
      v_fg.branch_id, p_finished_goods_id, v_fg.product_id, p_passed_qty
    );

    INSERT INTO public.activity_logs (
      branch_id, product_id, action, description, user_id, user_name, user_role, metadata
    ) VALUES (
      v_fg.branch_id, v_fg.product_id, 'QA_APPROVED',
      'Batch partially approved: ' || COALESCE(v_fg.batch_number, 'N/A')
        || ' — ' || p_passed_qty || ' of ' || v_fg.quantity || ' passed',
      auth.uid(),
      COALESCE(v_user.email, 'unknown'),
      COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
      jsonb_build_object(
        'finished_goods_id', p_finished_goods_id,
        'batch_number', v_fg.batch_number,
        'original_qty', v_fg.quantity,
        'passed_qty', p_passed_qty,
        'rework_qty', p_rework_qty,
        'product_name', v_product_name,
        'is_reinspection', v_fg.qa_status = 'pending_reinspection'
      )
    );
  ELSE
    UPDATE public.finished_goods
    SET qa_status = 'rejected',
        billable = FALSE
    WHERE id = p_finished_goods_id;
  END IF;

  -- Create rework order for the rework portion
  INSERT INTO public.rework_orders (
    branch_id, finished_goods_id, production_order_id,
    product_id, sub_product_id, original_qty, rework_qty,
    rework_reason, status, rework_cycle, parent_rework_id, created_by
  ) VALUES (
    v_fg.branch_id, p_finished_goods_id, v_fg.production_order_id,
    v_fg.product_id, v_fg.sub_product_id, v_fg.quantity, p_rework_qty,
    p_rework_reason, 'pending', v_rework_cycle, v_original_rework_id, auth.uid()
  ) RETURNING id INTO v_new_rework_order_id;

  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_fg.branch_id, v_fg.product_id, 'REWORK_CREATED',
    'Rework task created (Cycle ' || v_rework_cycle || '): ' || p_rework_qty
      || ' units of ' || COALESCE(v_product_name, 'Unknown')
      || '. Reason: ' || COALESCE(p_rework_reason, 'N/A'),
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'rework_order_id', v_new_rework_order_id,
      'original_finished_goods_id', p_finished_goods_id,
      'batch_number', v_fg.batch_number,
      'rework_qty', p_rework_qty,
      'rework_cycle', v_rework_cycle,
      'parent_rework_id', v_original_rework_id,
      'product_name', v_product_name
    )
  );

  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_fg.branch_id,
    'quality_rejection',
    'New Rework Task (Cycle ' || v_rework_cycle || ') — ' || COALESCE(v_product_name, 'Unknown'),
    'Rework task created for ' || p_rework_qty || ' units'
      || '. Original batch: ' || COALESCE(v_fg.batch_number, 'N/A')
      || '. Reason: ' || COALESCE(p_rework_reason, 'N/A')
      || CASE WHEN v_rework_cycle > 1 THEN ' (Rework-again — Cycle ' || v_rework_cycle || ')' ELSE '' END,
    v_new_rework_order_id,
    'user'
  );

  IF v_fg.qa_status = 'pending_reinspection' THEN
    INSERT INTO public.activity_logs (
      branch_id, product_id, action, description, user_id, user_name, user_role, metadata
    ) VALUES (
      v_fg.branch_id, v_fg.product_id, 'QA_REINSPECTION_COMPLETED',
      'Reinspection completed: ' || COALESCE(v_fg.batch_number, 'N/A') || ' — ' || p_passed_qty
        || ' passed, ' || p_rework_qty || ' returned for rework (Cycle ' || v_rework_cycle || ')',
      auth.uid(),
      COALESCE(v_user.email, 'unknown'),
      COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
      jsonb_build_object(
        'finished_goods_id', p_finished_goods_id,
        'batch_number', v_fg.batch_number,
        'passed_qty', p_passed_qty,
        'rework_qty', p_rework_qty,
        'rework_cycle', v_rework_cycle,
        'new_rework_order_id', v_new_rework_order_id,
        'product_name', v_product_name
      )
    );
  END IF;

  -- RESTORED: outcome notifications for manager / user / accounts
  IF p_passed_qty > 0 THEN
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES
      (v_fg.branch_id, 'quality_passed',
       'QA Passed (Partial) — ' || COALESCE(v_product_name, 'Product'),
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' — ' || p_passed_qty || ' of ' || v_fg.quantity || ' units passed; '
         || p_rework_qty || ' units sent for rework.',
       p_finished_goods_id, 'manager'),
      (v_fg.branch_id, 'quality_passed',
       'QA Passed (Partial) — ' || COALESCE(v_product_name, 'Product'),
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' — ' || p_passed_qty || ' of ' || v_fg.quantity || ' units passed; '
         || p_rework_qty || ' units sent for rework.',
       p_finished_goods_id, 'user'),
      (v_fg.branch_id, 'qa_approved_billing',
       'QA Approved — Ready for Billing',
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' — ' || p_passed_qty || ' units approved and ready for invoicing.',
       p_finished_goods_id, 'accounts');
  ELSE
    -- Whole batch went to rework: manager and accounts must know it is not billable
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES
      (v_fg.branch_id, 'quality_rejection',
       'Batch Sent for Rework — ' || COALESCE(v_product_name, 'Product'),
       'Batch ' || COALESCE(v_fg.batch_number, 'N/A') || ': all ' || p_rework_qty
         || ' units sent for rework. Reason: ' || COALESCE(p_rework_reason, 'N/A'),
       p_finished_goods_id, 'manager'),
      (v_fg.branch_id, 'billing_blocked',
       'QA Rejected — Not Billable',
       COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
         || ' was sent entirely to rework — not available for billing.',
       p_finished_goods_id, 'accounts');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'batch_number', v_fg.batch_number,
    'passed_qty', p_passed_qty,
    'rework_qty', p_rework_qty,
    'rework_order_id', v_new_rework_order_id,
    'rework_cycle', v_rework_cycle,
    'status', CASE WHEN p_passed_qty > 0 THEN 'partial_passed' ELSE 'rework' END,
    'is_reinspection', v_fg.qa_status = 'pending_reinspection'
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. reject_finished_goods — latest body + user/accounts notifications
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reject_finished_goods(
  p_finished_goods_id UUID,
  p_reason TEXT DEFAULT NULL,
  p_rework_qty INT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fg RECORD;
  v_rework_id UUID;
  v_product_name TEXT;
  v_user RECORD;
BEGIN
  -- Authorization: only quality or manager can reject finished goods
  IF public.get_current_user_role() NOT IN ('quality', 'manager') THEN
    RAISE EXCEPTION 'Only quality or manager role can reject finished goods';
  END IF;

  SELECT * INTO v_fg
  FROM public.finished_goods
  WHERE id = p_finished_goods_id
    AND qa_status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Finished goods batch not found or not in pending status';
  END IF;

  IF p_rework_qty < 0 THEN
    RAISE EXCEPTION 'Rework quantity cannot be negative';
  END IF;

  IF p_rework_qty > v_fg.quantity THEN
    RAISE EXCEPTION 'Rework quantity (%) cannot exceed produced quantity (%)', p_rework_qty, v_fg.quantity;
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_fg.product_id;

  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  -- Mark finished goods as rejected
  UPDATE public.finished_goods
  SET qa_status = 'rejected',
      notes = COALESCE(notes, '') || E'\nQA Rejected: ' || COALESCE(p_reason, 'No reason provided')
        || CASE WHEN p_rework_qty > 0 THEN E'\nRework ordered: ' || p_rework_qty || ' units' ELSE '' END
  WHERE id = p_finished_goods_id;

  -- Create rejected stock entry (for manager review)
  INSERT INTO public.rejected_stock (
    branch_id, finished_goods_id, production_order_id,
    product_id, sub_product_id, batch_number, quantity,
    rejection_reason, rework_qty, created_by
  ) VALUES (
    v_fg.branch_id, p_finished_goods_id, v_fg.production_order_id,
    v_fg.product_id, v_fg.sub_product_id, v_fg.batch_number, v_fg.quantity,
    p_reason, p_rework_qty, auth.uid()
  );

  -- Create rework order if rework_qty > 0
  IF p_rework_qty > 0 THEN
    INSERT INTO public.rework_orders (
      branch_id, finished_goods_id, production_order_id,
      product_id, sub_product_id, original_qty, rework_qty,
      rework_reason, status, rework_cycle, created_by
    ) VALUES (
      v_fg.branch_id, p_finished_goods_id, v_fg.production_order_id,
      v_fg.product_id, v_fg.sub_product_id, v_fg.quantity, p_rework_qty,
      p_reason, 'pending', 1, auth.uid()
    ) RETURNING id INTO v_rework_id;
  END IF;

  -- Activity log: QA_REJECTED
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_fg.branch_id, v_fg.product_id, 'QA_REJECTED',
    'Batch rejected: ' || COALESCE(v_fg.batch_number, 'N/A') || ' (' || v_fg.quantity || ' units)'
      || CASE WHEN p_rework_qty > 0 THEN ' — Rework ordered: ' || p_rework_qty || ' units' ELSE '' END,
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'finished_goods_id', p_finished_goods_id,
      'batch_number', v_fg.batch_number,
      'rejected_qty', v_fg.quantity,
      'rework_qty', p_rework_qty,
      'reason', p_reason,
      'product_name', v_product_name
    )
  );

  -- Notification to manager about rejection
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_fg.branch_id,
    'quality_rejection',
    'Batch Rejected — ' || COALESCE(v_product_name, 'Unknown'),
    'Batch ' || COALESCE(v_fg.batch_number, 'N/A') || ' rejected. Qty: ' || v_fg.quantity
      || CASE WHEN p_rework_qty > 0 THEN '. Rework: ' || p_rework_qty || ' units.' ELSE '.' END
      || ' Reason: ' || COALESCE(p_reason, 'No reason provided'),
    p_finished_goods_id,
    'manager'
  );

  -- Notify production about rework task (if rework_qty > 0)
  IF p_rework_qty > 0 THEN
    INSERT INTO public.notifications (
      branch_id, type, title, message, reference_id, target_role
    ) VALUES (
      v_fg.branch_id,
      'quality_rejection',
      'New Rework Task — ' || COALESCE(v_product_name, 'Unknown'),
      'Rework task created for ' || p_rework_qty || ' units'
        || '. Original batch: ' || COALESCE(v_fg.batch_number, 'N/A')
        || '. Reason: ' || COALESCE(p_reason, 'N/A'),
      v_rework_id,
      'user'
    );
  ELSE
    -- ADDED: user is informed even when there is no rework task
    INSERT INTO public.notifications (
      branch_id, type, title, message, reference_id, target_role
    ) VALUES (
      v_fg.branch_id,
      'quality_rejection',
      'Batch Rejected — ' || COALESCE(v_product_name, 'Unknown'),
      'Batch ' || COALESCE(v_fg.batch_number, 'N/A') || ' rejected. Qty: ' || v_fg.quantity
        || ' Reason: ' || COALESCE(p_reason, 'No reason provided'),
      p_finished_goods_id,
      'user'
    );
  END IF;

  -- ADDED: accounts must know the batch is not billable
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_fg.branch_id,
    'billing_blocked',
    'QA Rejected — Not Billable',
    COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
      || ' (' || v_fg.quantity || ' units) was rejected by QA — not available for billing.'
      || ' Reason: ' || COALESCE(p_reason, 'No reason provided'),
    p_finished_goods_id,
    'accounts'
  );

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'status', 'rejected',
    'rework_order_id', v_rework_id,
    'rework_qty', p_rework_qty
  );
END;
$$;
