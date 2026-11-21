-- Fix trigger to check both product_materials AND sub_product_materials
-- for ANY product_id (parent or sub)

DROP TRIGGER IF EXISTS trg_deduct_raw_materials ON public.production_entries;

CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_product_id UUID;
  v_completed_qty NUMERIC;
  v_prev_qty NUMERIC;
  v_material RECORD;
  v_stock NUMERIC;
  v_deducted BOOLEAN := FALSE;
BEGIN
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN RETURN NEW; END IF;
  IF OLD.completed_qty = NEW.completed_qty THEN RETURN NEW; END IF;

  v_product_id := NEW.product_id;
  v_completed_qty := NEW.completed_qty;
  v_prev_qty := COALESCE(OLD.completed_qty, 0);

  -- Check 1: Try product_materials (for products without sub-products)
  FOR v_material IN
    SELECT pm.raw_material_id, pm.quantity
    FROM public.product_materials pm
    WHERE pm.product_id = v_product_id
  LOOP
    SELECT quantity INTO v_stock FROM public.raw_material_stock
    WHERE raw_material_id = v_material.raw_material_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN v_stock := 0; END IF;

    PERFORM public.deduct_raw_material_stock(
      v_material.raw_material_id, NEW.branch_id,
      v_material.quantity * (v_completed_qty - v_prev_qty)
    );

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_material.raw_material_id, 'production',
      -(v_material.quantity * (v_completed_qty - v_prev_qty)),
      v_stock, v_stock - (v_material.quantity * (v_completed_qty - v_prev_qty)),
      'Material deduct - ' || v_product_id::TEXT);
    v_deducted := TRUE;
  END LOOP;

  -- Check 2: Try sub_product_materials (for sub-products)
  FOR v_material IN
    SELECT spm.raw_material_id, spm.quantity
    FROM public.sub_product_materials spm
    WHERE spm.sub_product_id = v_product_id
  LOOP
    SELECT quantity INTO v_stock FROM public.raw_material_stock
    WHERE raw_material_id = v_material.raw_material_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN v_stock := 0; END IF;

    PERFORM public.deduct_raw_material_stock(
      v_material.raw_material_id, NEW.branch_id,
      v_material.quantity * (v_completed_qty - v_prev_qty)
    );

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_material.raw_material_id, 'production',
      -(v_material.quantity * (v_completed_qty - v_prev_qty)),
      v_stock, v_stock - (v_material.quantity * (v_completed_qty - v_prev_qty)),
      'Material deduct - ' || v_product_id::TEXT);
    v_deducted := TRUE;
  END LOOP;

  -- Check 3: If parent product has sub-products, check ALL sub-products materials
  IF NOT v_deducted THEN
    FOR v_material IN
      SELECT spm.raw_material_id, spm.quantity
      FROM public.sub_products sp
      JOIN public.sub_product_materials spm ON spm.sub_product_id = sp.id
      WHERE sp.product_id = v_product_id
    LOOP
      SELECT quantity INTO v_stock FROM public.raw_material_stock
      WHERE raw_material_id = v_material.raw_material_id AND branch_id = NEW.branch_id;
      IF NOT FOUND THEN v_stock := 0; END IF;

      PERFORM public.deduct_raw_material_stock(
        v_material.raw_material_id, NEW.branch_id,
        v_material.quantity * (v_completed_qty - v_prev_qty)
      );

      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (NEW.branch_id, v_material.raw_material_id, 'production',
        -(v_material.quantity * (v_completed_qty - v_prev_qty)),
        v_stock, v_stock - (v_material.quantity * (v_completed_qty - v_prev_qty)),
        'Material deduct from sub - ' || v_product_id::TEXT);
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_deduct_raw_materials
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();
