-- Process 12: QA Rework → Production → QA Again
-- Creates rework_orders table, updates reject RPC, adds rework completion RPC.

-- 1. Rework Orders table
CREATE TABLE IF NOT EXISTS public.rework_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  finished_goods_id UUID NOT NULL REFERENCES public.finished_goods(id) ON DELETE CASCADE,
  production_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  original_qty INT NOT NULL,
  rework_qty INT NOT NULL CHECK (rework_qty > 0),
  rework_reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'completed')),
  completed_finished_goods_id UUID REFERENCES public.finished_goods(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  completed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_rework_orders_branch ON public.rework_orders(branch_id);
CREATE INDEX IF NOT EXISTS idx_rework_orders_status ON public.rework_orders(status);
CREATE INDEX IF NOT EXISTS idx_rework_orders_fg ON public.rework_orders(finished_goods_id);
CREATE INDEX IF NOT EXISTS idx_rework_orders_product ON public.rework_orders(product_id);

ALTER TABLE public.rework_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all rework_orders" ON public.rework_orders;
CREATE POLICY "auth all rework_orders"
  ON public.rework_orders FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 2. Update reject_finished_goods RPC to accept rework_qty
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

  -- Mark finished goods as rejected
  UPDATE public.finished_goods
  SET qa_status = 'rejected',
      notes = COALESCE(notes, '') || E'\nQA Rejected: ' || COALESCE(p_reason, 'No reason provided')
        || CASE WHEN p_rework_qty > 0 THEN E'\nRework ordered: ' || p_rework_qty || ' units' ELSE '' END
  WHERE id = p_finished_goods_id;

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

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'status', 'rejected',
    'rework_order_id', v_rework_id,
    'rework_qty', p_rework_qty
  );
END;
$$;

-- 3. RPC: Start rework (mark rework order as in_progress)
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
BEGIN
  SELECT * INTO v_ro
  FROM public.rework_orders
  WHERE id = p_rework_order_id AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rework order not found or not in pending status';
  END IF;

  UPDATE public.rework_orders
  SET status = 'in_progress'
  WHERE id = p_rework_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'rework_order_id', p_rework_order_id,
    'status', 'in_progress'
  );
END;
$$;

-- 4. RPC: Complete rework → create new finished_goods entry for QA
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

-- 5. View: Rework orders with product info
CREATE OR REPLACE VIEW public.rework_orders_view AS
SELECT
  ro.*,
  p.name AS product_name,
  p.unit AS product_unit,
  sp.name AS sub_product_name,
  po.quantity AS order_quantity,
  fg.qa_status AS original_qa_status,
  fg.notes AS original_notes,
  cfg.qa_status AS reworked_qa_status
FROM public.rework_orders ro
JOIN public.products p ON p.id = ro.product_id
LEFT JOIN public.sub_products sp ON sp.id = ro.sub_product_id
JOIN public.production_orders po ON po.id = ro.production_order_id
JOIN public.finished_goods fg ON fg.id = ro.finished_goods_id
LEFT JOIN public.finished_goods cfg ON cfg.id = ro.completed_finished_goods_id;
