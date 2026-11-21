-- First, fix any existing invalid change_type values
UPDATE public.inventory_logs SET change_type = 'production' WHERE change_type = 'PRODUCTION_ADD';
UPDATE public.inventory_logs SET change_type = 'production' WHERE change_type = 'PRODUCTION_REDUCE';
UPDATE public.inventory_logs SET change_type = 'manual' WHERE change_type = 'RETURN';
UPDATE public.inventory_logs SET change_type = 'manual' WHERE change_type = 'ADJUSTMENT';
UPDATE public.inventory_logs SET change_type = 'manual' WHERE change_type = 'QC_PASS';
UPDATE public.inventory_logs SET change_type = 'manual' WHERE change_type = 'QC_REJECT';

-- Now add raw_material_id column
ALTER TABLE public.inventory_logs ADD COLUMN IF NOT EXISTS raw_material_id UUID REFERENCES public.raw_materials(id);

-- Now fix constraint
ALTER TABLE public.inventory_logs DROP CONSTRAINT IF EXISTS inventory_logs_change_type_check;
ALTER TABLE public.inventory_logs ADD CONSTRAINT inventory_logs_change_type_check
  CHECK (change_type IN (
    'sale', 'production', 'manual', 'transfer',
    'PRODUCTION_ADD', 'PRODUCTION_REDUCE', 'RETURN', 'ADJUSTMENT',
    'QC_PASS', 'QC_REJECT'
  ));

-- Fix trigger function
CREATE OR REPLACE FUNCTION public.deduct_raw_materials_on_production()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_product_id UUID;
  v_sub_product_id UUID;
  v_completed_qty NUMERIC;
  v_prev_qty NUMERIC;
  v_material RECORD;
  v_has_sub_products BOOLEAN;
BEGIN
  IF NEW.completed_qty IS NULL OR NEW.completed_qty <= 0 THEN
    RETURN NEW;
  END IF;

  IF OLD.completed_qty = NEW.completed_qty THEN
    RETURN NEW;
  END IF;

  v_product_id := NEW.product_id;
  v_sub_product_id := NEW.sub_product_id;
  v_completed_qty := NEW.completed_qty;
  v_prev_qty := COALESCE(OLD.completed_qty, 0);

  SELECT EXISTS(
    SELECT 1 FROM public.sub_products WHERE product_id = v_product_id
  ) INTO v_has_sub_products;

  IF v_has_sub_products AND v_sub_product_id IS NOT NULL THEN
    FOR v_material IN
      SELECT spm.raw_material_id, spm.quantity
      FROM public.sub_product_materials spm
      WHERE spm.sub_product_id = v_sub_product_id
    LOOP
      PERFORM public.deduct_raw_material_stock(
        v_material.raw_material_id,
        NEW.branch_id,
        v_material.quantity * (v_completed_qty - v_prev_qty)
      );

      INSERT INTO public.inventory_logs (
        branch_id, raw_material_id, change_type, quantity_change, notes
      ) VALUES (
        NEW.branch_id, v_material.raw_material_id, 'PRODUCTION_REDUCE',
        -(v_material.quantity * (v_completed_qty - v_prev_qty)),
        'Production on ' || NEW.entry_date::TEXT
      );
    END LOOP;
  ELSE
    FOR v_material IN
      SELECT pm.raw_material_id, pm.quantity
      FROM public.product_materials pm
      WHERE pm.product_id = v_product_id
    LOOP
      PERFORM public.deduct_raw_material_stock(
        v_material.raw_material_id,
        NEW.branch_id,
        v_material.quantity * (v_completed_qty - v_prev_qty)
      );

      INSERT INTO public.inventory_logs (
        branch_id, raw_material_id, change_type, quantity_change, notes
      ) VALUES (
        NEW.branch_id, v_material.raw_material_id, 'PRODUCTION_REDUCE',
        -(v_material.quantity * (v_completed_qty - v_prev_qty)),
        'Production on ' || NEW.entry_date::TEXT
      );
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deduct_raw_materials ON public.production_entries;
CREATE TRIGGER trg_deduct_raw_materials
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.deduct_raw_materials_on_production();
