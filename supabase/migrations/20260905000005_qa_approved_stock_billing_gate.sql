-- Process 9: QA Result → Approved Finished Stock → Accounts Billing Gate
-- Creates approved_stock table, process_qa_result RPC, and record_sale_approved RPC

-- 1. Approved Stock table (QA-approved quantities available for billing)
CREATE TABLE IF NOT EXISTS public.approved_stock (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  finished_goods_id UUID NOT NULL REFERENCES public.finished_goods(id) ON DELETE CASCADE,
  quantity INT NOT NULL CHECK (quantity > 0),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approved_stock_branch ON public.approved_stock(branch_id);
CREATE INDEX IF NOT EXISTS idx_approved_stock_product ON public.approved_stock(product_id);
CREATE INDEX IF NOT EXISTS idx_approved_stock_fg ON public.approved_stock(finished_goods_id);

ALTER TABLE public.approved_stock ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all approved_stock" ON public.approved_stock;
CREATE POLICY "auth all approved_stock"
  ON public.approved_stock FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 2. RPC: Process QA result — approve passed qty into approved_stock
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
BEGIN
  SELECT * INTO v_fg
  FROM public.finished_goods
  WHERE id = p_finished_goods_id
    AND qa_status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Finished goods batch not found or not in pending status';
  END IF;

  IF p_passed_qty <= 0 THEN
    RAISE EXCEPTION 'Passed quantity must be greater than 0';
  END IF;

  IF p_passed_qty > v_fg.quantity THEN
    RAISE EXCEPTION 'Passed quantity (%) cannot exceed produced quantity (%)', p_passed_qty, v_fg.quantity;
  END IF;

  -- Update finished_goods qa_status to passed
  UPDATE public.finished_goods
  SET qa_status = 'passed', notes = COALESCE(notes, '') || E'\nQA Approved: ' || p_passed_qty || ' units'
  WHERE id = p_finished_goods_id;

  -- Insert approved quantity into approved_stock
  INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity)
  VALUES (v_fg.branch_id, v_fg.product_id, p_finished_goods_id, p_passed_qty);

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'approved_qty', p_passed_qty,
    'status', 'passed'
  );
END;
$$;

-- 3. RPC: Reject a finished goods batch (no stock added)
CREATE OR REPLACE FUNCTION public.reject_finished_goods(
  p_finished_goods_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fg RECORD;
BEGIN
  SELECT * INTO v_fg
  FROM public.finished_goods
  WHERE id = p_finished_goods_id
    AND qa_status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Finished goods batch not found or not in pending status';
  END IF;

  UPDATE public.finished_goods
  SET qa_status = 'rejected',
      notes = COALESCE(notes, '') || E'\nQA Rejected: ' || COALESCE(p_reason, 'No reason provided')
  WHERE id = p_finished_goods_id;

  RETURN jsonb_build_object(
    'success', true,
    'finished_goods_id', p_finished_goods_id,
    'status', 'rejected'
  );
END;
$$;

-- 4. RPC: Record sale against approved stock (billing gate)
CREATE OR REPLACE FUNCTION public.record_sale_approved(
  p_product_id UUID,
  p_quantity INT,
  p_branch_id UUID,
  p_sale_date DATE DEFAULT CURRENT_DATE,
  p_reference_no TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_approved INT;
  v_new_stock INT;
BEGIN
  -- Sum approved stock for this product+branch
  SELECT COALESCE(SUM(quantity), 0) INTO v_total_approved
  FROM public.approved_stock
  WHERE product_id = p_product_id
    AND branch_id = p_branch_id;

  IF v_total_approved < p_quantity THEN
    RAISE EXCEPTION 'Insufficient QA-approved stock: have % approved, need %. Only QA-approved products can be billed.', v_total_approved, p_quantity;
  END IF;

  -- Deduct from approved_stock (FIFO: oldest first)
  DECLARE
    v_remaining INT := p_quantity;
    v_row RECORD;
  BEGIN
    FOR v_row IN
      SELECT id, quantity
      FROM public.approved_stock
      WHERE product_id = p_product_id AND branch_id = p_branch_id
      ORDER BY approved_at ASC
      FOR UPDATE
    LOOP
      IF v_remaining <= 0 THEN EXIT; END IF;
      IF v_row.quantity <= v_remaining THEN
        v_remaining := v_remaining - v_row.quantity;
        DELETE FROM public.approved_stock WHERE id = v_row.id;
      ELSE
        UPDATE public.approved_stock
        SET quantity = quantity - v_remaining
        WHERE id = v_row.id;
        v_remaining := 0;
      END IF;
    END LOOP;
  END;

  -- Also deduct from inventory (keeping inventory in sync)
  UPDATE public.inventory
  SET quantity = quantity - p_quantity, updated_at = NOW()
  WHERE product_id = p_product_id AND branch_id = p_branch_id;

  -- Record sale entry
  INSERT INTO public.sales_entries (branch_id, product_id, quantity, sale_date, reference_no, created_by)
  VALUES (p_branch_id, p_product_id, p_quantity, p_sale_date, p_reference_no, auth.uid());

  RETURN jsonb_build_object(
    'success', true,
    'approved_remaining', v_total_approved - p_quantity,
    'quantity_sold', p_quantity
  );
END;
$$;

-- 5. View: Sum of approved stock per product per branch
CREATE OR REPLACE VIEW public.approved_stock_summary AS
SELECT
  branch_id,
  product_id,
  SUM(quantity) AS approved_qty
FROM public.approved_stock
GROUP BY branch_id, product_id;
