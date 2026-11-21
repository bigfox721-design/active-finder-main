-- Process 7: Production Completion → Finished Goods → QA Pending
-- Adds finished_goods table, actual_qty to production_orders, and completion RPC

-- 1. Add actual_qty to production_orders
ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS actual_qty INT;

-- 2. Finished Goods table (QA Pending batches)
CREATE TABLE IF NOT EXISTS public.finished_goods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  production_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  qa_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (qa_status IN ('pending', 'passed', 'rejected')),
  notes TEXT,
  produced_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  produced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_finished_goods_branch ON public.finished_goods(branch_id);
CREATE INDEX IF NOT EXISTS idx_finished_goods_status ON public.finished_goods(qa_status);
CREATE INDEX IF NOT EXISTS idx_finished_goods_product ON public.finished_goods(product_id);
CREATE INDEX IF NOT EXISTS idx_finished_goods_order ON public.finished_goods(production_order_id);

ALTER TABLE public.finished_goods ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all finished_goods" ON public.finished_goods;
CREATE POLICY "auth all finished_goods"
  ON public.finished_goods FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 3. RPC: Complete a production order and create finished goods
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
BEGIN
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status = 'material_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found or not in material_issued status';
  END IF;

  IF p_actual_qty <= 0 THEN
    RAISE EXCEPTION 'Actual quantity must be greater than 0';
  END IF;

  -- Update production order
  UPDATE public.production_orders
  SET status = 'completed',
      actual_qty = p_actual_qty,
      notes = COALESCE(p_notes, notes),
      updated_at = NOW()
  WHERE id = p_order_id;

  -- Create finished goods (QA Pending)
  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, notes, produced_by
  ) VALUES (
    v_order.branch_id, p_order_id, v_order.product_id, v_order.sub_product_id,
    p_actual_qty, 'pending', p_notes, auth.uid()
  );

  -- Create production entry record for the day
  INSERT INTO public.production_entries (
    branch_id, product_id, entry_date, target_qty, completed_qty, notes, created_by
  ) VALUES (
    v_order.branch_id, v_order.product_id, CURRENT_DATE,
    v_order.quantity, p_actual_qty,
    'Production Order #' || LEFT(p_order_id::text, 8),
    auth.uid()
  )
  ON CONFLICT (product_id, entry_date)
  DO UPDATE SET
    completed_qty = production_entries.completed_qty + p_actual_qty,
    notes = COALESCE(production_entries.notes, '') || E'\n' || 'Production Order #' || LEFT(p_order_id::text, 8),
    updated_at = NOW();

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'actual_qty', p_actual_qty,
    'status', 'completed',
    'qa_status', 'pending'
  );
END;
$$;
