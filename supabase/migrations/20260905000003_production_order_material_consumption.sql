-- Process 6: Production Order → Material Consumption
-- Separate from production_entries (which has auto-deduct triggers)

-- 1. Production Orders table
CREATE TABLE IF NOT EXISTS public.production_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'material_issued', 'completed', 'cancelled')),
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_production_orders_branch ON public.production_orders(branch_id);
CREATE INDEX IF NOT EXISTS idx_production_orders_status ON public.production_orders(status);
CREATE INDEX IF NOT EXISTS idx_production_orders_product ON public.production_orders(product_id);

ALTER TABLE public.production_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all production_orders" ON public.production_orders;
CREATE POLICY "auth all production_orders"
  ON public.production_orders FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 2. Material Consumption table
CREATE TABLE IF NOT EXISTS public.material_consumption (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  production_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  quantity NUMERIC NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL DEFAULT 'pcs',
  consumed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_material_consumption_order ON public.material_consumption(production_order_id);
CREATE INDEX IF NOT EXISTS idx_material_consumption_material ON public.material_consumption(raw_material_id);
CREATE INDEX IF NOT EXISTS idx_material_consumption_branch ON public.material_consumption(branch_id);

ALTER TABLE public.material_consumption ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all material_consumption" ON public.material_consumption;
CREATE POLICY "auth all material_consumption"
  ON public.material_consumption FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 3. RPC: Issue materials for a production order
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
  v_required NUMERIC;
  v_insufficient TEXT[] := '{}';
BEGIN
  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
    AND status IN ('pending', 'in_progress')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order not found or not in a receivable status';
  END IF;

  -- Check BOM from product_materials (parent product)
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

    IF v_stock IS NULL OR v_stock < v_required THEN
      v_insufficient := array_append(v_insufficient,
        v_bom.name || ' (need ' || v_required || ' ' || v_bom.unit || ', have ' || COALESCE(v_stock, 0) || ')');
    END IF;
  END LOOP;

  -- Check BOM from sub_product_materials (if sub-product)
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

      IF v_stock IS NULL OR v_stock < v_required THEN
        v_insufficient := array_append(v_insufficient,
          v_bom.name || ' (need ' || v_required || ' ' || v_bom.unit || ', have ' || COALESCE(v_stock, 0) || ')');
      END IF;
    END LOOP;
  END IF;

  IF array_length(v_insufficient, 1) > 0 THEN
    RAISE EXCEPTION 'Insufficient raw materials: %', array_to_string(v_insufficient, '; ');
  END IF;

  -- All sufficient — deduct stock and record consumption (product materials)
  FOR v_bom IN
    SELECT pm.raw_material_id, pm.quantity, rm.unit
    FROM public.product_materials pm
    JOIN public.raw_materials rm ON rm.id = pm.raw_material_id
    WHERE pm.product_id = v_order.product_id
  LOOP
    v_required := v_bom.quantity * v_order.quantity;

    -- Deduct from raw_material_stock
    UPDATE public.raw_material_stock
    SET quantity = quantity - v_required, updated_at = NOW()
    WHERE raw_material_id = v_bom.raw_material_id
      AND branch_id = v_order.branch_id;

    -- Record consumption
    INSERT INTO public.material_consumption (
      branch_id, production_order_id, raw_material_id, quantity, unit, consumed_by
    ) VALUES (
      v_order.branch_id, p_order_id, v_bom.raw_material_id, v_required, v_bom.unit, auth.uid()
    );
  END LOOP;

  -- Deduct and record sub-product materials
  IF v_order.sub_product_id IS NOT NULL THEN
    FOR v_bom IN
      SELECT spm.raw_material_id, spm.quantity, rm.unit
      FROM public.sub_product_materials spm
      JOIN public.raw_materials rm ON rm.id = spm.raw_material_id
      WHERE spm.sub_product_id = v_order.sub_product_id
    LOOP
      v_required := v_bom.quantity * v_order.quantity;

      UPDATE public.raw_material_stock
      SET quantity = quantity - v_required, updated_at = NOW()
      WHERE raw_material_id = v_bom.raw_material_id
        AND branch_id = v_order.branch_id;

      INSERT INTO public.material_consumption (
        branch_id, production_order_id, raw_material_id, quantity, unit, consumed_by
      ) VALUES (
        v_order.branch_id, p_order_id, v_bom.raw_material_id, v_required, v_bom.unit, auth.uid()
      );
    END LOOP;
  END IF;

  -- Update order status
  UPDATE public.production_orders
  SET status = 'material_issued', updated_at = NOW()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'status', 'material_issued'
  );
END;
$$;
