-- Step 6: Audit Fix — Purchase Workflow Integrity
-- Fixes:
-- 1. update_po_status: restore transition validation + PR link on confirm/cancel
-- 2. mark_purchased: add role check
-- 3. mark_received: add role check + remove direct stock update
-- 4. confirm_receipt: restore JSONB return + notifications
-- 5. create_purchase_order: fix quantity check to use total ordered qty

-- ══════════════════════════════════════════════════════════════
-- 1. Fix update_po_status: restore transition validation + PR link
-- ══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.update_po_status(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.update_po_status(
  p_po_id UUID,
  p_new_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_pr RECORD;
  v_allowed JSONB;
  v_current TEXT;
  v_user_name TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can update PO status';
  END IF;

  SELECT * INTO v_po FROM public.purchase_orders WHERE id = p_po_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;

  v_current := v_po.status;

  -- Allowed transitions
  v_allowed := '{
    "draft": ["sent", "cancelled"],
    "sent": ["proforma_uploaded", "cancelled"],
    "proforma_uploaded": ["confirmed", "cancelled"],
    "confirmed": ["partially_received", "fully_received", "cancelled"],
    "partially_received": ["fully_received", "cancelled"]
  }'::jsonb;

  IF NOT (v_allowed ? v_current) OR NOT jsonb_array_elements_text(v_allowed->v_current) = p_new_status THEN
    -- Also allow self-transition (no-op)
    IF v_current = p_new_status THEN
      RETURN jsonb_build_object('success', true, 'status', v_current, 'message', 'No change');
    END IF;
    RAISE EXCEPTION 'Cannot transition from % to %', v_current, p_new_status;
  END IF;

  -- Get user name for notifications
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  UPDATE public.purchase_orders
  SET status = p_new_status, updated_at = NOW()
  WHERE id = p_po_id;

  -- When PO confirmed: set PR status to purchased
  IF p_new_status = 'confirmed' AND v_po.purchase_request_id IS NOT NULL THEN
    SELECT * INTO v_pr FROM public.purchase_requests WHERE id = v_po.purchase_request_id;
    IF FOUND AND v_pr.status IN ('approved', 'pending') THEN
      UPDATE public.purchase_requests
      SET status = 'purchased', updated_at = NOW()
      WHERE id = v_po.purchase_request_id;
    END IF;

    -- Notify accounts: PO confirmed, proforma required
    INSERT INTO public.notifications (user_id, type, title, message, branch_id, metadata, target_role)
    VALUES (
      NULL, 'purchase_order', 'PO Confirmed',
      v_user_name || ' confirmed ' || v_po.po_number || '. Proforma Invoice required from supplier.',
      v_po.branch_id,
      jsonb_build_object('po_id', p_po_id, 'po_number', v_po.po_number, 'supplier_id', v_po.supplier_id),
      'accounts'
    );
  END IF;

  -- When PO cancelled: restore PR to approved if no other active POs exist
  IF p_new_status = 'cancelled' AND v_po.purchase_request_id IS NOT NULL THEN
    -- Check if any other active (non-cancelled) POs exist for this PR
    IF NOT EXISTS (
      SELECT 1 FROM public.purchase_orders
      WHERE purchase_request_id = v_po.purchase_request_id
        AND status != 'cancelled'
        AND id != p_po_id
    ) THEN
      UPDATE public.purchase_requests
      SET status = 'approved', updated_at = NOW()
      WHERE id = v_po.purchase_request_id
        AND status = 'purchased';
    END IF;
  END IF;

  -- Activity log
  INSERT INTO public.activity_logs (branch_id, user_id, user_name, action, description, metadata)
  VALUES (
    v_po.branch_id, auth.uid(), v_user_name,
    'PO_STATUS_CHANGED',
    'PO ' || v_po.po_number || ' status: ' || v_current || ' → ' || p_new_status,
    jsonb_build_object('po_id', p_po_id, 'po_number', v_po.po_number, 'old_status', v_current, 'new_status', p_new_status)
  );

  RETURN jsonb_build_object('success', true, 'status', p_new_status);
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 2. Fix mark_purchased: add role check
-- ══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.mark_purchased(UUID);
CREATE OR REPLACE FUNCTION public.mark_purchased(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can mark requests as purchased';
  END IF;

  UPDATE public.purchase_requests
  SET status = 'purchased', purchased_at = NOW(), updated_at = NOW()
  WHERE id = p_request_id AND status = 'approved';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not in approved status';
  END IF;

  RETURN jsonb_build_object('success', true, 'status', 'purchased');
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 3. Fix mark_received: add role check + remove direct stock update
-- ══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.mark_received(UUID);
CREATE OR REPLACE FUNCTION public.mark_received(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can mark requests as received';
  END IF;

  UPDATE public.purchase_requests
  SET status = 'received', received_at = NOW(), updated_at = NOW()
  WHERE id = p_request_id AND status = 'purchased';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not in purchased status';
  END IF;

  RETURN jsonb_build_object('success', true, 'status', 'received');
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 4. Fix confirm_receipt: restore JSONB return + notifications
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
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can confirm receipts';
  END IF;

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

  -- Get current stock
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
      NULL, 'goods_receipt', 'Goods Received',
      COALESCE(v_user_name, 'System') || ' confirmed receipt of ' ||
        v_receipt.quantity_received || ' ' || COALESCE(v_material_name, 'material') ||
        ' for ' || v_po_number || '. Stock: ' || COALESCE(v_stock_before, 0) || ' → ' || v_stock_after,
      v_receipt.branch_id,
      jsonb_build_object(
        'receipt_id', p_receipt_id, 'po_id', v_receipt.purchase_order_id,
        'material_name', v_material_name, 'quantity', v_receipt.quantity_received,
        'stock_before', COALESCE(v_stock_before, 0), 'stock_after', v_stock_after
      ),
      'manager'
    );
  END IF;

  -- Activity log
  INSERT INTO public.activity_logs (branch_id, user_id, user_name, action, description, metadata)
  VALUES (
    v_receipt.branch_id, auth.uid(), v_user_name,
    'RECEIPT_CONFIRMED',
    'Receipt ' || COALESCE((SELECT receipt_number FROM public.raw_material_receipts WHERE id = p_receipt_id), 'N/A') || ' confirmed. +' || v_receipt.quantity_received || ' ' || COALESCE(v_material_name, 'material'),
    jsonb_build_object(
      'receipt_id', p_receipt_id, 'po_id', v_receipt.purchase_order_id,
      'quantity', v_receipt.quantity_received, 'stock_before', COALESCE(v_stock_before, 0), 'stock_after', v_stock_after
    )
  );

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

-- ══════════════════════════════════════════════════════════════
-- 5. Fix create_purchase_order: check total ordered qty, not received qty
-- ══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.create_purchase_order(UUID, UUID, INT, NUMERIC, NUMERIC, DATE, TEXT);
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

  SELECT * INTO v_pr
  FROM public.purchase_requests
  WHERE id = p_purchase_request_id
    AND status IN ('approved', 'purchased')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not in approved/purchased status (id: %)', p_purchase_request_id;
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
