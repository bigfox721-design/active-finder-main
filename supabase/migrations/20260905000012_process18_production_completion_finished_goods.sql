-- Process 18: Production Completion to Finished Goods and QA Pending
-- Connects Production Order + Material Issue to Production Batch completion,
-- Finished Goods with batch tracking, and QA queue.

-- ════════════════════════════════════════════════════════════════
-- 1. Add production_status + production_started_at to production_orders
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS production_status TEXT NOT NULL DEFAULT 'planned'
    CHECK (production_status IN ('planned', 'in_production', 'completed', 'cancelled')),
  ADD COLUMN IF NOT EXISTS production_started_at TIMESTAMPTZ;

-- Backfill existing orders
UPDATE public.production_orders
SET production_status = 'completed', production_started_at = created_at
WHERE status = 'completed';

UPDATE public.production_orders
SET production_status = 'in_production', production_started_at = created_at
WHERE status = 'material_issued';

UPDATE public.production_orders
SET production_status = 'cancelled'
WHERE status = 'cancelled';

-- ════════════════════════════════════════════════════════════════
-- 2. Add batch_number + billable to finished_goods
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.finished_goods
  ADD COLUMN IF NOT EXISTS batch_number TEXT,
  ADD COLUMN IF NOT EXISTS billable BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_finished_goods_batch_number
  ON public.finished_goods(batch_number) WHERE batch_number IS NOT NULL;

-- Backfill batch numbers for existing finished goods
DO $$
DECLARE
  rec RECORD;
  v_seq INT := 0;
  v_date TEXT;
BEGIN
  FOR rec IN
    SELECT fg.id, fg.created_at
    FROM public.finished_goods fg
    WHERE fg.batch_number IS NULL
    ORDER BY fg.created_at
  LOOP
    v_seq := v_seq + 1;
    v_date := TO_CHAR(rec.created_at, 'YYYYMMDD');
    UPDATE public.finished_goods
    SET batch_number = 'BATCH-' || v_date || '-' || LPAD(v_seq::TEXT, 4, '0')
    WHERE id = rec.id;
  END LOOP;
END $$;

-- ════════════════════════════════════════════════════════════════
-- 3. RPC: Generate batch number
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.generate_batch_number()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date TEXT;
  v_next INT;
BEGIN
  v_date := TO_CHAR(NOW(), 'YYYYMMDD');

  SELECT COALESCE(MAX(
    (regexp_replace(batch_number, '^BATCH-' || v_date || '-', ''))::INT
  ), 0) + 1
  INTO v_next
  FROM public.finished_goods
  WHERE batch_number LIKE 'BATCH-' || v_date || '-%';

  RETURN 'BATCH-' || v_date || '-' || LPAD(v_next::TEXT, 4, '0');
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 4. RPC: Start production (material_issued → in_production)
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.start_production(
  p_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order RECORD;
BEGIN
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status = 'material_issued'
    AND material_status = 'fully_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found, not in material_issued status, or materials not fully issued';
  END IF;

  UPDATE public.production_orders
  SET production_status = 'in_production',
      production_started_at = NOW(),
      updated_at = NOW()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'production_status', 'in_production',
    'started_at', NOW()
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 5. Rewrite complete_production_order → batch tracking + billable + QA notification
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.complete_production_order(
  p_order_id UUID,
  p_actual_qty INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order RECORD;
  v_batch_number TEXT;
  v_fg_id UUID;
  v_variance INT;
  v_yield_pct NUMERIC;
BEGIN
  -- 1. Validate order exists and is eligible
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status = 'material_issued'
    AND material_status = 'fully_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found, not in material_issued status, or materials not fully issued';
  END IF;

  -- 2. Validate actual quantity
  IF p_actual_qty <= 0 THEN
    RAISE EXCEPTION 'Actual quantity must be greater than 0';
  END IF;

  IF p_actual_qty > v_order.quantity THEN
    RAISE EXCEPTION 'Actual quantity (%) cannot exceed planned quantity (%)', p_actual_qty, v_order.quantity;
  END IF;

  -- 3. Prevent duplicate completion
  IF EXISTS (
    SELECT 1 FROM public.finished_goods
    WHERE production_order_id = p_order_id
  ) THEN
    RAISE EXCEPTION 'This production order has already been completed. Finished goods already exist.';
  END IF;

  -- 4. Generate batch number
  v_batch_number := public.generate_batch_number();

  -- 5. Create finished goods (QA Pending, Billable = FALSE)
  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, notes, produced_by, batch_number, billable
  ) VALUES (
    v_order.branch_id, p_order_id, v_order.product_id, v_order.sub_product_id,
    p_actual_qty, 'pending', p_notes, auth.uid(), v_batch_number, FALSE
  ) RETURNING id INTO v_fg_id;

  -- 6. Update production order to completed
  v_variance := p_actual_qty - v_order.quantity;
  v_yield_pct := ROUND((p_actual_qty::NUMERIC / v_order.quantity) * 100, 1);

  UPDATE public.production_orders
  SET status = 'completed',
      actual_qty = p_actual_qty,
      production_status = 'completed',
      notes = COALESCE(p_notes, notes),
      updated_at = NOW()
  WHERE id = p_order_id;

  -- 7. Send notification to QA team
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, is_read
  ) VALUES (
    v_order.branch_id,
    'production_completed',
    'Production Batch Ready for QA',
    'Production batch ' || v_batch_number || ' is ready for Quality Inspection.\n\n'
      || 'Product: ' || (SELECT name FROM public.products WHERE id = v_order.product_id) || E'\n'
      || 'Planned: ' || v_order.quantity || E'\n'
      || 'Actual: ' || p_actual_qty || E'\n'
      || 'Variance: ' || v_variance || E'\n'
      || 'Yield: ' || v_yield_pct || '%',
    v_fg_id,
    FALSE
  );

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'finished_goods_id', v_fg_id,
    'batch_number', v_batch_number,
    'planned_qty', v_order.quantity,
    'actual_qty', p_actual_qty,
    'variance', v_variance,
    'yield_pct', v_yield_pct,
    'status', 'completed',
    'qa_status', 'pending',
    'billable', false
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 6. Update process_qa_result to set billable = TRUE on approval
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.process_qa_result(
  p_finished_goods_id UUID,
  p_passed_qty INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fg RECORD;
  v_product_name TEXT;
BEGIN
  SELECT * INTO v_fg
  FROM public.finished_goods
  WHERE id = p_finished_goods_id
    AND qa_status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Finished goods batch not found or not in pending status';
  END IF;

  IF p_passed_qty <= 0 OR p_passed_qty > v_fg.quantity THEN
    RAISE EXCEPTION 'Passed quantity must be between 1 and %', v_fg.quantity;
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_fg.product_id;

  -- Mark as passed + billable = TRUE
  UPDATE public.finished_goods
  SET qa_status = 'passed', billable = TRUE
  WHERE id = p_finished_goods_id;

  -- Create approved stock entry (for billing gate)
  INSERT INTO public.approved_stock (
    branch_id, finished_goods_id, product_id, quantity
  ) VALUES (
    v_fg.branch_id, p_finished_goods_id, v_fg.product_id, p_passed_qty
  );

  -- Create activity log
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_fg.branch_id, v_fg.product_id, 'QA_APPROVED',
    'Batch approved: ' || COALESCE(v_fg.batch_number, 'N/A') || ' (' || p_passed_qty || ' units)',
    auth.uid(),
    (SELECT email FROM auth.users WHERE id = auth.uid()),
    jsonb_build_object(
      'finished_goods_id', p_finished_goods_id,
      'batch_number', v_fg.batch_number,
      'passed_qty', p_passed_qty,
      'product_name', v_product_name
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'batch_number', v_fg.batch_number,
    'passed_qty', p_passed_qty,
    'status', 'passed'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 7. Record sale approved → enforce billable check
-- ════════════════════════════════════════════════════════════════
-- The existing record_sale_approved already checks approved_stock.
-- Since billable is only TRUE after QA approval, this is implicitly enforced.
-- No change needed — just documenting the enforcement chain:
--   finished_goods.billable = TRUE (only after QA)
--   approved_stock entry (only after QA)
--   record_sale_approved checks approved_stock quantity

-- ════════════════════════════════════════════════════════════════
-- 8. Verify reject_finished_goods does NOT set billable
-- ════════════════════════════════════════════════════════════════
-- reject_finished_goods only sets qa_status = 'rejected', does not touch billable.
-- Since billable defaults to FALSE and is only set to TRUE in process_qa_result,
-- rejected batches remain non-billable. No change needed.
