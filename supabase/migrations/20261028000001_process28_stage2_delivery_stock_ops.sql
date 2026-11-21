-- ============================================================
-- Process 28: Accounts Sales & Dispatch — Stage 2
-- Delivery-Based Stock Operations (VERIFIED DELIVERY + CANCELLATION)
--
-- LOCAL PREPARATION ONLY. NOT APPLIED TO SUPABASE.
-- NOT DEPLOYED TO PRODUCTION.
-- NO FRONTEND CHANGES.
-- NO PRODUCTION DATA CHANGES.
-- NO BACKFILL.
--
-- Prerequisites (Stage 1 must be applied first):
--   - public.sales_entries.workflow_type ('legacy' | 'delivery_based')
--   - public.dispatches
--   - public.stock_allocations
--   - public.delivery_verification_events
--   - public.stock_movements
--   - public.cancellation_events
--   - public.inventory_logs (change_type extended additively by Stage 1)
--
-- Implements, for workflow_type = 'delivery_based':
--   A. confirm_invoice — lock/validate sale, reserve QA-approved stock into a
--      batch-linked stock_allocations row, NO physical deduction at confirmation.
--   B. deduct_stock_on_verified_delivery — accounts-authorized, dispatch-validated,
--      signed-triplicate-verified, explicit actual-delivered-quantity-checked
--      delivery confirmation with atomic physical deduction + auditable movements.
--   C. release_allocation_on_cancellation — release ONLY undelivered allocations,
--      never restore stock already deducted for verified deliveries, no duplicates.
--   D. Legacy + Zoho compatibility — legacy flows keep their previous behaviour;
--      delivery-based Zoho deduction/reversal paths are guarded.
-- ============================================================

-- ---------------------------------------------------------------------------
-- 1. Delivery stock validation core
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_dispatch_quantities(
  p_sale_id UUID,
  p_dispatch_id UUID DEFAULT NULL,
  p_delivered_qty INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_dispatch RECORD;
  v_allocated INT;
  v_actual_delivered INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only accounts or manager can validate deliveries');
  END IF;

  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sale not found');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = auth.uid() AND u.branch_id = v_sale.branch_id AND u.role IN ('accounts', 'manager')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: caller branch does not match sale branch');
  END IF;

  IF v_sale.workflow_type = 'delivery_based' THEN
    IF v_sale.status <> 'confirmed' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Delivery-based sale is not confirmed');
    END IF;

    IF p_dispatch_id IS NOT NULL THEN
      SELECT * INTO v_dispatch
      FROM public.dispatches
      WHERE id = p_dispatch_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Dispatch not found');
      END IF;
      IF v_dispatch.sale_id <> v_sale.id THEN
        RETURN jsonb_build_object('success', false, 'error', 'Dispatch does not belong to this sale');
      END IF;
      IF v_dispatch.cancelled THEN
        RETURN jsonb_build_object('success', false, 'error', 'Dispatch is cancelled');
      END IF;
      IF v_dispatch.delivery_quantity IS NOT NULL AND v_dispatch.verified_delivery_quantity IS NOT NULL THEN
        IF v_dispatch.delivery_quantity <> v_dispatch.verified_delivery_quantity THEN
          RETURN jsonb_build_object(
            'success', false,
            'error', 'Dispatch delivery/verified quantities mismatch',
            'delivery_quantity', v_dispatch.delivery_quantity,
            'verified_delivery_quantity', v_dispatch.verified_delivery_quantity
          );
        END IF;
      END IF;

      v_actual_delivered := COALESCE(p_delivered_qty, v_dispatch.delivery_quantity);
    ELSE
      v_actual_delivered := COALESCE(p_delivered_qty, v_sale.quantity);
    END IF;

    SELECT COALESCE(SUM(sa.allocated_qty - sa.delivered_qty - sa.released_qty), 0) INTO v_allocated
    FROM public.stock_allocations sa
    WHERE sa.sale_id = v_sale.id
      AND sa.status IN ('active', 'partially_delivered');

    IF v_allocated < v_actual_delivered THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Delivered quantity exceeds allocated quantity',
        'allocated', v_allocated,
        'delivered', v_actual_delivered
      );
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'sale_id', v_sale.id,
      'workflow_type', v_sale.workflow_type,
      'status', v_sale.status,
      'allocated', v_allocated,
      'delivered', v_actual_delivered,
      'message', 'Delivery quantities validated'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', v_sale.id,
    'workflow_type', v_sale.workflow_type,
    'status', v_sale.status,
    'message', 'Legacy sale validated without delivery workflow'
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Verified delivery → atomic physical stock deduction (delivery_based only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deduct_stock_on_verified_delivery(
  p_dispatch_id UUID,
  p_idempotency_key TEXT,
  p_actual_delivered_qty INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dispatch RECORD;
  v_sale RECORD;
  v_event_id UUID;
  v_allocation RECORD;
  v_prev_stock INT;
  v_new_stock INT;
  v_take INT;
  v_remaining INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only accounts or manager can verify deliveries');
  END IF;

  SELECT * INTO v_dispatch
  FROM public.dispatches
  WHERE id = p_dispatch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Dispatch not found');
  END IF;

  IF v_dispatch.cancelled THEN
    RETURN jsonb_build_object('success', false, 'error', 'Dispatch is cancelled');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = auth.uid() AND u.branch_id = v_dispatch.branch_id AND u.role IN ('accounts', 'manager')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: caller branch does not match dispatch branch');
  END IF;

  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = v_dispatch.sale_id
  FOR UPDATE;

  IF v_sale.workflow_type <> 'delivery_based' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Dispatch does not belong to a delivery-based sale');
  END IF;

  IF v_sale.status <> 'confirmed' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Delivery-based sale is not confirmed');
  END IF;

  IF v_dispatch.signed_triplicate_invoice_url IS NULL OR v_dispatch.verification_status <> 'verified' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Verified company-signed triplicate invoice required before delivery acceptance');
  END IF;

  IF p_actual_delivered_qty IS NULL OR p_actual_delivered_qty <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Actual delivered quantity must be positive');
  END IF;

  -- Idempotency: at most one completed delivery verification event per dispatch.
  IF EXISTS (
    SELECT 1 FROM public.delivery_verification_events
    WHERE dispatch_id = p_dispatch_id AND status = 'completed'
  ) THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_completed');
  END IF;

  INSERT INTO public.delivery_verification_events (
    idempotency_key, dispatch_id, sale_id, branch_id, total_quantity, status, completed_at
  )
  VALUES (
    COALESCE(p_idempotency_key, 'DEL-' || p_dispatch_id::TEXT),
    p_dispatch_id,
    v_sale.id,
    v_dispatch.branch_id,
    p_actual_delivered_qty,
    'completed',
    NOW()
  )
  RETURNING id INTO v_event_id;

  v_remaining := p_actual_delivered_qty;

  LOOP
    SELECT sa.id, sa.branch_id, sa.product_id, sa.finished_goods_id,
           sa.allocated_qty, sa.delivered_qty, sa.released_qty
    INTO v_allocation
    FROM public.stock_allocations sa
    WHERE sa.sale_id = v_sale.id
      AND sa.status IN ('active', 'partially_delivered')
      AND (sa.allocated_qty - sa.delivered_qty - sa.released_qty) > 0
    ORDER BY sa.created_at ASC
    LIMIT 1
    FOR UPDATE;

    EXIT WHEN NOT FOUND;

    v_take := LEAST(v_remaining, v_allocation.allocated_qty - v_allocation.delivered_qty - v_allocation.released_qty);

    UPDATE public.stock_allocations
    SET delivered_qty = v_allocation.delivered_qty + v_take,
        status = CASE
          WHEN (v_allocation.delivered_qty + v_take) >= v_allocation.allocated_qty
          THEN 'fully_delivered'
          ELSE 'partially_delivered'
        END,
        updated_at = NOW()
    WHERE id = v_allocation.id;

    SELECT quantity INTO v_prev_stock
    FROM public.inventory
    WHERE product_id = v_allocation.product_id AND branch_id = v_allocation.branch_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Inventory record not found');
    END IF;

    v_new_stock := v_prev_stock - v_take;
    IF v_new_stock < 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient physical stock for verified delivery');
    END IF;

    UPDATE public.inventory
    SET quantity = v_new_stock, updated_at = NOW()
    WHERE product_id = v_allocation.product_id AND branch_id = v_allocation.branch_id;

    IF v_allocation.finished_goods_id IS NOT NULL THEN
      UPDATE public.finished_goods
      SET quantity = quantity - v_take
      WHERE id = v_allocation.finished_goods_id;
    END IF;

    INSERT INTO public.stock_movements (
      movement_id, event_id, dispatch_id, sale_id, branch_id, product_id, finished_goods_id,
      movement_type, quantity_change, previous_stock, new_stock, created_by
    )
    VALUES (
      'SM-' || p_dispatch_id::TEXT || '-' || v_allocation.finished_goods_id::TEXT,
      v_event_id,
      p_dispatch_id,
      v_sale.id,
      v_allocation.branch_id,
      v_allocation.product_id,
      v_allocation.finished_goods_id,
      'DELIVERY_DEDUCTION',
      -v_take,
      v_prev_stock,
      v_new_stock,
      auth.uid()
    );

    INSERT INTO public.inventory_logs (
      branch_id, product_id, product_name, change_type, quantity_change,
      previous_stock, new_stock, reference_id, reference_type, notes, created_by
    )
    VALUES (
      v_allocation.branch_id,
      v_allocation.product_id,
      NULL,
      'DELIVERY_DEDUCTION',
      -v_take,
      v_prev_stock,
      v_new_stock,
      p_dispatch_id,
      'dispatches',
      'Delivery verified — physical stock deducted',
      auth.uid()
    );

    v_remaining := v_remaining - v_take;
    IF v_remaining <= 0 THEN
      EXIT;
    END IF;
  END LOOP;

  IF v_remaining <> 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Delivered quantity exceeds allocated quantity');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'dispatch_id', p_dispatch_id,
    'sale_id', v_sale.id,
    'delivered_qty', p_actual_delivered_qty,
    'message', 'Verified delivery deducted physical stock exactly once'
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Cancellation → release only undelivered allocations (delivery_based only)
--    Performs the allocation release ONLY; sale status transitions are owned by
--    the cancel_invoice functions below.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_allocation_on_cancellation(
  p_sale_id UUID,
  p_cancel_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_release_qty INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only accounts or manager can cancel deliveries');
  END IF;

  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sale not found');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = auth.uid() AND u.branch_id = v_sale.branch_id AND u.role IN ('accounts', 'manager')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: caller branch does not match sale branch');
  END IF;

  IF v_sale.workflow_type <> 'delivery_based' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sale is not delivery-based');
  END IF;

  IF v_sale.status = 'cancelled' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_cancelled');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.cancellation_events
    WHERE sale_id = p_sale_id AND status = 'completed'
  ) THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_released');
  END IF;

  SELECT COALESCE(SUM(sa.allocated_qty - sa.delivered_qty - sa.released_qty), 0) INTO v_release_qty
  FROM public.stock_allocations sa
  WHERE sa.sale_id = p_sale_id
    AND sa.status IN ('active', 'partially_delivered');

  IF v_release_qty > 0 THEN
    INSERT INTO public.cancellation_events (idempotency_key, sale_id, branch_id, released_qty, status, completed_at)
    VALUES (
      'CAN-' || p_sale_id::TEXT,
      p_sale_id,
      v_sale.branch_id,
      v_release_qty,
      'completed',
      NOW()
    );

    UPDATE public.stock_allocations
    SET released_qty = released_qty + (allocated_qty - delivered_qty - released_qty),
        status = CASE
          WHEN delivered_qty >= allocated_qty THEN 'fully_delivered'
          WHEN delivered_qty = 0 THEN 'released'
          ELSE 'partially_delivered'
        END,
        updated_at = NOW()
    WHERE sale_id = p_sale_id
      AND status IN ('active', 'partially_delivered');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'released_qty', v_release_qty,
    'status', 'released',
    'message', 'Undelivered allocations released'
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. confirm_invoice — delivery_based branch (replaces deployed VOID version)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.confirm_invoice(UUID);

CREATE OR REPLACE FUNCTION public.confirm_invoice(
  p_sale_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_available INT;
  v_remaining INT;
  v_row RECORD;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can confirm invoices';
  END IF;

  SELECT * INTO v_sale FROM public.sales_entries WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  IF v_sale.status != 'draft' THEN RAISE EXCEPTION 'Invoice is not in draft status'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = auth.uid() AND u.branch_id = v_sale.branch_id AND u.role IN ('accounts', 'manager')
  ) THEN
    RAISE EXCEPTION 'Unauthorized: caller branch does not match sale branch';
  END IF;

  IF v_sale.workflow_type = 'delivery_based' THEN
    -- Delivery-based: reserve QA-approved stock into a batch-linked allocation.
    -- No physical inventory / finished_goods deduction at confirmation.
    IF v_sale.finished_goods_id IS NULL THEN
      RAISE EXCEPTION 'Delivery-based invoice requires a finished goods batch (finished_goods_id)';
    END IF;

    SELECT COALESCE(SUM(a.quantity), 0) INTO v_available
    FROM public.approved_stock a
    WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;

    IF v_available < v_sale.quantity THEN
      RAISE EXCEPTION 'Insufficient approved stock. Available: %, Required: %', v_available, v_sale.quantity;
    END IF;

    INSERT INTO public.stock_allocations (
      sale_id, branch_id, product_id, finished_goods_id,
      allocated_qty, delivered_qty, released_qty, status
    )
    VALUES (
      v_sale.id, v_sale.branch_id, v_sale.product_id, v_sale.finished_goods_id,
      v_sale.quantity, 0, 0, 'active'
    );

    v_remaining := v_sale.quantity;

    LOOP
      SELECT id, quantity INTO v_row
      FROM public.approved_stock
      WHERE finished_goods_id = v_sale.finished_goods_id AND branch_id = v_sale.branch_id AND quantity > 0
      ORDER BY approved_at ASC
      FOR UPDATE
      LIMIT 1;

      EXIT WHEN NOT FOUND;
      EXIT WHEN v_remaining <= 0;

      IF v_remaining <= v_row.quantity THEN
        v_remaining := v_remaining - v_row.quantity;
        DELETE FROM public.approved_stock WHERE id = v_row.id;
      ELSE
        UPDATE public.approved_stock SET quantity = quantity - v_remaining WHERE id = v_row.id;
        v_remaining := 0;
      END IF;
    END LOOP;

    UPDATE public.sales_entries
    SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = auth.uid()
    WHERE id = p_sale_id;

    RETURN;
  END IF;

  -- Legacy behaviour: deduct approved stock + physical stock immediately.
  SELECT COALESCE(SUM(a.quantity), 0) INTO v_available
  FROM public.approved_stock a
  WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;

  IF v_available < v_sale.quantity THEN
    RAISE EXCEPTION 'Insufficient approved stock. Available: %, Required: %', v_available, v_sale.quantity;
  END IF;

  UPDATE public.sales_entries SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = auth.uid() WHERE id = p_sale_id;

  UPDATE public.approved_stock SET quantity = quantity - v_sale.quantity
  WHERE finished_goods_id = v_sale.finished_goods_id AND branch_id = v_sale.branch_id;

  INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, reference_type, notes, created_by)
  SELECT v_sale.branch_id, v_sale.product_id, 'INVOICE_DEDUCTION', -v_sale.quantity,
    a.quantity + v_sale.quantity, a.quantity, p_sale_id, 'sale', 'Invoice confirmed: ' || v_sale.batch_number, auth.uid()
  FROM public.approved_stock a WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;

  IF v_sale.finished_goods_id IS NOT NULL THEN
    UPDATE public.finished_goods SET quantity = quantity - v_sale.quantity WHERE id = v_sale.finished_goods_id;
  END IF;

  PERFORM public.create_notification(
    v_sale.branch_id, 'invoice_confirmed', 'Invoice Confirmed',
    'Invoice for ' || v_sale.quantity || ' units confirmed', p_sale_id, 'manager', 'SUCCESS', 'billing'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_CONFIRMED', 'Invoice Confirmed', jsonb_build_object('entity_type','sales_entries','entity_id',p_sale_id,'quantity',v_sale.quantity,'batch',v_sale.batch_number));

  IF NOT EXISTS (SELECT 1 FROM public.zoho_sync_queue WHERE sale_id = p_sale_id) THEN
    PERFORM public.create_zoho_sync_task(p_sale_id);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. cancel_invoice — legacy overload (UUID) -> JSONB (delivery-aware branch)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cancel_invoice(UUID);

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
  v_release_result JSONB;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only accounts or manager role can cancel invoices');
  END IF;

  SELECT * INTO v_sale FROM public.sales_entries WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Invoice not found'); END IF;
  IF v_sale.status = 'cancelled' THEN RETURN jsonb_build_object('success', false, 'error', 'Invoice already cancelled'); END IF;

  IF v_sale.workflow_type = 'delivery_based' THEN
    v_release_result := public.release_allocation_on_cancellation(p_sale_id, NULL);

    UPDATE public.sales_entries
    SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = NULL
    WHERE id = p_sale_id;

    RETURN jsonb_build_object(
      'success', true,
      'sale_id', p_sale_id,
      'status', 'cancelled',
      'released_qty', v_release_result->>'released_qty',
      'message', 'Delivery-based invoice cancelled — undelivered allocations released'
    );
  END IF;

  UPDATE public.sales_entries
  SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = NULL
  WHERE id = p_sale_id;

  RETURN jsonb_build_object('success', true, 'sale_id', p_sale_id, 'status', 'cancelled');
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. cancel_invoice — deployed latest overload (UUID, TEXT) -> VOID (delivery-aware)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cancel_invoice(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.cancel_invoice(
  p_sale_id UUID,
  p_cancel_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_release_result JSONB;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can cancel invoices';
  END IF;

  SELECT * INTO v_sale FROM public.sales_entries WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  IF v_sale.status = 'cancelled' THEN RAISE EXCEPTION 'Invoice already cancelled'; END IF;

  IF v_sale.workflow_type = 'delivery_based' THEN
    v_release_result := public.release_allocation_on_cancellation(p_sale_id, p_cancel_reason);

    UPDATE public.sales_entries
    SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = p_cancel_reason
    WHERE id = p_sale_id;

    RETURN;
  END IF;

  UPDATE public.sales_entries SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = p_cancel_reason WHERE id = p_sale_id;

  IF v_sale.status = 'confirmed' AND v_sale.finished_goods_id IS NOT NULL THEN
    UPDATE public.approved_stock SET quantity = quantity + v_sale.quantity
    WHERE finished_goods_id = v_sale.finished_goods_id AND branch_id = v_sale.branch_id;

    UPDATE public.finished_goods SET quantity = quantity + v_sale.quantity WHERE id = v_sale.finished_goods_id;

    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, reference_type, notes, created_by)
    SELECT v_sale.branch_id, v_sale.product_id, 'INVOICE_CANCELLATION', v_sale.quantity,
      a.quantity - v_sale.quantity, a.quantity, p_sale_id, 'sale', 'Invoice cancelled: ' || COALESCE(p_cancel_reason, ''), auth.uid()
    FROM public.approved_stock a WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Zoho delivery-based guards — delivery-based sales reserve via
--    dispatches/allocations and deduct physical stock only after verified
--    delivery; never run Zoho deduction/reversal for those reserved sales.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.zoho_reduce_stock(
  p_product_id UUID,
  p_qty INT,
  p_invoice_id TEXT,
  p_invoice_number TEXT,
  p_zoho_item_id TEXT DEFAULT NULL,
  p_item_name TEXT DEFAULT NULL
)
RETURNS TABLE(
  success BOOLEAN,
  previous_stock INTEGER,
  new_stock INTEGER,
  message TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_previous INTEGER;
  v_new INTEGER;
  v_product_name TEXT;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.stock_allocations sa
    JOIN public.sales_entries se ON se.id = sa.sale_id
    WHERE sa.product_id = p_product_id
      AND se.workflow_type = 'delivery_based'
      AND sa.status IN ('active', 'partially_delivered')
  ) THEN
    RETURN QUERY SELECT true, 0, 0, 'Delivery-based allocation already reserved — Zoho deduction skipped';
  END IF;

  SELECT quantity, product_name INTO v_previous, v_product_name
  FROM public.inventory
  WHERE product_id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, 'Product not found in inventory';
  END IF;

  v_new := GREATEST(v_previous - p_qty, 0);

  UPDATE public.inventory
  SET quantity = v_new, updated_at = now()
  WHERE product_id = p_product_id;

  INSERT INTO public.inventory_logs (
    product_id, product_name, change_type, quantity_change,
    previous_stock, new_stock, reference_id
  ) VALUES (
    p_product_id, v_product_name, 'sale', -p_qty,
    v_previous, v_new, 'zoho-' || p_invoice_id
  );

  RETURN QUERY SELECT true, v_previous, v_new, 'Stock reduced successfully';
END;
$$;

-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- 7b. Zoho invoice processing — delivery-based guard (replaced via Stage 2)
--     Delivery-based sales reserve stock through dispatches/allocations and
--     deduct physical stock only after verified delivery; the Zoho sync path
--     must never deduct stock for those already-reserved sales.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.process_zoho_invoice(TEXT, TEXT, JSONB, TEXT, TEXT, NUMERIC);

CREATE OR REPLACE FUNCTION public.process_zoho_invoice(
  p_zoho_invoice_id TEXT,
  p_zoho_invoice_number TEXT DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_invoice_date TEXT DEFAULT NULL,
  p_customer_name TEXT DEFAULT NULL,
  p_invoice_total NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log_id UUID;
  v_item JSONB;
  v_zoho_item_id TEXT;
  v_quantity INT;
  v_product RECORD;
  v_prev_stock INT;
  v_new_stock INT;
  v_products_processed INT := 0;
  v_total_deducted INT := 0;
  v_errors JSONB := '[]'::jsonb;
  v_needs_attention BOOLEAN := FALSE;
  v_branch_id UUID;
BEGIN
  SELECT id INTO v_log_id FROM public.zoho_webhook_log
  WHERE zoho_invoice_id = p_zoho_invoice_id AND status = 'synced';

  IF FOUND THEN
    RETURN jsonb_build_object('status', 'already_processed', 'message', 'Invoice ' || p_zoho_invoice_id || ' already processed', 'log_id', v_log_id);
  END IF;

  INSERT INTO public.zoho_webhook_log (zoho_invoice_id, zoho_invoice_number, event_type, status, invoice_date, customer_name, invoice_total, raw_payload)
  VALUES (p_zoho_invoice_id, COALESCE(p_zoho_invoice_number, p_zoho_invoice_id), 'invoice.created', 'processing', p_invoice_date, p_customer_name, p_invoice_total, jsonb_build_object('items', p_items))
  ON CONFLICT (zoho_invoice_id) DO UPDATE SET
    status = 'processing',
    zoho_invoice_number = COALESCE(EXCLUDED.zoho_invoice_number, zoho_webhook_log.zoho_invoice_number),
    raw_payload = EXCLUDED.raw_payload,
    updated_at = NOW()
  RETURNING id INTO v_log_id;

  SELECT id INTO v_branch_id FROM public.branches LIMIT 1;
  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'No branch found';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_zoho_item_id := v_item->>'zoho_item_id';
    v_quantity := (v_item->>'quantity')::INT;

    IF v_zoho_item_id IS NULL OR v_quantity IS NULL OR v_quantity <= 0 THEN
      v_errors := v_errors || jsonb_build_object('zoho_item_id', v_zoho_item_id, 'error', 'Invalid item data');
      CONTINUE;
    END IF;

    SELECT p.id, p.name, p.code, p.branch_id INTO v_product
    FROM public.products p
    WHERE p.zoho_item_id = v_zoho_item_id AND p.active = TRUE;

    IF NOT FOUND THEN
      v_errors := v_errors || jsonb_build_object('zoho_item_id', v_zoho_item_id, 'error', 'No matching product found for zoho_item_id');
      v_needs_attention := TRUE;
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.stock_allocations sa
      JOIN public.sales_entries se ON se.id = sa.sale_id
      WHERE sa.product_id = v_product.id
        AND se.workflow_type = 'delivery_based'
        AND sa.status IN ('active', 'partially_delivered')
    ) THEN
      v_errors := v_errors || jsonb_build_object('zoho_item_id', v_zoho_item_id, 'error', 'Delivery-based allocation already reserved - Zoho deduction skipped');
      v_needs_attention := TRUE;
      CONTINUE;
    END IF;

    v_branch_id := COALESCE(v_product.branch_id, v_branch_id);

    SELECT COALESCE(SUM(a.quantity), 0) INTO v_prev_stock
    FROM public.approved_stock a
    WHERE a.product_id = v_product.id AND a.branch_id = v_branch_id;

    IF v_prev_stock < v_quantity THEN
      v_errors := v_errors || jsonb_build_object('product_id', v_product.id, 'product_name', v_product.name, 'zoho_item_id', v_zoho_item_id, 'error', 'Insufficient stock. Available: ' || v_prev_stock || ', Required: ' || v_quantity);
      v_needs_attention := TRUE;
      CONTINUE;
    END IF;

    WITH deducted AS (
      UPDATE public.approved_stock a
      SET quantity = a.quantity - LEAST(a.quantity, v_quantity)
      WHERE a.id IN (
        SELECT a2.id FROM public.approved_stock a2
        WHERE a2.product_id = v_product.id AND a2.branch_id = v_branch_id AND a2.quantity > 0
        ORDER BY a2.approved_at ASC
        FOR UPDATE SKIP LOCKED
      )
      AND a.quantity > 0
      RETURNING a.id, a.quantity + LEAST(a.quantity, v_quantity) AS deducted_qty
    )
    SELECT COALESCE(SUM(deducted_qty), 0) INTO v_total_deducted FROM deducted;

    IF v_total_deducted < v_quantity THEN
      WITH remaining AS (
        UPDATE public.approved_stock a
        SET quantity = a.quantity - LEAST(a.quantity, v_quantity - v_total_deducted)
        WHERE a.product_id = v_product.id AND a.branch_id = v_branch_id AND a.quantity > 0
        AND NOT EXISTS (SELECT 1 FROM deducted d WHERE d.id = a.id)
        RETURNING LEAST(a.quantity, v_quantity - v_total_deducted) AS qty
      )
      SELECT v_total_deducted + COALESCE(SUM(qty), 0) INTO v_total_deducted FROM remaining;
    END IF;

    DELETE FROM public.approved_stock
    WHERE product_id = v_product.id AND branch_id = v_branch_id AND quantity <= 0;

    v_new_stock := v_prev_stock - v_total_deducted;

    INSERT INTO public.inventory_logs (
      branch_id, product_id, product_name, change_type, quantity_change,
      previous_stock, new_stock, reference_id, reference_type, notes, created_by
    ) VALUES (
      v_branch_id, v_product.id, v_product.name, 'ZOHO_INVOICE_SALE', -v_total_deducted,
      v_prev_stock, v_new_stock, p_zoho_invoice_id, 'zoho_invoice',
      'Zoho Invoice ' || COALESCE(p_zoho_invoice_number, p_zoho_invoice_id) || ' - ' || p_customer_name,
      auth.uid()
    );

    v_products_processed := v_products_processed + 1;
    v_total_deducted := v_total_deducted + v_total_deducted;
  END LOOP;

  UPDATE public.zoho_webhook_log
  SET status = CASE WHEN v_needs_attention THEN 'needs_attention' ELSE 'synced' END,
      products_processed = v_products_processed,
      total_quantity_deducted = (SELECT SUM((item->>'quantity')::INT) FROM jsonb_array_elements(p_items) item),
      error_message = CASE WHEN jsonb_array_length(v_errors) > 0 THEN v_errors::TEXT ELSE NULL END,
      processed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_log_id;

  PERFORM public.create_notification(
    v_branch_id, 'zoho_invoice_synced',
    'Zoho Invoice Processed',
    'Invoice ' || COALESCE(p_zoho_invoice_number, p_zoho_invoice_id) || ' - ' || v_products_processed || ' products deducted',
    v_log_id, 'manager',
    CASE WHEN v_needs_attention THEN 'WARNING' ELSE 'SUCCESS' END,
    'zoho'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, entity_type, entity_id, details)
  VALUES (v_branch_id, auth.uid(), 'ZOHO_INVOICE_PROCESSED', 'zoho_webhook_log', v_log_id,
    jsonb_build_object('zoho_invoice_id', p_zoho_invoice_id, 'products', v_products_processed, 'errors', v_errors));

  RETURN jsonb_build_object(
    'status', CASE WHEN v_needs_attention THEN 'needs_attention' ELSE 'synced' END,
    'log_id', v_log_id,
    'products_processed', v_products_processed,
    'errors', v_errors
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 7c. Zoho invoice reversal - delivery-based guard (replaced via Stage 2)
--     Delivery-based sales restore physical stock only through the delivery
--     cancellation/release path - never through the Zoho reversal path.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.reverse_zoho_invoice(TEXT);

CREATE OR REPLACE FUNCTION public.reverse_zoho_invoice(
  p_zoho_invoice_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log RECORD;
  v_item JSONB;
  v_zoho_item_id TEXT;
  v_quantity INT;
  v_product RECORD;
  v_prev_stock INT;
  v_new_stock INT;
  v_reversed_count INT := 0;
  v_branch_id UUID;
BEGIN
  SELECT * INTO v_log FROM public.zoho_webhook_log
  WHERE zoho_invoice_id = p_zoho_invoice_id AND status = 'synced';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'error', 'message', 'Invoice not found or not synced');
  END IF;

  IF EXISTS (SELECT 1 FROM public.zoho_webhook_log WHERE zoho_invoice_id = p_zoho_invoice_id AND status = 'reversed') THEN
    RETURN jsonb_build_object('status', 'already_reversed', 'message', 'Invoice already reversed');
  END IF;

  SELECT id INTO v_branch_id FROM public.branches LIMIT 1;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_log.raw_payload->'items') LOOP
    v_zoho_item_id := v_item->>'zoho_item_id';
    v_quantity := (v_item->>'quantity')::INT;

    IF v_zoho_item_id IS NULL OR v_quantity IS NULL THEN CONTINUE; END IF;

    SELECT p.id, p.name, p.code, p.branch_id INTO v_product
    FROM public.products p WHERE p.zoho_item_id = v_zoho_item_id;

    IF NOT FOUND THEN CONTINUE; END IF;

    IF EXISTS (
      SELECT 1
      FROM public.stock_allocations sa
      JOIN public.sales_entries se ON se.id = sa.sale_id
      WHERE sa.product_id = v_product.id
        AND se.workflow_type = 'delivery_based'
        AND sa.status IN ('active', 'partially_delivered')
    ) THEN
      CONTINUE;
    END IF;

    v_branch_id := COALESCE(v_product.branch_id, v_branch_id);

    SELECT COALESCE(SUM(a.quantity), 0) INTO v_prev_stock
    FROM public.approved_stock a
    WHERE a.product_id = v_product.id AND a.branch_id = v_branch_id;

    INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity, batch_number)
    VALUES (v_branch_id, v_product.id, NULL, v_quantity, 'REVERSAL-' || p_zoho_invoice_id)
    ON CONFLICT DO NOTHING;

    v_new_stock := v_prev_stock + v_quantity;

    INSERT INTO public.inventory_logs (
      branch_id, product_id, product_name, change_type, quantity_change,
      previous_stock, new_stock, reference_id, reference_type, notes, created_by
    ) VALUES (
      v_branch_id, v_product.id, v_product.name, 'ZOHO_INVOICE_REVERSAL', v_quantity,
      v_prev_stock, v_new_stock, p_zoho_invoice_id, 'zoho_invoice',
      'Reversal for Zoho Invoice ' || COALESCE(v_log.zoho_invoice_number, p_zoho_invoice_id),
      auth.uid()
    );

    v_reversed_count := v_reversed_count + 1;
  END LOOP;

  UPDATE public.zoho_webhook_log SET status = 'reversed', updated_at = NOW()
  WHERE id = v_log.id;

  PERFORM public.create_notification(
    v_branch_id, 'zoho_invoice_reversed',
    'Zoho Invoice Reversed',
    'Invoice ' || COALESCE(v_log.zoho_invoice_number, p_zoho_invoice_id) || ' - ' || v_reversed_count || ' products restored',
    v_log.id, 'manager', 'WARNING', 'zoho'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, entity_type, entity_id, details)
  VALUES (v_branch_id, auth.uid(), 'ZOHO_INVOICE_REVERSED', 'zoho_webhook_log', v_log.id,
    jsonb_build_object('zoho_invoice_id', p_zoho_invoice_id, 'products_reversed', v_reversed_count));

  RETURN jsonb_build_object('status', 'reversed', 'products_reversed', v_reversed_count);
END;
$$;

-- ---------------------------------------------------------------------------
-- 7d. Zoho stock restore — delivery-based guard (replaced via Stage 2)
--     Delivery-based sales restore physical stock only through the delivery
--     cancellation/release path — never through the Zoho restore path.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.zoho_restore_stock(
  p_product_id UUID,
  p_qty INT,
  p_invoice_id TEXT
)
RETURNS TABLE(
  success BOOLEAN,
  previous_stock INTEGER,
  new_stock INTEGER,
  message TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_previous INTEGER;
  v_new INTEGER;
  v_product_name TEXT;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.stock_allocations sa
    JOIN public.sales_entries se ON se.id = sa.sale_id
    WHERE sa.product_id = p_product_id
      AND se.workflow_type = 'delivery_based'
      AND sa.status IN ('active', 'partially_delivered')
  ) THEN
    RETURN QUERY SELECT true, 0, 0, 'Delivery-based allocation already reserved - Zoho restore skipped';
  END IF;

  SELECT quantity, product_name INTO v_previous, v_product_name
  FROM public.inventory
  WHERE product_id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, 'Product not found in inventory';
  END IF;

  v_new := v_previous + p_qty;

  UPDATE public.inventory
  SET quantity = v_new, updated_at = now()
  WHERE product_id = p_product_id;

  INSERT INTO public.inventory_logs (
    product_id, product_name, change_type, quantity_change,
    previous_stock, new_stock, reference_id
  ) VALUES (
    p_product_id, v_product_name, 'return', p_qty,
    v_previous, v_new, 'zoho-void-' || p_invoice_id
  );

  RETURN QUERY SELECT true, v_previous, v_new, 'Stock restored successfully';
END;
$$;

-- 8. Done - Stage 2 delivery stock operations prepared locally.
--    No code path executed. No production impact.
-- ---------------------------------------------------------------------------
