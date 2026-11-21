-- FIX: Remove Check 3 (parent→sub) which causes double deduction
-- Keep only: product_materials + sub_product_materials (no overlap)

DROP TRIGGER IF EXISTS trg_deduct_raw_materials_insert ON public.production_entries;
DROP TRIGGER IF EXISTS trg_deduct_raw_materials_update ON public.production_entries;

CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_diff NUMERIC;
  v_stock_before NUMERIC;
  v_new_stock NUMERIC;
  v_mat RECORD;
BEGIN
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN RETURN NEW; END IF;
  IF NEW.branch_id IS NULL THEN RETURN NEW; END IF;

  IF TG_OP = 'UPDATE' THEN
    IF COALESCE(OLD.completed_qty, 0) = NEW.completed_qty THEN RETURN NEW; END IF;
    v_diff := NEW.completed_qty - COALESCE(OLD.completed_qty, 0);
  ELSE
    v_diff := NEW.completed_qty;
  END IF;

  IF v_diff <= 0 THEN RETURN NEW; END IF;

  -- Check product_materials
  FOR v_mat IN
    SELECT pm.raw_material_id, pm.quantity
    FROM public.product_materials pm
    WHERE pm.product_id = NEW.product_id
  LOOP
    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_mat.raw_material_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_new_stock := GREATEST(v_stock_before - (v_mat.quantity * v_diff), 0);

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_mat.raw_material_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_mat.raw_material_id, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_mat.raw_material_id, 'production', -(v_mat.quantity * v_diff), v_stock_before, v_new_stock,
      'Auto deduct ' || TG_OP);
  END LOOP;

  -- Check sub_product_materials ONLY (no parent→sub fallback)
  FOR v_mat IN
    SELECT spm.raw_material_id, spm.quantity
    FROM public.sub_product_materials spm
    WHERE spm.sub_product_id = NEW.product_id
  LOOP
    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_mat.raw_material_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_new_stock := GREATEST(v_stock_before - (v_mat.quantity * v_diff), 0);

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_mat.raw_material_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_mat.raw_material_id, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_mat.raw_material_id, 'production', -(v_mat.quantity * v_diff), v_stock_before, v_new_stock,
      'Auto deduct sub ' || TG_OP);
  END LOOP;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_deduct_raw_materials_insert
  AFTER INSERT ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty > 0)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();

CREATE TRIGGER trg_deduct_raw_materials_update
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();

-- RESET AND RECALCULATE everything cleanly
DO $$
DECLARE
  rec RECORD;
  v_diff NUMERIC;
  v_stock_before NUMERIC;
  v_new_stock NUMERIC;
  v_mat RECORD;
BEGIN
  -- Step 1: Undo ALL previous production deductions
  FOR rec IN
    SELECT il.raw_material_id, il.branch_id, SUM(ABS(il.quantity_change)) as total_deducted
    FROM public.inventory_logs il
    WHERE il.change_type = 'production' AND il.raw_material_id IS NOT NULL
    GROUP BY il.raw_material_id, il.branch_id
  LOOP
    UPDATE public.raw_material_stock
    SET quantity = quantity + rec.total_deducted, updated_at = now()
    WHERE raw_material_id = rec.raw_material_id AND branch_id = rec.branch_id;
  END LOOP;

  -- Step 2: Clear old production logs
  DELETE FROM public.inventory_logs WHERE change_type = 'production' AND raw_material_id IS NOT NULL;

  -- Step 3: Re-deduct correctly for each production entry
  FOR rec IN
    SELECT pe.product_id, pe.completed_qty, pe.branch_id
    FROM public.production_entries pe
    WHERE pe.completed_qty > 0 AND pe.branch_id IS NOT NULL
  LOOP
    -- product_materials
    FOR v_mat IN
      SELECT pm.raw_material_id, pm.quantity FROM public.product_materials pm WHERE pm.product_id = rec.product_id
    LOOP
      v_diff := v_mat.quantity * rec.completed_qty;
      SELECT COALESCE(quantity, 0) INTO v_stock_before FROM public.raw_material_stock WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;
      IF NOT FOUND THEN v_stock_before := 0; END IF;
      v_new_stock := GREATEST(v_stock_before - v_diff, 0);
      UPDATE public.raw_material_stock SET quantity = v_new_stock, updated_at = now() WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;
      IF NOT FOUND THEN INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity) VALUES (v_mat.raw_material_id, rec.branch_id, v_new_stock); END IF;
      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes) VALUES (rec.branch_id, v_mat.raw_material_id, 'production', -v_diff, v_stock_before, v_new_stock, 'Retroactive deduct');
    END LOOP;

    -- sub_product_materials ONLY
    FOR v_mat IN
      SELECT spm.raw_material_id, spm.quantity FROM public.sub_product_materials spm WHERE spm.sub_product_id = rec.product_id
    LOOP
      v_diff := v_mat.quantity * rec.completed_qty;
      SELECT COALESCE(quantity, 0) INTO v_stock_before FROM public.raw_material_stock WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;
      IF NOT FOUND THEN v_stock_before := 0; END IF;
      v_new_stock := GREATEST(v_stock_before - v_diff, 0);
      UPDATE public.raw_material_stock SET quantity = v_new_stock, updated_at = now() WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;
      IF NOT FOUND THEN INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity) VALUES (v_mat.raw_material_id, rec.branch_id, v_new_stock); END IF;
      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes) VALUES (rec.branch_id, v_mat.raw_material_id, 'production', -v_diff, v_stock_before, v_new_stock, 'Retroactive deduct sub');
    END LOOP;
  END LOOP;
END $$;
