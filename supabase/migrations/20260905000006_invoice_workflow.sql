-- Process 10: Invoice Workflow — Draft → Confirm → Approved Stock Deduction
-- Two-step: create draft invoice first, then confirm to deduct from approved_stock.

-- 1. Add status column to sales_entries (draft / confirmed / cancelled)
--    Existing rows default to 'confirmed' for backward compatibility.
ALTER TABLE public.sales_entries
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'confirmed';

-- 2. Modify record_sale_approved: create DRAFT invoice, no stock deduction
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
  v_sale_id UUID;
BEGIN
  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be greater than 0';
  END IF;

  -- Sum approved stock for this product+branch
  SELECT COALESCE(SUM(quantity), 0) INTO v_total_approved
  FROM public.approved_stock
  WHERE product_id = p_product_id
    AND branch_id = p_branch_id;

  IF v_total_approved < p_quantity THEN
    RAISE EXCEPTION 'Insufficient QA-approved stock: have % approved, need %. Only QA-approved products can be billed.', v_total_approved, p_quantity;
  END IF;

  -- Insert DRAFT sale entry (stock NOT deducted yet)
  INSERT INTO public.sales_entries (branch_id, product_id, quantity, sale_date, reference_no, created_by, status)
  VALUES (p_branch_id, p_product_id, p_quantity, p_sale_date, p_reference_no, auth.uid(), 'draft')
  RETURNING id INTO v_sale_id;

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', v_sale_id,
    'status', 'draft',
    'approved_remaining', v_total_approved,
    'message', 'Draft invoice created. Confirm to deduct from approved stock.'
  );
END;
$$;

-- 3. RPC: Confirm invoice — deduct from approved_stock + inventory, set status=confirmed
CREATE OR REPLACE FUNCTION public.confirm_invoice(
  p_sale_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_total_approved INT;
  v_remaining INT;
  v_row RECORD;
BEGIN
  -- Lock the sale row, verify it is draft
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or already confirmed/cancelled (id: %)', p_sale_id;
  END IF;

  -- Re-check approved stock at confirmation time
  SELECT COALESCE(SUM(quantity), 0) INTO v_total_approved
  FROM public.approved_stock
  WHERE product_id = v_sale.product_id
    AND branch_id = v_sale.branch_id;

  IF v_total_approved < v_sale.quantity THEN
    RAISE EXCEPTION 'Insufficient QA-approved stock at confirmation: have % approved, need %. Stock may have been used by another invoice.', v_total_approved, v_sale.quantity;
  END IF;

  -- Deduct from approved_stock (FIFO: oldest first)
  v_remaining := v_sale.quantity;
  FOR v_row IN
    SELECT id, quantity
    FROM public.approved_stock
    WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id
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

  -- Also deduct from inventory (keep inventory in sync)
  UPDATE public.inventory
  SET quantity = quantity - v_sale.quantity, updated_at = NOW()
  WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id;

  -- Mark invoice as confirmed
  UPDATE public.sales_entries
  SET status = 'confirmed'
  WHERE id = p_sale_id;

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'confirmed',
    'quantity_sold', v_sale.quantity,
    'approved_remaining', v_total_approved - v_sale.quantity
  );
END;
$$;

-- 4. RPC: Cancel draft invoice
CREATE OR REPLACE FUNCTION public.cancel_invoice(
  p_sale_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
BEGIN
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or already confirmed/cancelled (id: %)', p_sale_id;
  END IF;

  UPDATE public.sales_entries
  SET status = 'cancelled'
  WHERE id = p_sale_id;

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'cancelled'
  );
END;
$$;

-- 5. View: Invoice summary by status per branch
CREATE OR REPLACE VIEW public.invoice_summary AS
SELECT
  branch_id,
  product_id,
  status,
  COUNT(*) AS invoice_count,
  SUM(quantity) AS total_qty
FROM public.sales_entries
GROUP BY branch_id, product_id, status;
