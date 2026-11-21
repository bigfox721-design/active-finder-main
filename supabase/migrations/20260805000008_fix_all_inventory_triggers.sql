-- Fix ALL triggers to use valid change_type values

-- 1. Fix auto_add_production_to_inventory trigger
CREATE OR REPLACE FUNCTION public.auto_add_production_to_inventory()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_inventory_id UUID;
  v_current_qty INT;
  v_new_qty INT;
BEGIN
  IF NEW.completed_qty > 0 AND (OLD.completed_qty = 0 OR OLD.completed_qty IS NULL) THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty
    FROM public.inventory
    WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id
    FOR UPDATE;

    IF v_inventory_id IS NULL THEN
      INSERT INTO public.inventory (branch_id, product_id, quantity)
      VALUES (NEW.branch_id, NEW.product_id, NEW.completed_qty)
      RETURNING id INTO v_inventory_id;
      v_new_qty := NEW.completed_qty;
    ELSE
      v_new_qty := v_current_qty + NEW.completed_qty;
      UPDATE public.inventory SET quantity = v_new_qty WHERE id = v_inventory_id;
    END IF;

    NEW.status := 'qc_pending';
    NEW.stock_updated_at := NOW();

    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, notes)
    VALUES (NEW.branch_id, NEW.product_id, 'production', NEW.completed_qty, COALESCE(v_current_qty, 0), v_new_qty, NEW.id, 'Auto-added from production on ' || NEW.entry_date::TEXT);

  ELSIF NEW.completed_qty > OLD.completed_qty THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty
    FROM public.inventory
    WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id
    FOR UPDATE;

    IF v_inventory_id IS NOT NULL THEN
      v_new_qty := v_current_qty + (NEW.completed_qty - OLD.completed_qty);
      UPDATE public.inventory SET quantity = v_new_qty WHERE id = v_inventory_id;

      INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, notes)
      VALUES (NEW.branch_id, NEW.product_id, 'production', (NEW.completed_qty - OLD.completed_qty), v_current_qty, v_new_qty, NEW.id, 'Production update on ' || NEW.entry_date::TEXT);
    END IF;

  ELSIF NEW.completed_qty < OLD.completed_qty THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty
    FROM public.inventory
    WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id
    FOR UPDATE;

    IF v_inventory_id IS NOT NULL THEN
      v_new_qty := GREATEST(0, v_current_qty - (OLD.completed_qty - NEW.completed_qty));
      UPDATE public.inventory SET quantity = v_new_qty WHERE id = v_inventory_id;

      INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, notes)
      VALUES (NEW.branch_id, NEW.product_id, 'production', -(OLD.completed_qty - NEW.completed_qty), v_current_qty, v_new_qty, NEW.id, 'Production decrease on ' || NEW.entry_date::TEXT);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Fix auto_update_status_on_qc trigger
CREATE OR REPLACE FUNCTION public.auto_update_status_on_qc()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.passed_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries
    SET status = 'qc_passed', quality_check_id = NEW.id
    WHERE id = NEW.production_entry_id;

    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, notes)
    VALUES (NEW.branch_id, NEW.product_id, 'production', NEW.passed_qty,
      (SELECT quantity FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id),
      (SELECT quantity FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id),
      NEW.id, 'Quality check passed on ' || NEW.checked_at::TEXT);
  END IF;

  IF NEW.rejected_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries
    SET status = 'qc_rejected', quality_check_id = NEW.id
    WHERE id = NEW.production_entry_id;
  END IF;

  RETURN NEW;
END;
$$;

-- Recreate triggers
DROP TRIGGER IF EXISTS trg_auto_add_production_to_inventory ON public.production_entries;
CREATE TRIGGER trg_auto_add_production_to_inventory
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.auto_add_production_to_inventory();

DROP TRIGGER IF EXISTS trg_auto_update_status_on_qc ON public.quality_checks;
CREATE TRIGGER trg_auto_update_status_on_qc
  AFTER INSERT OR UPDATE OF passed_qty, rejected_qty ON public.quality_checks
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_update_status_on_qc();
