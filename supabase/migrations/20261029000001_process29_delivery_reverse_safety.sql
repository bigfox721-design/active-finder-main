-- ============================================================================
-- Process 29 — Delivery workflow safety: delivery-aware reverse_sale
-- ============================================================================
-- Purpose:
--   The previously deployed reverse_sale blindly restored physical inventory
--   stock (quantity + sale.quantity) for any sale, regardless of workflow.
--
--   With the delivery-based stock workflow (Stage 1/2), physical stock is only
--   deducted when a delivery is verified (deduct_stock_on_verified_delivery).
--   Therefore:
--     - Legacy sales (workflow_type = 'legacy') keep the original reversal
--       behavior (restore physical stock) — preserved intentionally.
--     - Delivery-based sales (workflow_type = 'delivery_based') must NOT
--       blindly restore physical stock during reversal. Physical stock release
--       for delivery-based sales is owned by the delivery cancellation path
--       (release_allocation_on_cancellation via cancel_invoice).
--
--   This migration replaces reverse_sale with a delivery-aware implementation.
--   No existing migration files are edited; this is a new forward migration.
--   No backfills, no production data changes.

-- ---------------------------------------------------------------------------
-- 1. reverse_sale — delivery-aware replacement
--    - Legacy behaviour preserved for workflow_type = 'legacy'.
--    - Delivery-based reversal records the reversal and does NOT touch
--      physical inventory. Delivered quantities are never restored here.
--    - Branch + role authorization enforced (accounts/manager only, branch
--      must match the sale branch) consistent with cancel_invoice.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.reverse_sale(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.reverse_sale(
  p_sale_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_sale RECORD;
  v_inventory_id UUID;
  v_previous_stock INT;
  v_new_stock INT;
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();

  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can reverse sales';
  END IF;

  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale entry not found';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = auth.uid() AND u.branch_id = v_sale.branch_id AND u.role IN ('accounts', 'manager')
  ) THEN
    RAISE EXCEPTION 'Unauthorized: caller branch does not match sale branch';
  END IF;

  IF v_sale.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Sale has already been reversed on %', v_sale.reversed_at;
  END IF;

  -- Delivery-based sales: reversal must not blindly restore physical stock.
  -- Physical stock restore is governed by the delivery cancellation/release
  -- path; here we only record the reversal bookkeeping.
  IF v_sale.workflow_type = 'delivery_based' THEN
    UPDATE public.sales_entries
    SET reversed_at = NOW(),
        reversed_by = v_user_id,
        cancel_reason = COALESCE(p_reason, cancel_reason)
    WHERE id = p_sale_id;

    RETURN jsonb_build_object(
      'success', true,
      'previous_stock', 0,
      'new_stock', 0,
      'reversed_sale_id', p_sale_id,
      'delivery_based', true,
      'message', 'Delivery-based sale reversal recorded — physical stock release handled by delivery cancellation'
    );
  END IF;

  -- Legacy behaviour: restore physical stock (original implementation).
  SELECT id, quantity INTO v_inventory_id, v_previous_stock
  FROM public.inventory
  WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id
  FOR UPDATE;

  IF v_inventory_id IS NULL THEN
    RAISE EXCEPTION 'Inventory record not found for this product and branch';
  END IF;

  v_new_stock := v_previous_stock + v_sale.quantity;

  UPDATE public.sales_entries
  SET reversed_at = NOW(), reversed_by = v_user_id
  WHERE id = p_sale_id;

  PERFORM set_config('app.inventory_change_type', 'RETURN', true);
  PERFORM set_config('app.inventory_reference_id', 'reverse-sale-' || p_sale_id, true);

  UPDATE public.inventory
  SET quantity = v_new_stock
  WHERE id = v_inventory_id;

  RETURN jsonb_build_object(
    'success', true,
    'previous_stock', v_previous_stock,
    'new_stock', v_new_stock,
    'reversed_sale_id', p_sale_id
  );
END;
$$;
