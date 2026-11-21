-- Process 20: QA Rework to Production and QA Again
-- Controlled rework workflow: QA → Production Rework → QA Reinspection
-- Adds pending_reinspection status, rework-again cycles, multi-cycle history,
-- detailed audit logs, and dashboard notifications.

-- ════════════════════════════════════════════════════════════════
-- 1. Add 'pending_reinspection' to finished_goods qa_status CHECK
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.finished_goods
  DROP CONSTRAINT IF EXISTS finished_goods_qa_status_check;

ALTER TABLE public.finished_goods
  ADD CONSTRAINT finished_goods_qa_status_check
  CHECK (qa_status IN ('pending', 'passed', 'rejected', 'pending_reinspection'));

-- ════════════════════════════════════════════════════════════════
-- 2. Add 'cancelled' to rework_orders status CHECK
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.rework_orders
  DROP CONSTRAINT IF EXISTS rework_orders_status_check;

ALTER TABLE public.rework_orders
  ADD CONSTRAINT rework_orders_status_check
  CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled'));

-- Add rework_cycle column to track multiple rework cycles per original batch
ALTER TABLE public.rework_orders
  ADD COLUMN IF NOT EXISTS rework_cycle INT NOT NULL DEFAULT 1;

-- Add parent_rework_id to chain rework-again cycles
ALTER TABLE public.rework_orders
  ADD COLUMN IF NOT EXISTS parent_rework_id UUID REFERENCES public.rework_orders(id) ON DELETE SET NULL;

-- ════════════════════════════════════════════════════════════════
-- 3. Replace start_rework — add activity_logs + notifications
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.start_rework(
  p_rework_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ro RECORD;
  v_product_name TEXT;
  v_user RECORD;
BEGIN
  SELECT * INTO v_ro
  FROM public.rework_orders
  WHERE id = p_rework_order_id AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rework order not found or not in pending status';
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_ro.product_id;

  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  UPDATE public.rework_orders
  SET status = 'in_progress'
  WHERE id = p_rework_order_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_ro.branch_id, v_ro.product_id, 'REWORK_STARTED',
    'Rework started: ' || v_ro.rework_qty || ' units of ' || COALESCE(v_product_name, 'Unknown')
      || ' (Cycle ' || v_ro.rework_cycle || ')',
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'rework_order_id', p_rework_order_id,
      'rework_qty', v_ro.rework_qty,
      'rework_cycle', v_ro.rework_cycle,
      'product_name', v_product_name
    )
  );

  -- Notify QA that rework has started
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_ro.branch_id,
    'quality_check',
    'Rework In Progress — ' || COALESCE(v_product_name, 'Unknown'),
    'Rework of ' || v_ro.rework_qty || ' units (Cycle ' || v_ro.rework_cycle
      || ') has been started by production.',
    p_rework_order_id,
    'quality'
  );

  RETURN jsonb_build_object(
    'success', true,
    'rework_order_id', p_rework_order_id,
    'status', 'in_progress'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 4. Replace complete_rework — set pending_reinspection + batch_number
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.complete_rework(
  p_rework_order_id UUID,
  p_actual_qty INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ro RECORD;
  v_actual INT;
  v_fg_id UUID;
  v_batch_number TEXT;
  v_product_name TEXT;
  v_user RECORD;
BEGIN
  SELECT * INTO v_ro
  FROM public.rework_orders
  WHERE id = p_rework_order_id
    AND status IN ('pending', 'in_progress')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rework order not found or not in active status';
  END IF;

  v_actual := COALESCE(p_actual_qty, v_ro.rework_qty);

  IF v_actual <= 0 THEN
    RAISE EXCEPTION 'Actual rework quantity must be greater than 0';
  END IF;

  IF v_actual > v_ro.rework_qty THEN
    RAISE EXCEPTION 'Actual rework quantity (%) cannot exceed rework order quantity (%)', v_actual, v_ro.rework_qty;
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_ro.product_id;

  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  -- Generate batch number for reworked goods
  v_batch_number := 'RWBATCH-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' ||
    LPAD((
      SELECT COUNT(*) + 1
      FROM public.finished_goods
      WHERE batch_number LIKE 'RWBATCH-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-%'
    )::TEXT, 4, '0');

  -- Create new finished_goods entry with qa_status='pending_reinspection'
  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, notes, produced_by, batch_number, billable
  ) VALUES (
    v_ro.branch_id, v_ro.production_order_id, v_ro.product_id, v_ro.sub_product_id,
    v_actual, 'pending_reinspection',
    'Rework completed (Cycle ' || v_ro.rework_cycle || ') from order ' || v_ro.id
      || '. Original batch: ' || v_ro.finished_goods_id
      || '. Reason: ' || COALESCE(v_ro.rework_reason, 'N/A'),
    auth.uid(),
    v_batch_number,
    FALSE
  ) RETURNING id INTO v_fg_id;

  -- Mark rework order as completed
  UPDATE public.rework_orders
  SET status = 'completed',
      completed_finished_goods_id = v_fg_id,
      completed_by = auth.uid(),
      completed_at = NOW()
  WHERE id = p_rework_order_id;

  -- Activity log: REWORK_COMPLETED
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_ro.branch_id, v_ro.product_id, 'REWORK_COMPLETED',
    'Rework completed: ' || v_actual || ' units of ' || COALESCE(v_product_name, 'Unknown')
      || ' (Cycle ' || v_ro.rework_cycle || ') — sent to QA for reinspection',
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'rework_order_id', p_rework_order_id,
      'new_finished_goods_id', v_fg_id,
      'batch_number', v_batch_number,
      'rework_qty', v_actual,
      'rework_cycle', v_ro.rework_cycle,
      'product_name', v_product_name
    )
  );

  -- Activity log: REWORK_SENT_TO_QA
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_ro.branch_id, v_ro.product_id, 'REWORK_SENT_TO_QA',
    'Rework batch ' || v_batch_number || ' sent to QA for reinspection',
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'rework_order_id', p_rework_order_id,
      'finished_goods_id', v_fg_id,
      'batch_number', v_batch_number,
      'rework_qty', v_actual,
      'rework_cycle', v_ro.rework_cycle
    )
  );

  -- Notification to QA: reworked batch ready for reinspection
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_ro.branch_id,
    'production_completed',
    'Rework Ready for Reinspection — ' || COALESCE(v_product_name, 'Unknown'),
    'Batch ' || v_batch_number || ': ' || v_actual || ' reworked units'
      || ' (Cycle ' || v_ro.rework_cycle || ') ready for QA reinspection.'
      || ' Original reason: ' || COALESCE(v_ro.rework_reason, 'N/A'),
    v_fg_id,
    'quality'
  );

  RETURN jsonb_build_object(
    'success', true,
    'rework_order_id', p_rework_order_id,
    'status', 'completed',
    'finished_goods_id', v_fg_id,
    'batch_number', v_batch_number,
    'rework_qty', v_actual,
    'rework_cycle', v_ro.rework_cycle,
    'message', 'Rework completed. Reworked quantity sent to QA for reinspection.'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 5. Replace process_qa_result — handle pending_reinspection,
--    rework-again, and split pass/rework/fail
-- ════════════════════════════════════════════════════════════════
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
    -- Find the rework order that created this finished_goods batch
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

    -- Activity log: QA_APPROVED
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

    -- Activity log: QA_REINSPECTION_COMPLETED (if reinspection)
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

  -- === CASE 2: Partial pass + rework (rework-again) ===
  -- Split: passed portion goes to approved_stock, rework portion creates new rework order
  IF p_passed_qty > 0 THEN
    -- Approve the passed portion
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

    -- Activity log: QA_APPROVED (partial)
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
    -- All rework, no pass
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

  -- Activity log: REWORK_CREATED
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

  -- Notify production about new rework task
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

  -- Activity log: QA_REINSPECTION_COMPLETED (if reinspection with rework)
  IF v_fg.qa_status = 'pending_reinspection' THEN
    INSERT INTO public.activity_logs (
      branch_id, product_id, action, description, user_id, user_name, user_role, metadata
    ) VALUES (
      v_fg.branch_id, v_fg.product_id, 'QA_REINSPECTION_COMPLETED',
      'Reinspection completed: ' || COALESCE(v_fg.batch_number, 'N/A')
        || ' — ' || p_passed_qty || ' passed, ' || p_rework_qty
        || ' returned for rework (Cycle ' || v_rework_cycle || ')',
      auth.uid(),
      COALESCE(v_user.email, 'unknown'),
      COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
      jsonb_build_object(
        'finished_goods_id', p_finished_goods_id,
        'batch_number', v_fg.batch_number,
        'passed_qty', p_passed_qty,
        'rework_qty', p_rework_qty,
        'rework_cycle', v_rework_cycle,
        'new_rework_order_id', v_new_rework_order_id
      )
    );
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

-- ════════════════════════════════════════════════════════════════
-- 6. Replace reject_finished_goods — add production notification
-- ════════════════════════════════════════════════════════════════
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
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'status', 'rejected',
    'rework_order_id', v_rework_id,
    'rework_qty', p_rework_qty
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 7. Replace rework_orders_view — include batch numbers and cycle info
-- ════════════════════════════════════════════════════════════════
DROP VIEW IF EXISTS public.rework_orders_view;

CREATE VIEW public.rework_orders_view AS
SELECT
  ro.*,
  p.name AS product_name,
  p.unit AS product_unit,
  sp.name AS sub_product_name,
  po.quantity AS order_quantity,
  fg.qa_status AS original_qa_status,
  fg.batch_number AS original_batch_number,
  fg.notes AS original_notes,
  cfg.qa_status AS reworked_qa_status,
  cfg.batch_number AS reworked_batch_number,
  cfg.quantity AS reworked_quantity,
  creator.email AS created_by_email,
  completer.email AS completed_by_email
FROM public.rework_orders ro
JOIN public.products p ON p.id = ro.product_id
LEFT JOIN public.sub_products sp ON sp.id = ro.sub_product_id
JOIN public.production_orders po ON po.id = ro.production_order_id
JOIN public.finished_goods fg ON fg.id = ro.finished_goods_id
LEFT JOIN public.finished_goods cfg ON cfg.id = ro.completed_finished_goods_id
LEFT JOIN auth.users creator ON creator.id = ro.created_by
LEFT JOIN auth.users completer ON completer.id = ro.completed_by;

-- ════════════════════════════════════════════════════════════════
-- 8. Replace review_rejected_stock — preserve existing
-- ════════════════════════════════════════════════════════════════
-- (Already implemented in Process 19, no changes needed)
