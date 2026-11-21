-- Phase 2: Auto Stock Update on Production Entry
-- When completed_qty is entered, auto-add to inventory and notify QC team

-- ──────────────────────────────────────
-- 1. Add status column to production_entries
-- ──────────────────────────────────────
ALTER TABLE public.production_entries 
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending'
  CHECK (status IN ('pending', 'in_progress', 'completed', 'qc_pending', 'qc_passed', 'qc_rejected', 'in_stock'));

ALTER TABLE public.production_entries
  ADD COLUMN IF NOT EXISTS quality_check_id UUID REFERENCES public.quality_checks(id) ON DELETE SET NULL;

ALTER TABLE public.production_entries
  ADD COLUMN IF NOT EXISTS stock_updated_at TIMESTAMPTZ;

-- Update existing entries to have status based on completed_qty
UPDATE public.production_entries 
SET status = CASE 
  WHEN completed_qty > 0 THEN 'completed'
  ELSE 'pending'
END
WHERE status IS NULL;

-- ──────────────────────────────────────
-- 2. Function: Auto-add completed production to inventory
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.auto_add_production_to_inventory()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_inventory_id UUID;
  v_current_qty INT;
  v_new_qty INT;
BEGIN
  -- Only trigger when completed_qty changes from 0 to a positive number
  IF NEW.completed_qty > 0 AND (OLD.completed_qty = 0 OR OLD.completed_qty IS NULL) THEN
    
    -- Check if inventory record exists for this product+branch
    SELECT id, quantity INTO v_inventory_id, v_current_qty
    FROM public.inventory
    WHERE product_id = NEW.product_id 
      AND branch_id = NEW.branch_id
    FOR UPDATE;

    IF v_inventory_id IS NULL THEN
      -- Create new inventory record
      INSERT INTO public.inventory (branch_id, product_id, quantity)
      VALUES (NEW.branch_id, NEW.product_id, NEW.completed_qty)
      RETURNING id INTO v_inventory_id;
      v_new_qty := NEW.completed_qty;
    ELSE
      -- Update existing inventory
      v_new_qty := v_current_qty + NEW.completed_qty;
      UPDATE public.inventory
      SET quantity = v_new_qty
      WHERE id = v_inventory_id;
    END IF;

    -- Update production entry status to qc_pending
    NEW.status := 'qc_pending';
    NEW.stock_updated_at := NOW();

    -- Log the stock change
    INSERT INTO public.inventory_logs (
      branch_id, product_id, change_type, quantity_change, 
      previous_stock, new_stock, reference_id, notes
    ) VALUES (
      NEW.branch_id, NEW.product_id, 'PRODUCTION_ADD', NEW.completed_qty,
      COALESCE(v_current_qty, 0), v_new_qty, NEW.id,
      'Auto-added from production entry on ' || NEW.entry_date::TEXT
    );

  -- Handle updates where completed_qty increases
  ELSIF NEW.completed_qty > OLD.completed_qty THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty
    FROM public.inventory
    WHERE product_id = NEW.product_id 
      AND branch_id = NEW.branch_id
    FOR UPDATE;

    IF v_inventory_id IS NOT NULL THEN
      v_new_qty := v_current_qty + (NEW.completed_qty - OLD.completed_qty);
      UPDATE public.inventory
      SET quantity = v_new_qty
      WHERE id = v_inventory_id;

      -- Log the additional stock
      INSERT INTO public.inventory_logs (
        branch_id, product_id, change_type, quantity_change,
        previous_stock, new_stock, reference_id, notes
      ) VALUES (
        NEW.branch_id, NEW.product_id, 'PRODUCTION_ADD', (NEW.completed_qty - OLD.completed_qty),
        v_current_qty, v_new_qty, NEW.id,
        'Production update on ' || NEW.entry_date::TEXT
      );
    END IF;

  -- Handle decreases (if completed_qty goes down)
  ELSIF NEW.completed_qty < OLD.completed_qty THEN
    SELECT id, quantity INTO v_inventory_id, v_current_qty
    FROM public.inventory
    WHERE product_id = NEW.product_id 
      AND branch_id = NEW.branch_id
    FOR UPDATE;

    IF v_inventory_id IS NOT NULL THEN
      v_new_qty := GREATEST(0, v_current_qty - (OLD.completed_qty - NEW.completed_qty));
      UPDATE public.inventory
      SET quantity = v_new_qty
      WHERE id = v_inventory_id;

      -- Log the stock reduction
      INSERT INTO public.inventory_logs (
        branch_id, product_id, change_type, quantity_change,
        previous_stock, new_stock, reference_id, notes
      ) VALUES (
        NEW.branch_id, NEW.product_id, 'PRODUCTION_REDUCE', -(OLD.completed_qty - NEW.completed_qty),
        v_current_qty, v_new_qty, NEW.id,
        'Production decrease on ' || NEW.entry_date::TEXT
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ──────────────────────────────────────
-- 3. Trigger: Fire on production entry update
-- ──────────────────────────────────────
DROP TRIGGER IF EXISTS trg_auto_add_production_to_inventory ON public.production_entries;
CREATE TRIGGER trg_auto_add_production_to_inventory
  AFTER UPDATE OF completed_qty ON public.production_entries
  FOR EACH ROW
  WHEN (NEW.completed_qty IS DISTINCT FROM OLD.completed_qty)
  EXECUTE FUNCTION public.auto_add_production_to_inventory();

-- ──────────────────────────────────────
-- 4. Function: Auto-update status when quality check is completed
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.auto_update_status_on_qc()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- When quality check is created/updated with passed_qty > 0
  IF NEW.passed_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries
    SET status = 'qc_passed',
        quality_check_id = NEW.id
    WHERE id = NEW.production_entry_id;

    -- Log the QC pass in inventory_logs
    INSERT INTO public.inventory_logs (
      branch_id, product_id, change_type, quantity_change,
      previous_stock, new_stock, reference_id, notes
    ) VALUES (
      NEW.branch_id, NEW.product_id, 'QC_PASS', NEW.passed_qty,
      (SELECT quantity FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id),
      (SELECT quantity FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id),
      NEW.id,
      'Quality check passed on ' || NEW.checked_at::TEXT
    );
  END IF;

  -- When rejected
  IF NEW.rejected_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries
    SET status = 'qc_rejected',
        quality_check_id = NEW.id
    WHERE id = NEW.production_entry_id;
  END IF;

  RETURN NEW;
END;
$$;

-- ──────────────────────────────────────
-- 5. Trigger: Fire on quality check insert/update
-- ──────────────────────────────────────
DROP TRIGGER IF EXISTS trg_auto_update_status_on_qc ON public.quality_checks;
CREATE TRIGGER trg_auto_update_status_on_qc
  AFTER INSERT OR UPDATE OF passed_qty, rejected_qty ON public.quality_checks
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_update_status_on_qc();

-- ──────────────────────────────────────
-- 6. Function: Get production status summary
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_production_status_summary(
  p_date DATE DEFAULT CURRENT_DATE
)
RETURNS TABLE(
  product_id UUID,
  product_name TEXT,
  status TEXT,
  total_produced INT,
  total_passed INT,
  total_rejected INT,
  in_stock INT
)
LANGUAGE sql
AS $$
  SELECT 
    pe.product_id,
    p.name as product_name,
    pe.status,
    pe.completed_qty as total_produced,
    COALESCE(qc.passed_qty, 0) as total_passed,
    COALESCE(qc.rejected_qty, 0) as total_rejected,
    COALESCE(i.quantity, 0) as in_stock
  FROM public.production_entries pe
  JOIN public.products p ON pe.product_id = p.id
  LEFT JOIN public.quality_checks qc ON pe.quality_check_id = qc.id
  LEFT JOIN public.inventory i ON pe.product_id = i.product_id AND pe.branch_id = i.branch_id
  WHERE pe.entry_date = p_date
  ORDER BY p.name;
$$;
