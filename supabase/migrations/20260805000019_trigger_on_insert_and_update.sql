-- Fix: Deduct raw materials on BOTH INSERT and UPDATE
-- INSERT: deduct for the full completed_qty
-- UPDATE: deduct for the difference

DROP TRIGGER IF EXISTS trg_deduct_raw_materials ON public.production_entries;

CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_diff NUMERIC;
  v_stock_before NUMERIC;
  v_new_stock NUMERIC;
  v_rmid UUID;
  v_rmqty NUMERIC;
  v_mat RECORD;
BEGIN
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN RETURN NEW; END IF;
  IF NEW.branch_id IS NULL THEN RETURN NEW; END IF;

  -- Calculate the difference
  IF TG_OP = 'UPDATE' THEN
    IF COALESCE(OLD.completed_qty, 0) = NEW.completed_qty THEN RETURN NEW; END IF;
    v_diff := NEW.completed_qty - COALESCE(OLD.completed_qty, 0);
  ELSE
    v_diff := NEW.completed_qty;
  END IF;

  IF v_diff <= 0 THEN RETURN NEW; END IF;

  -- Check 1: product_materials for THIS product_id
  FOR v_mat IN
    SELECT pm.raw_material_id, pm.quantity
    FROM public.product_materials pm
    WHERE pm.product_id = NEW.product_id
  LOOP
    v_rmid := v_mat.raw_material_id;
    v_rmqty := v_mat.quantity * v_diff;

    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_new_stock := GREATEST(v_stock_before - v_rmqty, 0);

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_rmid, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_rmid, 'production', -v_rmqty, v_stock_before, v_new_stock,
      'Auto deduct - ' || TG_OP || ' on production');
  END LOOP;

  -- Check 2: sub_product_materials for THIS product_id
  FOR v_mat IN
    SELECT spm.raw_material_id, spm.quantity
    FROM public.sub_product_materials spm
    WHERE spm.sub_product_id = NEW.product_id
  LOOP
    v_rmid := v_mat.raw_material_id;
    v_rmqty := v_mat.quantity * v_diff;

    SELECT COALESCE(quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN v_stock_before := 0; END IF;

    v_new_stock := GREATEST(v_stock_before - v_rmqty, 0);

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_rmid, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_rmid, 'production', -v_rmqty, v_stock_before, v_new_stock,
      'Auto deduct sub - ' || TG_OP || ' on production');
  END LOOP;

  -- Check 3: parent product -> check ALL sub-products
  IF NOT EXISTS (
    SELECT 1 FROM public.product_materials WHERE product_id = NEW.product_id
  ) AND NOT EXISTS (
    SELECT 1 FROM public.sub_product_materials WHERE sub_product_id = NEW.product_id
  ) THEN
    FOR v_mat IN
      SELECT spm.raw_material_id, spm.quantity
      FROM public.sub_products sp
      JOIN public.sub_product_materials spm ON spm.sub_product_id = sp.id
      WHERE sp.product_id = NEW.product_id
    LOOP
      v_rmid := v_mat.raw_material_id;
      v_rmqty := v_mat.quantity * v_diff;

      SELECT COALESCE(quantity, 0) INTO v_stock_before
      FROM public.raw_material_stock
      WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

      IF NOT FOUND THEN v_stock_before := 0; END IF;

      v_new_stock := GREATEST(v_stock_before - v_rmqty, 0);

      UPDATE public.raw_material_stock
      SET quantity = v_new_stock, updated_at = now()
      WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

      IF NOT FOUND THEN
        INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
        VALUES (v_rmid, NEW.branch_id, v_new_stock);
      END IF;

      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (NEW.branch_id, v_rmid, 'production', -v_rmqty, v_stock_before, v_new_stock,
        'Auto deduct parent-sub - ' || TG_OP || ' on production');
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

-- Fire on INSERT (new entry with completed_qty > 0)
CREATE TRIGGER trg_deduct_raw_materials_insert
  AFTER INSERT ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty > 0)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();

-- Fire on UPDATE (completed_qty changed)
CREATE TRIGGER trg_deduct_raw_materials_update
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();

-- Retroactively deduct for all existing entries with completed_qty > 0
-- First, undo any previous deductions by resetting stock
-- Then re-deduct everything from scratch
DO $$
DECLARE
  rec RECORD;
  v_diff NUMERIC;
  v_stock_before NUMERIC;
  v_new_stock NUMERIC;
  v_mat RECORD;
BEGIN
  -- Reset stock to original values (undo all previous auto deductions)
  FOR rec IN
    SELECT il.raw_material_id, il.branch_id, SUM(il.quantity_change) as total_deducted
    FROM public.inventory_logs il
    WHERE il.change_type = 'production' AND il.raw_material_id IS NOT NULL
    GROUP BY il.raw_material_id, il.branch_id
  LOOP
    UPDATE public.raw_material_stock
    SET quantity = quantity - rec.total_deducted
    WHERE raw_material_id = rec.raw_material_id AND branch_id = rec.branch_id;
  END LOOP;

  -- Clear production-related logs
  DELETE FROM public.inventory_logs WHERE change_type = 'production' AND raw_material_id IS NOT NULL;

  -- Re-deduct for all existing production entries
  FOR rec IN
    SELECT pe.product_id, pe.completed_qty, pe.branch_id
    FROM public.production_entries pe
    WHERE pe.completed_qty > 0 AND pe.branch_id IS NOT NULL
  LOOP
    -- Check product_materials
    FOR v_mat IN
      SELECT pm.raw_material_id, pm.quantity
      FROM public.product_materials pm
      WHERE pm.product_id = rec.product_id
    LOOP
      v_diff := v_mat.quantity * rec.completed_qty;

      SELECT COALESCE(quantity, 0) INTO v_stock_before
      FROM public.raw_material_stock
      WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;

      IF NOT FOUND THEN v_stock_before := 0; END IF;

      v_new_stock := GREATEST(v_stock_before - v_diff, 0);

      UPDATE public.raw_material_stock
      SET quantity = v_new_stock, updated_at = now()
      WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;

      IF NOT FOUND THEN
        INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
        VALUES (v_mat.raw_material_id, rec.branch_id, v_new_stock);
      END IF;

      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (rec.branch_id, v_mat.raw_material_id, 'production', -v_diff, v_stock_before, v_new_stock, 'Retroactive deduct');
    END LOOP;

    -- Check sub_product_materials
    FOR v_mat IN
      SELECT spm.raw_material_id, spm.quantity
      FROM public.sub_product_materials spm
      WHERE spm.sub_product_id = rec.product_id
    LOOP
      v_diff := v_mat.quantity * rec.completed_qty;

      SELECT COALESCE(quantity, 0) INTO v_stock_before
      FROM public.raw_material_stock
      WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;

      IF NOT FOUND THEN v_stock_before := 0; END IF;

      v_new_stock := GREATEST(v_stock_before - v_diff, 0);

      UPDATE public.raw_material_stock
      SET quantity = v_new_stock, updated_at = now()
      WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;

      IF NOT FOUND THEN
        INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
        VALUES (v_mat.raw_material_id, rec.branch_id, v_new_stock);
      END IF;

      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (rec.branch_id, v_mat.raw_material_id, 'production', -v_diff, v_stock_before, v_new_stock, 'Retroactive deduct sub');
    END LOOP;

    -- Check parent -> all sub-products
    FOR v_mat IN
      SELECT spm.raw_material_id, spm.quantity
      FROM public.sub_products sp
      JOIN public.sub_product_materials spm ON spm.sub_product_id = sp.id
      WHERE sp.product_id = rec.product_id
    LOOP
      v_diff := v_mat.quantity * rec.completed_qty;

      SELECT COALESCE(quantity, 0) INTO v_stock_before
      FROM public.raw_material_stock
      WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;

      IF NOT FOUND THEN v_stock_before := 0; END IF;

      v_new_stock := GREATEST(v_stock_before - v_diff, 0);

      UPDATE public.raw_material_stock
      SET quantity = v_new_stock, updated_at = now()
      WHERE raw_material_id = v_mat.raw_material_id AND branch_id = rec.branch_id;

      IF NOT FOUND THEN
        INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
        VALUES (v_mat.raw_material_id, rec.branch_id, v_new_stock);
      END IF;

      INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (rec.branch_id, v_mat.raw_material_id, 'production', -v_diff, v_stock_before, v_new_stock, 'Retroactive deduct parent-sub');
    END LOOP;
  END LOOP;
END $$;
