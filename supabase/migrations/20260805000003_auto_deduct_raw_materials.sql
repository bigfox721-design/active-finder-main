-- Auto-deduct raw materials when production is completed
-- Trigger function: deduct_raw_materials_on_production

CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_product_id UUID;
  v_completed_qty NUMERIC;
  v_material RECORD;
BEGIN
  -- Only trigger when completed_qty is updated and > 0
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN
    RETURN NEW;
  END IF;

  -- Only trigger if completed_qty actually changed
  IF OLD.completed_qty = NEW.completed_qty THEN
    RETURN NEW;
  END IF;

  v_product_id := NEW.product_id;
  v_completed_qty := NEW.completed_qty;

  -- Check if this product has sub-products
  -- If yes, use sub-product materials; if no, use product materials

  -- First try: product materials (for products without sub-products)
  FOR v_material IN
    SELECT pm.raw_material_id, pm.quantity
    FROM public.product_materials pm
    WHERE pm.product_id = v_product_id
  LOOP
    PERFORM public.deduct_raw_material_stock(
      v_material.raw_material_id,
      NEW.branch_id,
      v_material.quantity * v_completed_qty
    );
  END LOOP;

  -- Second try: sub-product materials (if this product_id is a sub-product)
  FOR v_material IN
    SELECT spm.raw_material_id, spm.quantity
    FROM public.sub_product_materials spm
    WHERE spm.sub_product_id = v_product_id
  LOOP
    PERFORM public.deduct_raw_material_stock(
      v_material.raw_material_id,
      NEW.branch_id,
      v_material.quantity * v_completed_qty
    );
  END LOOP;

  RETURN NEW;
END;
$$;

-- Create trigger on production_entries
DROP TRIGGER IF EXISTS trg_deduct_raw_materials ON public.production_entries;
CREATE TRIGGER trg_deduct_raw_materials
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();
