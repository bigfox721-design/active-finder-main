-- Process 17: Raw Material Stock → Production Material Issue (ENHANCED)
-- Connects Production Order/BOM workflow with Raw Material Inventory.
-- Adds inventory ledger entries, material_status tracking, duplicate prevention,
-- cancel/reversal, and fixes the double-deduction bug in complete_production_order.

-- ════════════════════════════════════════════════════════════════
-- 1. Add PRODUCTION_CONSUMPTION to inventory_logs.change_type
-- ════════════════════════════════════════════════════════════════
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'inventory_logs_change_type_check'
  ) THEN
    ALTER TABLE public.inventory_logs
      DROP CONSTRAINT inventory_logs_change_type_check;
  END IF;
END $$;

ALTER TABLE public.inventory_logs
  ADD CONSTRAINT inventory_logs_change_type_check
    CHECK (change_type IN ('sale', 'production', 'manual', 'transfer', 'PURCHASE_RECEIPT', 'PRODUCTION_CONSUMPTION', 'MATERIAL_ISSUE_REVERSAL'));

-- ════════════════════════════════════════════════════════════════
-- 2. Add material_status to production_orders
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS material_status TEXT NOT NULL DEFAULT 'not_issued'
    CHECK (material_status IN ('not_issued', 'partially_issued', 'fully_issued', 'blocked'));

UPDATE public.production_orders
SET material_status = 'fully_issued'
WHERE status IN ('material_issued', 'completed');

UPDATE public.production_orders
SET material_status = 'not_issued'
WHERE status IN ('pending', 'in_progress');

-- ════════════════════════════════════════════════════════════════
-- 3. Enhance material_consumption with full audit fields
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.material_consumption
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS previous_stock NUMERIC,
  ADD COLUMN IF NOT EXISTS new_stock NUMERIC,
  ADD COLUMN IF NOT EXISTS reference_number TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

-- ════════════════════════════════════════════════════════════════
-- 4. Rewrite issue_production_materials → full audit trail
-- ════════════════════════════════════════════════════════════════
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
BEGIN
  -- 1. Lock the order (must be pending or in_progress)
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status IN ('pending', 'in_progress')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found or not in a receivable status';
  END IF;

  -- Duplicate prevention
  IF EXISTS (
    SELECT 1 FROM public.material_consumption
    WHERE production_order_id = p_order_id AND cancelled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Materials have already been issued for this production order';
  END IF;

  -- Generate reference number
  v_ref_number := 'MI-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' || LEFT(p_order_id::TEXT, 8);

  -- 2. Check BOM from product_materials (parent product)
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

  -- 3. Check BOM from sub_product_materials (if sub-product)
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

  -- 4. If insufficient, mark as blocked and raise exception
  IF array_length(v_insufficient, 1) > 0 THEN
    UPDATE public.production_orders
    SET material_status = 'blocked', updated_at = NOW()
    WHERE id = p_order_id;

    RAISE EXCEPTION 'Insufficient raw materials: %. Material issue blocked.', array_to_string(v_insufficient, '; ');
  END IF;

  -- 5. All sufficient — deduct stock and record consumption (product materials)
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

  -- 6. Deduct and record sub-product materials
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

  -- 7. Update order status + material_status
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

-- ════════════════════════════════════════════════════════════════
-- 5. Cancel Material Issue → reverse stock + maintain audit trail
-- ════════════════════════════════════════════════════════════════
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
BEGIN
  -- Lock the order (must be material_issued)
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status = 'material_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found or not in material_issued status';
  END IF;

  -- Get reference number from existing consumption
  SELECT reference_number INTO v_ref_number
  FROM public.material_consumption
  WHERE production_order_id = p_order_id AND cancelled_at IS NULL
  LIMIT 1;

  IF v_ref_number IS NULL THEN
    RAISE EXCEPTION 'No active material issue found for this order';
  END IF;

  -- Reverse each consumption record
  FOR v_mc IN
    SELECT * FROM public.material_consumption
    WHERE production_order_id = p_order_id AND cancelled_at IS NULL
  LOOP
    -- Get current stock before reversal
    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_mc.raw_material_id
      AND branch_id = v_order.branch_id;
    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_stock_after := v_stock_before + v_mc.quantity;

    -- Add stock back
    UPDATE public.raw_material_stock
    SET quantity = quantity + v_mc.quantity, updated_at = NOW()
    WHERE raw_material_id = v_mc.raw_material_id
      AND branch_id = v_order.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_mc.raw_material_id, v_order.branch_id, v_stock_after);
    END IF;

    -- Create reversal inventory log
    INSERT INTO public.inventory_logs (
      branch_id, raw_material_id, change_type, quantity_change,
      previous_stock, new_stock, reference_id, created_by, notes
    ) VALUES (
      v_order.branch_id, v_mc.raw_material_id, 'MATERIAL_ISSUE_REVERSAL', v_mc.quantity,
      v_stock_before::INT, v_stock_after::INT,
      v_ref_number || '-REVERSE', auth.uid(),
      'Reversal of ' || v_ref_number || ': ' || COALESCE(p_reason, 'No reason provided')
    );

    -- Mark consumption as cancelled
    UPDATE public.material_consumption
    SET cancelled_at = NOW(),
        cancelled_by = auth.uid(),
        cancel_reason = p_reason
    WHERE id = v_mc.id;

    v_reversed_count := v_reversed_count + 1;
  END LOOP;

  -- Reset order status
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

-- ════════════════════════════════════════════════════════════════
-- 6. Fix complete_production_order → skip production_entries insert
--    (prevents double deduction via legacy trigger)
-- ════════════════════════════════════════════════════════════════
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
    AND material_status = 'fully_issued'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found, not in material_issued status, or materials not fully issued';
  END IF;

  IF p_actual_qty <= 0 THEN
    RAISE EXCEPTION 'Actual quantity must be greater than 0';
  END IF;

  UPDATE public.production_orders
  SET status = 'completed',
      actual_qty = p_actual_qty,
      notes = COALESCE(p_notes, notes),
      updated_at = NOW()
  WHERE id = p_order_id;

  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, notes, produced_by
  ) VALUES (
    v_order.branch_id, p_order_id, v_order.product_id, v_order.sub_product_id,
    p_actual_qty, 'pending', p_notes, auth.uid()
  );

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'actual_qty', p_actual_qty,
    'status', 'completed',
    'qa_status', 'pending'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 7. Get material requirements (for UI display)
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.get_material_requirements(
  p_order_id UUID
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
  v_required NUMERIC;
  v_result JSONB := '[]'::JSONB;
  v_material_status TEXT := 'available';
BEGIN
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found';
  END IF;

  FOR v_bom IN
    SELECT pm.raw_material_id, pm.quantity, rm.name, rm.unit
    FROM public.product_materials pm
    JOIN public.raw_materials rm ON rm.id = pm.raw_material_id
    WHERE pm.product_id = v_order.product_id
  LOOP
    v_required := v_bom.quantity * v_order.quantity;
    SELECT COALESCE(quantity, 0) INTO v_stock
    FROM public.raw_material_stock
    WHERE raw_material_id = v_bom.raw_material_id
      AND branch_id = v_order.branch_id;
    IF NOT FOUND THEN v_stock := 0; END IF;

    v_result := v_result || jsonb_build_object(
      'raw_material_id', v_bom.raw_material_id,
      'name', v_bom.name,
      'unit', v_bom.unit,
      'per_unit', v_bom.quantity,
      'required', v_required,
      'available', v_stock,
      'shortage', GREATEST(v_required - v_stock, 0),
      'status', CASE WHEN v_stock >= v_required THEN 'available' ELSE 'shortage' END
    );

    IF v_stock < v_required THEN
      v_material_status := 'shortage';
    END IF;
  END LOOP;

  IF v_order.sub_product_id IS NOT NULL THEN
    FOR v_bom IN
      SELECT spm.raw_material_id, spm.quantity, rm.name, rm.unit
      FROM public.sub_product_materials spm
      JOIN public.raw_materials rm ON rm.id = spm.raw_material_id
      WHERE spm.sub_product_id = v_order.sub_product_id
    LOOP
      v_required := v_bom.quantity * v_order.quantity;
      SELECT COALESCE(quantity, 0) INTO v_stock
      FROM public.raw_material_stock
      WHERE raw_material_id = v_bom.raw_material_id
        AND branch_id = v_order.branch_id;
      IF NOT FOUND THEN v_stock := 0; END IF;

      v_result := v_result || jsonb_build_object(
        'raw_material_id', v_bom.raw_material_id,
        'name', v_bom.name,
        'unit', v_bom.unit,
        'per_unit', v_bom.quantity,
        'required', v_required,
        'available', v_stock,
        'shortage', GREATEST(v_required - v_stock, 0),
        'status', CASE WHEN v_stock >= v_required THEN 'available' ELSE 'shortage' END
      );

      IF v_stock < v_required THEN
        v_material_status := 'shortage';
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'order_id', p_order_id,
    'material_status', v_material_status,
    'materials', v_result
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 8. Update raw_material_stock_summary view
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.raw_material_stock_summary AS
SELECT
  rm.id AS raw_material_id,
  rm.name AS raw_material_name,
  rm.unit,
  COALESCE(rms.quantity, 0) AS current_stock,
  COALESCE((
    SELECT SUM(il.quantity_change)
    FROM public.inventory_logs il
    WHERE il.raw_material_id = rm.id
      AND il.change_type = 'PURCHASE_RECEIPT'
  ), 0) AS total_purchased,
  COALESCE((
    SELECT ABS(SUM(il.quantity_change))
    FROM public.inventory_logs il
    WHERE il.raw_material_id = rm.id
      AND il.change_type IN ('production', 'PRODUCTION_CONSUMPTION')
  ), 0) AS total_consumed,
  COALESCE(rms.quantity, 0) AS available_stock,
  (
    SELECT MAX(il.created_at)
    FROM public.inventory_logs il
    WHERE il.raw_material_id = rm.id
      AND il.change_type = 'PURCHASE_RECEIPT'
  ) AS last_receipt_date
FROM public.raw_materials rm
LEFT JOIN public.raw_material_stock rms ON rms.raw_material_id = rm.id;
