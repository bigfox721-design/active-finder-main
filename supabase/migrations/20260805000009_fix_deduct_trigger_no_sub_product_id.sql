-- Fix trigger: production_entries doesn't have sub_product_id
-- Need to look up sub_product from the product_id

CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_product_id UUID;
  v_completed_qty NUMERIC;
  v_prev_qty NUMERIC;
  v_material RECORD;
  v_has_sub_products BOOLEAN;
  v_sub_product_id UUID;
BEGIN
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN
    RETURN NEW;
  END IF;
  IF OLD.completed_qty = NEW.completed_qty THEN
    RETURN NEW;
  END IF;

  v_product_id := NEW.product_id;
  v_completed_qty := NEW.completed_qty;
  v_prev_qty := COALESCE(OLD.completed_qty, 0);

  -- Check if this product has sub-products
  SELECT EXISTS(SELECT 1 FROM public.sub_products WHERE product_id = v_product_id) INTO v_has_sub_products;

  IF v_has_sub_products THEN
    -- Get the first sub-product for this product
    SELECT id INTO v_sub_product_id FROM public.sub_products WHERE product_id = v_product_id LIMIT 1;

    IF v_sub_product_id IS NOT NULL THEN
      FOR v_material IN
        SELECT spm.raw_material_id, spm.quantity
        FROM public.sub_product_materials spm WHERE spm.sub_product_id = v_sub_product_id
      LOOP
        PERFORM public.deduct_raw_material_stock(v_material.raw_material_id, NEW.branch_id, v_material.quantity * (v_completed_qty - v_prev_qty));
        INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, notes)
        VALUES (NEW.branch_id, v_material.raw_material_id, 'production', -(v_material.quantity * (v_completed_qty - v_prev_qty)), 'Production on ' || NEW.entry_date::TEXT);
      END LOOP;
      RETURN NEW;
    END IF;
  END IF;

  -- Use product materials (for products without sub-products)
  FOR v_material IN
    SELECT pm.raw_material_id, pm.quantity
    FROM public.product_materials pm WHERE pm.product_id = v_product_id
  LOOP
    PERFORM public.deduct_raw_material_stock(v_material.raw_material_id, NEW.branch_id, v_material.quantity * (v_completed_qty - v_prev_qty));
    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, notes)
    VALUES (NEW.branch_id, v_material.raw_material_id, 'production', -(v_material.quantity * (v_completed_qty - v_prev_qty)), 'Production on ' || NEW.entry_date::TEXT);
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deduct_raw_materials ON public.production_entries;
CREATE TRIGGER trg_deduct_raw_materials
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();
