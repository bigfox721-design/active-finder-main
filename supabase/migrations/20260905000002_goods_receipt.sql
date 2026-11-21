-- Process 5: Goods Receipt → Raw Material Stock
-- Adds received_qty tracking, receipt history table, and partial receipt RPC

-- 1. Add received_qty column to purchase_requests
ALTER TABLE public.purchase_requests
  ADD COLUMN IF NOT EXISTS received_qty INT NOT NULL DEFAULT 0;

-- 2. Raw material receipt history table
CREATE TABLE IF NOT EXISTS public.raw_material_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  purchase_request_id UUID NOT NULL REFERENCES public.purchase_requests(id) ON DELETE CASCADE,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  quantity_received INT NOT NULL CHECK (quantity_received > 0),
  received_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_raw_material_receipts_pr ON public.raw_material_receipts(purchase_request_id);
CREATE INDEX IF NOT EXISTS idx_raw_material_receipts_material ON public.raw_material_receipts(raw_material_id);
CREATE INDEX IF NOT EXISTS idx_raw_material_receipts_branch ON public.raw_material_receipts(branch_id);

ALTER TABLE public.raw_material_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all raw_material_receipts" ON public.raw_material_receipts;
CREATE POLICY "auth all raw_material_receipts"
  ON public.raw_material_receipts FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 3. RPC: Receive goods against a purchase request (supports partial receipt)
CREATE OR REPLACE FUNCTION public.receive_purchase_goods(
  p_request_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request RECORD;
  v_remaining INT;
  v_new_received INT;
BEGIN
  -- Fetch the request (must be approved, purchased, or partially received)
  SELECT * INTO v_request
  FROM public.purchase_requests
  WHERE id = p_request_id
    AND status IN ('approved', 'purchased', 'received')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not in a receivable status';
  END IF;

  -- Validate quantity
  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than 0';
  END IF;

  -- Calculate remaining
  v_remaining := v_request.quantity - COALESCE(v_request.received_qty, 0);
  IF v_remaining <= 0 THEN
    RAISE EXCEPTION 'This purchase request has already been fully received';
  END IF;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Cannot receive % — only % remaining to receive', p_quantity, v_remaining;
  END IF;

  v_new_received := COALESCE(v_request.received_qty, 0) + p_quantity;

  -- Update raw_material_stock (the stock table used by the UI)
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_request.raw_material_id, v_request.branch_id, p_quantity)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET quantity = public.raw_material_stock.quantity + p_quantity;

  -- Also update raw_inventory (legacy table used by mark_received)
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_request.branch_id, v_request.raw_material_id, p_quantity)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET quantity = public.raw_inventory.quantity + p_quantity;

  -- Record receipt history
  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id, quantity_received, received_by, notes
  ) VALUES (
    v_request.branch_id, p_request_id, v_request.raw_material_id, p_quantity, auth.uid(), p_notes
  );

  -- Update purchase request
  UPDATE public.purchase_requests
  SET received_qty = v_new_received,
      status = CASE WHEN v_new_received >= v_request.quantity THEN 'received' ELSE 'purchased' END,
      received_at = CASE WHEN v_new_received >= v_request.quantity THEN NOW() ELSE received_at END,
      updated_at = NOW()
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'quantity_received', p_quantity,
    'total_received', v_new_received,
    'remaining', v_request.quantity - v_new_received
  );
END;
$$;
