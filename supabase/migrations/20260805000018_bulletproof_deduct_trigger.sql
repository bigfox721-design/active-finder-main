-- BULLETPROOF: Deduct raw materials when production completed_qty changes
-- This does EVERYTHING inline - no dependencies on other functions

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
  IF COALESCE(OLD.completed_qty, 0) = NEW.completed_qty THEN RETURN NEW; END IF;
  IF NEW.branch_id IS NULL THEN RETURN NEW; END IF;

  v_diff := NEW.completed_qty - COALESCE(OLD.completed_qty, 0);

  -- Step 1: Check product_materials for THIS product_id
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

    v_new_stock := v_stock_before - v_rmqty;
    IF v_new_stock < 0 THEN v_new_stock := 0; END IF;

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_rmid, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_rmid, 'production', -v_rmqty, v_stock_before, v_new_stock, 'Auto deduct from production');
  END LOOP;

  -- Step 2: Check sub_product_materials for THIS product_id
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

    v_new_stock := v_stock_before - v_rmqty;
    IF v_new_stock < 0 THEN v_new_stock := 0; END IF;

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_rmid, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_rmid, 'production', -v_rmqty, v_stock_before, v_new_stock, 'Auto deduct from sub-production');
  END LOOP;

  -- Step 3: If parent, check ALL sub-products of this parent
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

    v_new_stock := v_stock_before - v_rmqty;
    IF v_new_stock < 0 THEN v_new_stock := 0; END IF;

    UPDATE public.raw_material_stock
    SET quantity = v_new_stock, updated_at = now()
    WHERE raw_material_id = v_rmid AND branch_id = NEW.branch_id;

    IF NOT FOUND THEN
      INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
      VALUES (v_rmid, NEW.branch_id, v_new_stock);
    END IF;

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_rmid, 'production', -v_rmqty, v_stock_before, v_new_stock, 'Auto deduct from parent-sub');
  END LOOP;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_deduct_raw_materials
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();

-- NOW: Re-fire the trigger for all existing entries with completed_qty > 0
-- This will deduct materials for any past production that was missed
UPDATE production_entries
SET completed_qty = completed_qty
WHERE completed_qty > 0;
