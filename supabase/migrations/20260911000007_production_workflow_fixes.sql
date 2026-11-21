-- ============================================================
-- Step 7: Production Workflow Fixes
-- ============================================================
-- Issue 1: Remove legacy deduction triggers that cause double
--          deduction when daily production entries are updated.
--          Material consumption is now handled exclusively by
--          the issue_production_materials RPC.
-- Issue 2: Add notification to complete_production_order for
--          production/user role when batch is ready for QA.
-- Issue 3: Add role-based authorization to production RPCs.
-- ============================================================

-- -------------------------------------------------------
-- 1. Drop legacy deduction triggers and their function
-- -------------------------------------------------------
-- These triggers fire on production_entries INSERT/UPDATE and
-- deduct raw materials automatically. This conflicts with the
-- issue_production_materials RPC which also deducts stock.
-- Removing them ensures material consumption only happens
-- through the formal material issue workflow.

DROP TRIGGER IF EXISTS trg_deduct_raw_materials_insert ON public.production_entries;
DROP TRIGGER IF EXISTS trg_deduct_raw_materials_update ON public.production_entries;
DROP FUNCTION IF EXISTS public.deduct_raw_materials_on_production();

-- -------------------------------------------------------
-- 2. Add authorization to production RPCs
-- -------------------------------------------------------

-- complete_production_order: require manager role
DROP FUNCTION IF EXISTS public.complete_production_order(UUID, INT, TEXT);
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
  v_user_role TEXT;
BEGIN
  -- Authorization check
  SELECT COALESCE(raw_user_meta_data ->> 'role', '') INTO v_user_role
  FROM auth.users WHERE id = auth.uid();

  IF v_user_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only managers and production users can complete production orders';
  END IF;

  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status = 'material_issued'
    AND material_status = 'fully_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found, not in material_issued status, or materials not fully issued';
  END IF;

  IF p_actual_qty <= 0 THEN
    RAISE EXCEPTION 'Actual quantity must be greater than 0';
  END IF;

  IF p_actual_qty > v_order.quantity THEN
    RAISE EXCEPTION 'Actual quantity (%) cannot exceed planned quantity (%)', p_actual_qty, v_order.quantity;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.finished_goods
    WHERE production_order_id = p_order_id
  ) THEN
    RAISE EXCEPTION 'This production order has already been completed. Finished goods already exist.';
  END IF;

  v_batch_number := public.generate_batch_number();

  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, notes, produced_by, batch_number, billable
  ) VALUES (
    v_order.branch_id, p_order_id, v_order.product_id, v_order.sub_product_id,
    p_actual_qty, 'pending', p_notes, auth.uid(), v_batch_number, FALSE
  ) RETURNING id INTO v_fg_id;

  v_variance := p_actual_qty - v_order.quantity;
  v_yield_pct := ROUND((p_actual_qty::NUMERIC / v_order.quantity) * 100, 1);

  UPDATE public.production_orders
  SET status = 'completed',
      actual_qty = p_actual_qty,
      production_status = 'completed',
      notes = COALESCE(p_notes, notes),
      updated_at = NOW()
  WHERE id = p_order_id;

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

-- issue_production_materials: require manager role
DROP FUNCTION IF EXISTS public.issue_production_materials(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.issue_production_materials(
  p_order_id UUID,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order RECORD;
  v_bom RECORD;
  v_stock NUMERIC;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_required NUMERIC;
  v_insufficient TEXT[] := '{}';
  v_total_materials INT := 0;
  v_issued_materials INT := 0;
  v_ref_number TEXT;
  v_user_role TEXT;
BEGIN
  -- Authorization check
  SELECT COALESCE(raw_user_meta_data ->> 'role', '') INTO v_user_role
  FROM auth.users WHERE id = auth.uid();

  IF v_user_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only managers and production users can issue materials';
  END IF;

  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status IN ('pending', 'in_progress')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found or not in a receivable status';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.material_consumption
    WHERE production_order_id = p_order_id AND cancelled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Materials have already been issued for this production order';
  END IF;

  v_ref_number := 'MI-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' || LEFT(p_order_id::TEXT, 8);

  FOR v_bom IN
    SELECT pm.raw_material_id, pm.quantity, rm.name, rm.unit
    FROM public.product_materials pm
    JOIN public.raw_materials rm ON rm.id = pm.raw_material_id
    WHERE pm.product_id = v_order.product_id
  LOOP
    v_total_materials := v_total_materials + 1;
    v_required := v_bom.quantity * v_order.quantity;
    SELECT COALESCE(quantity, 0) INTO v_stock
    FROM public.raw_material_stock
    WHERE raw_material_id = v_bom.raw_material_id
      AND branch_id = v_order.branch_id;

    IF v_stock IS NULL OR v_stock < v_required THEN
      v_insufficient := array_append(v_insufficient,
        v_bom.name || ' (need ' || v_required || ' ' || v_bom.unit || ', have ' || COALESCE(v_stock, 0) || ')');
    END IF;
  END LOOP;

  IF v_order.sub_product_id IS NOT NULL THEN
    FOR v_bom IN
      SELECT spm.raw_material_id, spm.quantity, rm.name, rm.unit
      FROM public.sub_product_materials spm
      JOIN public.raw_materials rm ON rm.id = spm.raw_material_id
      WHERE spm.sub_product_id = v_order.sub_product_id
    LOOP
      v_total_materials := v_total_materials + 1;
      v_required := v_bom.quantity * v_order.quantity;
      SELECT COALESCE(quantity, 0) INTO v_stock
      FROM public.raw_material_stock
      WHERE raw_material_id = v_bom.raw_material_id
        AND branch_id = v_order.branch_id;

      IF v_stock IS NULL OR v_stock < v_required THEN
        v_insufficient := array_append(v_insufficient,
          v_bom.name || ' (need ' || v_required || ' ' || v_bom.unit || ', have ' || COALESCE(v_stock, 0) || ')');
      END IF;
    END LOOP;
  END IF;

  IF array_length(v_insufficient, 1) > 0 THEN
    UPDATE public.production_orders
    SET material_status = 'blocked', updated_at = NOW()
    WHERE id = p_order_id;

    RAISE EXCEPTION 'Insufficient raw materials: %. Material issue blocked.', array_to_string(v_insufficient, '; ');
  END IF;

  FOR v_bom IN
    SELECT pm.raw_material_id, pm.quantity, rm.unit
    FROM public.product_materials pm
    JOIN public.raw_materials rm ON rm.id = pm.raw_material_id
    WHERE pm.product_id = v_order.product_id
  LOOP
    v_required := v_bom.quantity * v_order.quantity;

    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_bom.raw_material_id
      AND branch_id = v_order.branch_id;
    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_stock_after := v_stock_before - v_required;

    UPDATE public.raw_material_stock
    SET quantity = quantity - v_required, updated_at = NOW()
    WHERE raw_material_id = v_bom.raw_material_id
      AND branch_id = v_order.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_bom.raw_material_id, v_order.branch_id, GREATEST(v_stock_after, 0));
    END IF;

    INSERT INTO public.material_consumption (
      branch_id, production_order_id, raw_material_id, quantity, unit,
      consumed_by, product_id, sub_product_id,
      previous_stock, new_stock, reference_number
    ) VALUES (
      v_order.branch_id, p_order_id, v_bom.raw_material_id, v_required, v_bom.unit,
      auth.uid(), v_order.product_id, v_order.sub_product_id,
      v_stock_before, GREATEST(v_stock_after, 0), v_ref_number
    );

    INSERT INTO public.inventory_logs (
      branch_id, raw_material_id, change_type, quantity_change,
      previous_stock, new_stock, reference_id, created_by, notes
    ) VALUES (
      v_order.branch_id, v_bom.raw_material_id, 'PRODUCTION_CONSUMPTION', -(v_required),
      v_stock_before::INT, GREATEST(v_stock_after, 0)::INT,
      v_ref_number, auth.uid(),
      'Material Issue ' || v_ref_number || ' for PO #' || LEFT(p_order_id::TEXT, 8)
    );

    v_issued_materials := v_issued_materials + 1;
  END LOOP;

  IF v_order.sub_product_id IS NOT NULL THEN
    FOR v_bom IN
      SELECT spm.raw_material_id, spm.quantity, rm.unit
      FROM public.sub_product_materials spm
      JOIN public.raw_materials rm ON rm.id = spm.raw_material_id
      WHERE spm.sub_product_id = v_order.sub_product_id
    LOOP
      v_required := v_bom.quantity * v_order.quantity;

      SELECT COALESCE(quantity, 0) INTO v_stock_before
      FROM public.raw_material_stock
      WHERE raw_material_id = v_bom.raw_material_id
        AND branch_id = v_order.branch_id;
      IF NOT FOUND THEN v_stock_before := 0; END IF;

      v_stock_after := v_stock_before - v_required;

      UPDATE public.raw_material_stock
      SET quantity = quantity - v_required, updated_at = NOW()
      WHERE raw_material_id = v_bom.raw_material_id
        AND branch_id = v_order.branch_id;

      IF NOT FOUND THEN
        INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
        VALUES (v_bom.raw_material_id, v_order.branch_id, GREATEST(v_stock_after, 0));
      END IF;

      INSERT INTO public.material_consumption (
        branch_id, production_order_id, raw_material_id, quantity, unit,
        consumed_by, product_id, sub_product_id,
        previous_stock, new_stock, reference_number
      ) VALUES (
        v_order.branch_id, p_order_id, v_bom.raw_material_id, v_required, v_bom.unit,
        auth.uid(), v_order.product_id, v_order.sub_product_id,
        v_stock_before, GREATEST(v_stock_after, 0), v_ref_number
      );

      INSERT INTO public.inventory_logs (
        branch_id, raw_material_id, change_type, quantity_change,
        previous_stock, new_stock, reference_id, created_by, notes
      ) VALUES (
        v_order.branch_id, v_bom.raw_material_id, 'PRODUCTION_CONSUMPTION', -(v_required),
        v_stock_before::INT, GREATEST(v_stock_after, 0)::INT,
        v_ref_number, auth.uid(),
        'Material Issue ' || v_ref_number || ' (sub-product) for PO #' || LEFT(p_order_id::TEXT, 8)
      );

      v_issued_materials := v_issued_materials + 1;
    END LOOP;
  END IF;

  UPDATE public.production_orders
  SET status = 'material_issued',
      material_status = 'fully_issued',
      updated_at = NOW()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'status', 'material_issued',
    'material_status', 'fully_issued',
    'materials_issued', v_issued_materials,
    'total_materials', v_total_materials,
    'reference_number', v_ref_number
  );
END;
$$;

-- cancel_material_issue: require manager role
DROP FUNCTION IF EXISTS public.cancel_material_issue(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.cancel_material_issue(
  p_order_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order RECORD;
  v_mc RECORD;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_ref_number TEXT;
  v_reversed_count INT := 0;
  v_user_role TEXT;
BEGIN
  -- Authorization check
  SELECT COALESCE(raw_user_meta_data ->> 'role', '') INTO v_user_role
  FROM auth.users WHERE id = auth.uid();

  IF v_user_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only managers and production users can cancel material issues';
  END IF;

  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status = 'material_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found or not in material_issued status';
  END IF;

  SELECT reference_number INTO v_ref_number
  FROM public.material_consumption
  WHERE production_order_id = p_order_id AND cancelled_at IS NULL
  LIMIT 1;

  IF v_ref_number IS NULL THEN
    RAISE EXCEPTION 'No active material issue found for this order';
  END IF;

  FOR v_mc IN
    SELECT * FROM public.material_consumption
    WHERE production_order_id = p_order_id AND cancelled_at IS NULL
  LOOP
    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_mc.raw_material_id
      AND branch_id = v_order.branch_id;
    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_stock_after := v_stock_before + v_mc.quantity;

    UPDATE public.raw_material_stock
    SET quantity = quantity + v_mc.quantity, updated_at = NOW()
    WHERE raw_material_id = v_mc.raw_material_id
      AND branch_id = v_order.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_mc.raw_material_id, v_order.branch_id, v_stock_after);
    END IF;

    INSERT INTO public.inventory_logs (
      branch_id, raw_material_id, change_type, quantity_change,
      previous_stock, new_stock, reference_id, created_by, notes
    ) VALUES (
      v_order.branch_id, v_mc.raw_material_id, 'MATERIAL_ISSUE_REVERSAL', v_mc.quantity,
      v_stock_before::INT, v_stock_after::INT,
      v_ref_number || '-REVERSE', auth.uid(),
      'Reversal of ' || v_ref_number || ': ' || COALESCE(p_reason, 'No reason provided')
    );

    UPDATE public.material_consumption
    SET cancelled_at = NOW(),
        cancelled_by = auth.uid(),
        cancel_reason = p_reason
    WHERE id = v_mc.id;

    v_reversed_count := v_reversed_count + 1;
  END LOOP;

  UPDATE public.production_orders
  SET status = 'pending',
      material_status = 'not_issued',
      updated_at = NOW()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'status', 'pending',
    'material_status', 'not_issued',
    'materials_reversed', v_reversed_count,
    'reference_number', v_ref_number
  );
END;
$$;

-- start_production: require manager role
DROP FUNCTION IF EXISTS public.start_production(UUID);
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
  v_user_role TEXT;
BEGIN
  -- Authorization check
  SELECT COALESCE(raw_user_meta_data ->> 'role', '') INTO v_user_role
  FROM auth.users WHERE id = auth.uid();

  IF v_user_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only managers and production users can start production';
  END IF;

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

-- -------------------------------------------------------
-- 3. Add notification type for production_completed
--    to useNotifications ROLE_NOTIFICATION_MAP
--    (handled in frontend TypeScript)
-- -------------------------------------------------------

-- -------------------------------------------------------
-- 4. Verify the auto_add_production_to_inventory trigger
--    still exists and works for daily production entries
-- -------------------------------------------------------
-- This trigger is needed for the daily production entry flow
-- (when users enter completed_qty on the Dashboard/MonthlyTarget pages).
-- It adds finished goods to the inventory table.

-- Verify trigger exists (do not recreate if already present)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_auto_add_production_to_inventory'
  ) THEN
    RAISE NOTICE 'WARNING: trg_auto_add_production_to_inventory trigger not found. It may have been dropped.';
  END IF;
END $$;
