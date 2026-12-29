-- Remove the purchase-request approval gate for purchase order creation.
-- A received (pending) purchase request can be converted to a purchase order
-- directly. Approved and already-purchased requests remain eligible so
-- historical/in-flight workflows continue to work.

CREATE OR REPLACE FUNCTION public.create_purchase_order(
  p_purchase_request_id UUID,
  p_supplier_id UUID,
  p_quantity INT,
  p_unit_price NUMERIC DEFAULT 0,
  p_tax_percent NUMERIC DEFAULT 0,
  p_expected_delivery_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pr RECORD;
  v_po_id UUID;
  v_po_number TEXT;
  v_total NUMERIC;
  v_total_ordered INT;
  v_remaining INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can create purchase orders';
  END IF;

  -- Allow purchase orders for newly received (pending) requests without approval.
  SELECT * INTO v_pr
  FROM public.purchase_requests
  WHERE id = p_purchase_request_id
    AND status IN ('pending', 'approved', 'purchased')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not eligible for purchase order (id: %)', p_purchase_request_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers WHERE id = p_supplier_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Supplier not found or inactive (id: %)', p_supplier_id;
  END IF;

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Order quantity must be greater than 0';
  END IF;

  -- Calculate total ordered across all active (non-cancelled) POs
  SELECT COALESCE(SUM(quantity), 0) INTO v_total_ordered
  FROM public.purchase_orders
  WHERE purchase_request_id = p_purchase_request_id
    AND status != 'cancelled';

  v_remaining := v_pr.quantity - v_total_ordered;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Order quantity (%) exceeds remaining to order (%)', p_quantity, v_remaining;
  END IF;

  v_po_number := public.generate_po_number();
  v_total := p_quantity * p_unit_price * (1 + p_tax_percent / 100);

  INSERT INTO public.purchase_orders (
    po_number, branch_id, supplier_id, purchase_request_id,
    raw_material_id, quantity, unit, unit_price, tax_percent,
    total_amount, expected_delivery_date, notes, created_by
  ) VALUES (
    v_po_number, v_pr.branch_id, p_supplier_id, p_purchase_request_id,
    v_pr.raw_material_id, p_quantity, v_pr.unit, p_unit_price, p_tax_percent,
    v_total, p_expected_delivery_date, p_notes, auth.uid()
  ) RETURNING id INTO v_po_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_pr.branch_id, auth.uid(), 'PURCHASE_ORDER_CREATED', 'Purchase Order Created',
    jsonb_build_object('po_id', v_po_id, 'purchase_request_id', p_purchase_request_id,
      'supplier_id', p_supplier_id, 'quantity', p_quantity, 'po_number', v_po_number));

  RETURN jsonb_build_object(
    'success', true,
    'po_id', v_po_id,
    'po_number', v_po_number,
    'supplier_id', p_supplier_id,
    'quantity', p_quantity,
    'total_amount', v_total
  );
END;
$$;
