-- COMPREHENSIVE FIX: Check and fix inventory_logs table structure

-- 1. Make previous_stock and new_stock nullable (they may be null for some operations)
ALTER TABLE public.inventory_logs ALTER COLUMN previous_stock DROP NOT NULL;
ALTER TABLE public.inventory_logs ALTER COLUMN new_stock DROP NOT NULL;

-- 2. Drop ALL triggers
DROP TRIGGER IF EXISTS trg_auto_add_production_to_inventory ON public.production_entries;
DROP TRIGGER IF EXISTS trg_deduct_raw_materials ON public.production_entries;
DROP TRIGGER IF EXISTS trg_auto_update_status_on_qc ON public.quality_checks;

-- 3. Fix constraint
ALTER TABLE public.inventory_logs DROP CONSTRAINT IF EXISTS inventory_logs_change_type_check;
UPDATE public.inventory_logs SET change_type = 'production' WHERE change_type NOT IN ('sale', 'production', 'manual', 'transfer');
ALTER TABLE public.inventory_logs ADD CONSTRAINT inventory_logs_change_type_check
  CHECK (change_type IN ('sale', 'production', 'manual', 'transfer'));

-- 4. Fix ALL existing NULL values
UPDATE public.inventory_logs SET previous_stock = 0 WHERE previous_stock IS NULL;
UPDATE public.inventory_logs SET new_stock = 0 WHERE new_stock IS NULL;

-- 5. Recreate auto_add_production_to_inventory
CREATE OR REPLACE FUNCTION public.auto_add_production_to_inventory()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_inventory_id UUID; v_current_qty INT; v_new_qty INT;
BEGIN
  IF NEW.completed_qty > 0 AND (OLD.completed_qty = 0 OR OLD.completed_qty IS NULL) THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id FOR UPDATE;
    IF v_inventory_id IS NULL THEN
      INSERT INTO public.inventory (branch_id, product_id, quantity) VALUES (NEW.branch_id, NEW.product_id, NEW.completed_qty);
      v_new_qty := NEW.completed_qty; v_current_qty := 0;
    ELSE
      v_new_qty := v_current_qty + NEW.completed_qty;
      UPDATE public.inventory SET quantity = v_new_qty WHERE id = v_inventory_id;
    END IF;
    NEW.status := 'qc_pending'; NEW.stock_updated_at := NOW();
    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, NEW.product_id, 'production', NEW.completed_qty, COALESCE(v_current_qty, 0), v_new_qty, 'Auto-added from production');

  ELSIF NEW.completed_qty > OLD.completed_qty THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id FOR UPDATE;
    IF v_inventory_id IS NOT NULL THEN
      v_new_qty := v_current_qty + (NEW.completed_qty - OLD.completed_qty);
      UPDATE public.inventory SET quantity = v_new_qty WHERE id = v_inventory_id;
      INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (NEW.branch_id, NEW.product_id, 'production', (NEW.completed_qty - OLD.completed_qty), v_current_qty, v_new_qty, 'Production update');
    END IF;

  ELSIF NEW.completed_qty < OLD.completed_qty THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id FOR UPDATE;
    IF v_inventory_id IS NOT NULL THEN
      v_new_qty := GREATEST(0, v_current_qty - (OLD.completed_qty - NEW.completed_qty));
      UPDATE public.inventory SET quantity = v_new_qty WHERE id = v_inventory_id;
      INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, notes)
      VALUES (NEW.branch_id, NEW.product_id, 'production', -(OLD.completed_qty - NEW.completed_qty), v_current_qty, v_new_qty, 'Production decrease');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 6. Recreate deduct_raw_materials_on_production
CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_product_id UUID; v_completed_qty NUMERIC; v_prev_qty NUMERIC; v_material RECORD; v_has_sub_products BOOLEAN; v_sub_product_id UUID; v_stock NUMERIC;
BEGIN
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN RETURN NEW; END IF;
  IF OLD.completed_qty = NEW.completed_qty THEN RETURN NEW; END IF;
  v_product_id := NEW.product_id; v_completed_qty := NEW.completed_qty; v_prev_qty := COALESCE(OLD.completed_qty, 0);
  SELECT EXISTS(SELECT 1 FROM public.sub_products WHERE product_id = v_product_id) INTO v_has_sub_products;
  IF v_has_sub_products THEN
    SELECT id INTO v_sub_product_id FROM public.sub_products WHERE product_id = v_product_id LIMIT 1;
    IF v_sub_product_id IS NOT NULL THEN
      FOR v_material IN SELECT spm.raw_material_id, spm.quantity FROM public.sub_product_materials spm WHERE spm.sub_product_id = v_sub_product_id LOOP
        SELECT quantity INTO v_stock FROM public.raw_material_stock WHERE raw_material_id = v_material.raw_material_id AND branch_id = NEW.branch_id;
        PERFORM public.deduct_raw_material_stock(v_material.raw_material_id, NEW.branch_id, v_material.quantity * (v_completed_qty - v_prev_qty));
        INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
        VALUES (NEW.branch_id, v_material.raw_material_id, 'production', -(v_material.quantity * (v_completed_qty - v_prev_qty)), COALESCE(v_stock, 0), COALESCE(v_stock, 0) - (v_material.quantity * (v_completed_qty - v_prev_qty)), 'Material deduct');
      END LOOP; RETURN NEW;
    END IF;
  END IF;
  FOR v_material IN SELECT pm.raw_material_id, pm.quantity FROM public.product_materials pm WHERE pm.product_id = v_product_id LOOP
    SELECT quantity INTO v_stock FROM public.raw_material_stock WHERE raw_material_id = v_material.raw_material_id AND branch_id = NEW.branch_id;
    PERFORM public.deduct_raw_material_stock(v_material.raw_material_id, NEW.branch_id, v_material.quantity * (v_completed_qty - v_prev_qty));
    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, v_material.raw_material_id, 'production', -(v_material.quantity * (v_completed_qty - v_prev_qty)), COALESCE(v_stock, 0), COALESCE(v_stock, 0) - (v_material.quantity * (v_completed_qty - v_prev_qty)), 'Material deduct');
  END LOOP;
  RETURN NEW;
END;
$$;

-- 7. Recreate auto_update_status_on_qc
CREATE OR REPLACE FUNCTION public.auto_update_status_on_qc()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_stock NUMERIC;
BEGIN
  IF NEW.passed_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries SET status = 'qc_passed', quality_check_id = NEW.id WHERE id = NEW.production_entry_id;
    SELECT quantity INTO v_stock FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id;
    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, NEW.product_id, 'production', NEW.passed_qty, COALESCE(v_stock, 0), COALESCE(v_stock, 0), 'QC passed');
  END IF;
  IF NEW.rejected_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries SET status = 'qc_rejected', quality_check_id = NEW.id WHERE id = NEW.production_entry_id;
  END IF;
  RETURN NEW;
END;
$$;

-- 8. Create all triggers
CREATE TRIGGER trg_auto_add_production_to_inventory
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.auto_add_production_to_inventory();

CREATE TRIGGER trg_deduct_raw_materials
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();

CREATE TRIGGER trg_auto_update_status_on_qc
  AFTER INSERT OR UPDATE OF passed_qty, rejected_qty ON public.quality_checks
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_update_status_on_qc();
