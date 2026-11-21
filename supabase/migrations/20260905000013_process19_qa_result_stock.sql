-- Process 19: QA Result → Approved, Rejected, and Reworked Stock
-- Adds rejected_stock table, enhances reject/complete_rework RPCs with
-- activity_logs + notifications, and adds manager review for rejected stock.

-- ════════════════════════════════════════════════════════════════
-- 1. Rejected Stock table
-- ════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.rejected_stock (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  finished_goods_id UUID NOT NULL REFERENCES public.finished_goods(id) ON DELETE CASCADE,
  production_order_id UUID REFERENCES public.production_orders(id) ON DELETE SET NULL,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  batch_number TEXT,
  quantity INT NOT NULL,
  rejection_reason TEXT,
  rework_qty INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewed', 'disposed')),
  manager_decision TEXT,
  manager_notes TEXT,
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rejected_stock_branch ON public.rejected_stock(branch_id);
CREATE INDEX IF NOT EXISTS idx_rejected_stock_status ON public.rejected_stock(status);
CREATE INDEX IF NOT EXISTS idx_rejected_stock_product ON public.rejected_stock(product_id);
CREATE INDEX IF NOT EXISTS idx_rejected_stock_fg ON public.rejected_stock(finished_goods_id);

ALTER TABLE public.rejected_stock ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all rejected_stock" ON public.rejected_stock;
CREATE POLICY "auth all rejected_stock"
  ON public.rejected_stock FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ════════════════════════════════════════════════════════════════
-- 2. Replace reject_finished_goods RPC
--    Now: creates rejected_stock entry + activity_logs + notification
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

  -- Get user info for audit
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
      rework_reason, status, created_by
    ) VALUES (
      v_fg.branch_id, p_finished_goods_id, v_fg.production_order_id,
      v_fg.product_id, v_fg.sub_product_id, v_fg.quantity, p_rework_qty,
      p_reason, 'pending', auth.uid()
    ) RETURNING id INTO v_rework_id;
  END IF;

  -- Activity log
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
-- 3. Replace complete_rework RPC
--    Now: creates activity_logs + notification back to QA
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

  SELECT name INTO v_product_name FROM public.products WHERE id = v_ro.product_id;

  -- Get user info for audit
  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  -- Create new finished_goods entry with qa_status='pending' for re-inspection
  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, notes, produced_by
  ) VALUES (
    v_ro.branch_id, v_ro.production_order_id, v_ro.product_id, v_ro.sub_product_id,
    v_actual, 'pending',
    'Rework completed from order ' || v_ro.id || '. Original batch: ' || v_ro.finished_goods_id,
    auth.uid()
  ) RETURNING id INTO v_fg_id;

  -- Mark rework order as completed
  UPDATE public.rework_orders
  SET status = 'completed',
      completed_finished_goods_id = v_fg_id,
      completed_by = auth.uid(),
      completed_at = NOW()
  WHERE id = p_rework_order_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_ro.branch_id, v_ro.product_id, 'REWORK_COMPLETED',
    'Rework completed: ' || v_actual || ' units of ' || COALESCE(v_product_name, 'Unknown')
      || ' — sent back to QA for re-inspection',
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'rework_order_id', p_rework_order_id,
      'new_finished_goods_id', v_fg_id,
      'rework_qty', v_actual,
      'product_name', v_product_name
    )
  );

  -- Notification to QA team: reworked batch ready for re-inspection
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_ro.branch_id,
    'production_completed',
    'Rework Completed — ' || COALESCE(v_product_name, 'Unknown'),
    v_actual || ' reworked units of ' || COALESCE(v_product_name, 'Unknown')
      || ' sent back to QA for re-inspection.',
    v_fg_id,
    'quality'
  );

  RETURN jsonb_build_object(
    'success', true,
    'rework_order_id', p_rework_order_id,
    'status', 'completed',
    'finished_goods_id', v_fg_id,
    'rework_qty', v_actual,
    'message', 'Rework completed. Reworked quantity sent to QA for re-inspection.'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 4. RPC: Manager review rejected stock
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.review_rejected_stock(
  p_rejected_stock_id UUID,
  p_decision TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rs RECORD;
  v_user RECORD;
BEGIN
  IF p_decision NOT IN ('approved_for_rework', 'disposed', 'returned_to_stock') THEN
    RAISE EXCEPTION 'Invalid decision. Must be: approved_for_rework, disposed, or returned_to_stock';
  END IF;

  SELECT * INTO v_rs
  FROM public.rejected_stock
  WHERE id = p_rejected_stock_id
    AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rejected stock entry not found or already reviewed';
  END IF;

  -- Get user info for audit
  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  -- Update rejected stock status
  UPDATE public.rejected_stock
  SET status = 'reviewed',
      manager_decision = p_decision,
      manager_notes = p_notes,
      reviewed_by = auth.uid(),
      reviewed_at = NOW()
  WHERE id = p_rejected_stock_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_rs.branch_id, v_rs.product_id, 'REJECTED_STOCK_REVIEWED',
    'Rejected stock reviewed: Batch ' || COALESCE(v_rs.batch_number, 'N/A')
      || ' — Decision: ' || p_decision,
    auth.uid(),
    COALESCE(v_user.email, 'unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'rejected_stock_id', p_rejected_stock_id,
      'batch_number', v_rs.batch_number,
      'decision', p_decision,
      'notes', p_notes,
      'product_name', (SELECT name FROM public.products WHERE id = v_rs.product_id)
    )
  );

  -- Notification to quality team about manager decision
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    v_rs.branch_id,
    'quality_check',
    'Rejected Stock Reviewed — ' || p_decision,
    'Batch ' || COALESCE(v_rs.batch_number, 'N/A')
      || ' reviewed by manager. Decision: ' || p_decision
      || CASE WHEN p_notes IS NOT NULL THEN '. Notes: ' || p_notes ELSE '' END,
    p_rejected_stock_id,
    'quality'
  );

  RETURN jsonb_build_object(
    'success', true,
    'rejected_stock_id', p_rejected_stock_id,
    'status', 'reviewed',
    'decision', p_decision
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 5. View: Rejected stock with product info
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.rejected_stock_view AS
SELECT
  rs.*,
  p.name AS product_name,
  p.unit AS product_unit,
  sp.name AS sub_product_name,
  fg.qa_status AS original_qa_status,
  fg.notes AS original_notes,
  reviewer.email AS reviewed_by_email
FROM public.rejected_stock rs
JOIN public.products p ON p.id = rs.product_id
LEFT JOIN public.sub_products sp ON sp.id = rs.sub_product_id
LEFT JOIN public.finished_goods fg ON fg.id = rs.finished_goods_id
LEFT JOIN auth.users reviewer ON reviewer.id = rs.reviewed_by;
