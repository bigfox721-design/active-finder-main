-- Fix: "new row violates row-level security policy for table inventory"
-- when setting Evening Completed in Daily Overview (and related flows).
--
-- Root cause:
--   Migration 20260912000001_rls_audit_and_secure.sql dropped the permissive
--   "Allow all authenticated write inventory" / "... insert inventory_logs"
--   policies and recreated SELECT-only policies for `inventory` and
--   `inventory_logs`. However, the stock bookkeeping TRIGGERS below run as the
--   INVOKING USER (they were never declared SECURITY DEFINER), so RLS blocks
--   their writes:
--
--     trg_sync_production_to_inventory        -> sync_production_to_inventory()
--     trg_auto_add_production_to_inventory    -> auto_add_production_to_inventory()
--     trg_auto_update_status_on_qc           -> auto_update_status_on_qc()
--
--   Firing any of them aborts the parent statement (production entry save,
--   quality check save) with an RLS error.
--
-- Fix: recreate the functions as SECURITY DEFINER with SET search_path so the
--   database-internal writes run with owner privileges (table owner bypasses
--   RLS unless FORCE ROW LEVEL SECURITY, which is not set). Table policies stay
--   read-only for clients, matching the audit migration's intent.
--
-- NOTE (verify after applying):
--   1. Check which inventory-writing triggers actually exist and consider
--      whether trg_sync_production_to_inventory and
--      trg_auto_add_production_to_inventory BOTH incrementing the same delta
--      double-counts stock on UPDATE. Pre-existing behaviour, unchanged here:
--        SELECT tgname FROM pg_trigger
--        WHERE tgrelid = 'public.production_entries'::regclass AND NOT tgisinternal;
--   2. SECURITY DEFINER confirmed when prosecdef = true:
--        SELECT proname, prosecdef FROM pg_proc
--        WHERE proname IN ('sync_production_to_inventory',
--                          'auto_add_production_to_inventory',
--                          'auto_update_status_on_qc');
--   3. Client-side direct writes to `inventory`
--      (src/hooks/useInventory.ts -> useSaveProductInventory) still need either
--      INSERT/UPDATE policies or an RPC — out of scope of this migration.

-- ---------------------------------------------------------------------------
-- 1. sync_production_to_inventory()  (body from 20260717000000, + SECURITY DEFINER)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_production_to_inventory()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_delta INT;
  v_product_name TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_delta := NEW.completed_qty;
  ELSIF TG_OP = 'UPDATE' THEN
    v_delta := NEW.completed_qty - OLD.completed_qty;
  END IF;

  IF v_delta = 0 THEN
    RETURN NEW;
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = NEW.product_id;

  PERFORM set_config('app.inventory_change_type', 'production', true);
  IF TG_OP = 'UPDATE' THEN
    PERFORM set_config('app.inventory_reference_id', 'prod-entry-' || NEW.id, true);
  END IF;

  INSERT INTO public.inventory (branch_id, product_id, product_name, quantity, updated_at)
  VALUES (NEW.branch_id, NEW.product_id, v_product_name, GREATEST(v_delta, 0), now())
  ON CONFLICT (branch_id, product_id)
  DO UPDATE SET
    quantity = GREATEST(inventory.quantity + v_delta, 0),
    updated_at = now(),
    product_name = COALESCE(NULLIF(v_product_name, ''), inventory.product_name);

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. auto_add_production_to_inventory()  (body from 20260805000014, + SECURITY DEFINER)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_add_production_to_inventory()
RETURNS TRIGGER LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

-- ---------------------------------------------------------------------------
-- 3. auto_update_status_on_qc()  (body from 20260805000014, + SECURITY DEFINER)
--    Writes inventory_logs on QC pass — same RLS failure class.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_update_status_on_qc()
RETURNS TRIGGER LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_stock NUMERIC;
BEGIN
  IF NEW.passed_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries SET status = 'qc_passed', quality_check_id = NEW.id WHERE id = NEW.production_entry_id;
    SELECT quantity INTO v_stock FROM public.inventory WHERE product_id = NEW.product_id AND branch_id = NEW.branch_id;
    IF NOT FOUND THEN v_stock := 0; END IF;
    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, notes)
    VALUES (NEW.branch_id, NEW.product_id, 'production', NEW.passed_qty, v_stock, v_stock, 'QC passed');
  END IF;
  IF NEW.rejected_qty > 0 AND NEW.production_entry_id IS NOT NULL THEN
    UPDATE public.production_entries SET status = 'qc_rejected', quality_check_id = NEW.id WHERE id = NEW.production_entry_id;
  END IF;
  RETURN NEW;
END;
$$;

-- The triggers themselves already exist and keep pointing at these function
-- names, so no trigger recreation is required:
--   trg_sync_production_to_inventory      ON public.production_entries  (INSERT OR UPDATE OF completed_qty)
--   trg_auto_add_production_to_inventory  ON public.production_entries  (UPDATE OF completed_qty)
--   trg_auto_update_status_on_qc         ON public.quality_checks      (INSERT OR UPDATE OF passed_qty, rejected_qty)
