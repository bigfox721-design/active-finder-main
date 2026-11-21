-- Process 4: Goods Receipt — payment gate + notifications
-- Ensures goods cannot be received until payment is completed.
-- Adds notifications on receipt confirmation.

-- ══════════════════════════════════════════════════════════════
-- 1. Rewrite receive_po_goods → require payment_status = completed
-- ══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.receive_po_goods(UUID, INT, TEXT);
CREATE OR REPLACE FUNCTION public.receive_po_goods(
  p_po_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_remaining INT;
  v_receipt_id UUID;
  v_receipt_number TEXT;
BEGIN
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
    AND status IN ('confirmed', 'partially_received')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found, not confirmed, or already fully received/cancelled (id: %)', p_po_id;
  END IF;

  IF COALESCE(v_po.payment_status, 'pending') != 'completed' THEN
    RAISE EXCEPTION 'Payment must be completed before receiving goods. Current payment status: %', COALESCE(v_po.payment_status, 'pending');
  END IF;

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than 0';
  END IF;

  v_remaining := v_po.quantity - v_po.received_qty;
  IF v_remaining <= 0 THEN
    RAISE EXCEPTION 'This purchase order has already been fully received';
  END IF;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Cannot receive % — only % remaining', p_quantity, v_remaining;
  END IF;

  v_receipt_number := public.generate_receipt_number();

  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id,
    quantity_received, received_by, notes, purchase_order_id,
    status, receipt_number
  ) VALUES (
    v_po.branch_id, v_po.purchase_request_id, v_po.raw_material_id,
    p_quantity, auth.uid(), p_notes, p_po_id,
    'draft', v_receipt_number
  ) RETURNING id INTO v_receipt_id;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_number', v_receipt_number,
    'po_id', p_po_id,
    'quantity_requested', p_quantity,
    'po_remaining', v_remaining,
    'status', 'draft',
    'message', 'Receipt created as draft. Confirm to update stock.'
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 2. Rewrite confirm_receipt → add notifications
-- ══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.confirm_receipt(UUID);
CREATE OR REPLACE FUNCTION public.confirm_receipt(
  p_receipt_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt RECORD;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_po RECORD;
  v_new_po_received INT;
  v_new_pr_received INT;
  v_pr RECORD;
  v_user_name TEXT;
  v_po_number TEXT;
  v_material_name TEXT;
BEGIN
  SELECT * INTO v_receipt
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found or not in draft status (id: %)', p_receipt_id;
  END IF;

  -- Get user name
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  -- Get PO + material info for notification
  SELECT po.po_number, rm.name AS material_name
  INTO v_po_number, v_material_name
  FROM public.purchase_orders po
  JOIN public.raw_materials rm ON rm.id = po.raw_material_id
  WHERE po.id = v_receipt.purchase_order_id;

  SELECT COALESCE(quantity, 0) INTO v_stock_before
  FROM public.raw_material_stock
  WHERE raw_material_id = v_receipt.raw_material_id
    AND branch_id = v_receipt.branch_id;

  v_stock_after := COALESCE(v_stock_before, 0) + v_receipt.quantity_received;

  -- 1. Update raw_material_stock
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_receipt.raw_material_id, v_receipt.branch_id, v_receipt.quantity_received)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET quantity = public.raw_material_stock.quantity + v_receipt.quantity_received;

  -- 2. Update raw_inventory (legacy)
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_receipt.branch_id, v_receipt.raw_material_id, v_receipt.quantity_received)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET quantity = public.raw_inventory.quantity + v_receipt.quantity_received;

  -- 3. Create inventory ledger entry
  INSERT INTO public.inventory_logs (
    raw_material_id, change_type, quantity_change,
    previous_stock, new_stock, reference_id,
    branch_id, created_by
  ) VALUES (
    v_receipt.raw_material_id, 'PURCHASE_RECEIPT', v_receipt.quantity_received,
    COALESCE(v_stock_before, 0)::INT, v_stock_after::INT,
    p_receipt_id::TEXT,
    v_receipt.branch_id, auth.uid()
  );

  -- 4. Mark receipt as confirmed
  UPDATE public.raw_material_receipts
  SET status = 'confirmed'
  WHERE id = p_receipt_id;

  -- 5. Update PO if linked
  IF v_receipt.purchase_order_id IS NOT NULL THEN
    SELECT * INTO v_po
    FROM public.purchase_orders
    WHERE id = v_receipt.purchase_order_id
    FOR UPDATE;

    IF FOUND THEN
      v_new_po_received := v_po.received_qty + v_receipt.quantity_received;

      UPDATE public.purchase_orders
      SET received_qty = v_new_po_received,
          status = CASE
            WHEN v_new_po_received >= v_po.quantity THEN 'fully_received'
            ELSE 'partially_received'
          END,
          updated_at = NOW()
      WHERE id = v_receipt.purchase_order_id;

      -- 6. Update parent PR aggregated received_qty
      SELECT * INTO v_pr
      FROM public.purchase_requests
      WHERE id = v_po.purchase_request_id;

      IF FOUND THEN
        v_new_pr_received := (
          SELECT COALESCE(SUM(received_qty), 0)
          FROM public.purchase_orders
          WHERE purchase_request_id = v_po.purchase_request_id
        );

        v_new_pr_received := v_new_pr_received + (
          SELECT COALESCE(SUM(quantity_received), 0)
          FROM public.raw_material_receipts
          WHERE purchase_request_id = v_po.purchase_request_id
            AND purchase_order_id IS NULL
            AND status = 'confirmed'
        );

        UPDATE public.purchase_requests
        SET received_qty = v_new_pr_received,
            status = CASE
              WHEN v_new_pr_received >= v_pr.quantity THEN 'received'
              ELSE 'purchased'
            END,
            received_at = CASE
              WHEN v_new_pr_received >= v_pr.quantity THEN NOW()
              ELSE received_at
            END,
            updated_at = NOW()
        WHERE id = v_po.purchase_request_id;
      END IF;
    END IF;
  ELSE
    -- PR-direct receipt (no PO): update PR received_qty
    SELECT * INTO v_pr
    FROM public.purchase_requests
    WHERE id = v_receipt.purchase_request_id
    FOR UPDATE;

    IF FOUND THEN
      v_new_pr_received := COALESCE(v_pr.received_qty, 0) + v_receipt.quantity_received;

      UPDATE public.purchase_requests
      SET received_qty = v_new_pr_received,
          status = CASE
            WHEN v_new_pr_received >= v_pr.quantity THEN 'received'
            ELSE 'purchased'
          END,
          received_at = CASE
            WHEN v_new_pr_received >= v_pr.quantity THEN NOW()
            ELSE received_at
          END,
          updated_at = NOW()
      WHERE id = v_receipt.purchase_request_id;
    END IF;
  END IF;

  -- 7. Notify manager + purchase that goods were received
  IF v_po_number IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, title, message, branch_id, metadata, target_role)
    VALUES (
      NULL,
      'goods_receipt',
      'Goods Received',
      COALESCE(v_user_name, 'System') || ' confirmed receipt of ' ||
        v_receipt.quantity_received || ' ' || COALESCE(v_material_name, 'material') ||
        ' for ' || v_po_number || '. Stock: ' || COALESCE(v_stock_before, 0) || ' → ' || v_stock_after,
      v_receipt.branch_id,
      jsonb_build_object(
        'receipt_id', p_receipt_id,
        'po_id', v_receipt.purchase_order_id,
        'material_name', v_material_name,
        'quantity', v_receipt.quantity_received,
        'stock_before', COALESCE(v_stock_before, 0),
        'stock_after', v_stock_after
      ),
      'manager'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', p_receipt_id,
    'status', 'confirmed',
    'quantity_received', v_receipt.quantity_received,
    'stock_before', COALESCE(v_stock_before, 0),
    'stock_after', v_stock_after
  );
END;
$$;
