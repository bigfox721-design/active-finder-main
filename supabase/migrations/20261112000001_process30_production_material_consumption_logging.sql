-- ============================================================================
-- Process 30 (PROPOSED — pending final review & staged approval)
-- Server-side production material consumption logging for stock history
-- ============================================================================
-- Context:
--   Evening completion saves (production_entries.completed_qty) apply raw
--   material stock deduction in the client flow (useUpsertEntry). The client
--   can no longer INSERT into public.inventory_logs because the INSERT policy
--   was removed by the RLS audit migration (20260912000001_rls_audit_and_secure)
--   — writes are now expected to go through server-side SECURITY DEFINER
--   functions.
--
--   This migration adds a logging-only SECURITY DEFINER RPC that writes the
--   production material consumption row(s) into public.inventory_logs with
--   computed previous/new stock values. It does NOT deduct stock, so it does
--   not conflict with the client-side deduction or the issue_production_materials
--   flow.
--
-- Safety:
--   - No backfill, no data changes, no existing objects dropped.
--   - Additive change_type value already permitted by existing CHECK constraint
--     ('PRODUCTION_CONSUMPTION' is part of the final allowed set).
--   - logging-only: no stock mutation -> no double-deduction risk.

CREATE OR REPLACE FUNCTION public.record_production_material_consumption(
  p_branch_id UUID,
  p_product_id UUID,
  p_delta NUMERIC,
  p_reference_id UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mat RECORD;
  v_stock_before NUMERIC;
  v_new_stock NUMERIC;
BEGIN
  IF p_delta IS NULL OR p_delta <= 0 THEN
    RETURN jsonb_build_object('success', true, 'logged', false);
  END IF;

  FOR v_mat IN
    SELECT m.raw_material_id, m.quantity
    FROM (
      SELECT pm.raw_material_id, pm.quantity
      FROM public.product_materials pm
      WHERE pm.product_id = p_product_id
      UNION ALL
      SELECT spm.raw_material_id, spm.quantity
      FROM public.sub_product_materials spm
      WHERE spm.sub_product_id = p_product_id
    ) m
    WHERE m.raw_material_id IS NOT NULL
  LOOP
    SELECT COALESCE(r.quantity, 0) INTO v_stock_before
    FROM public.raw_material_stock r
    WHERE r.raw_material_id = v_mat.raw_material_id
      AND r.branch_id = p_branch_id;
    IF NOT FOUND THEN
      v_stock_before := 0;
    END IF;

    v_new_stock := GREATEST(v_stock_before - (v_mat.quantity * p_delta), 0);

    INSERT INTO public.inventory_logs (
      branch_id, raw_material_id, product_id, change_type, quantity_change,
      previous_stock, new_stock, reference_id, created_by, notes
    ) VALUES (
      p_branch_id,
      v_mat.raw_material_id,
      p_product_id,
      'PRODUCTION_CONSUMPTION',
      -(v_mat.quantity * p_delta),
      v_stock_before,
      v_new_stock,
      p_reference_id,
      auth.uid(),
      COALESCE(p_notes, 'Production material consumption')
    );
  END LOOP;

  RETURN jsonb_build_object('success', true, 'logged', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_production_material_consumption(UUID, UUID, NUMERIC, UUID, TEXT)
  TO authenticated;
