-- ============================================================================
-- Process 29 (part 4) — Strict release-success validation for reverse_sale
-- ============================================================================
-- Purpose:
--   Harden public.reverse_sale(UUID, TEXT) so a delivery-based reversal
--   proceeds only when release_allocation_on_cancellation returns a JSONB
--   object whose "success" field is JSON boolean true.
--
--   Any other result — success = false, success = null, missing success,
--   SQL NULL, JSON null, non-object JSONB, success = "true" (string), or
--   success = 1 (number) — causes a RAISE EXCEPTION and aborts the reversal.
--
--   No existing migration files are edited; this is a new forward migration.
--   Not applied — prepared locally only.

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
  v_release_result JSONB;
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

  -- Delivery-based sales: strict release-success validation before continuing.
  IF v_sale.workflow_type = 'delivery_based' THEN
    v_release_result := public.release_allocation_on_cancellation(p_sale_id, p_reason);

    IF NOT COALESCE(
        jsonb_typeof(v_release_result) = 'object'
        AND jsonb_typeof(v_release_result->'success') = 'boolean'
        AND v_release_result->'success' = 'true'::jsonb,
        FALSE
    ) THEN
        RAISE EXCEPTION
            'Failed to release undelivered allocation for delivery-based reversal. Release result: %',
            COALESCE(v_release_result::text, 'SQL NULL');
    END IF;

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
      'released_qty', v_release_result->>'released_qty',
      'message', 'Delivery-based sale reversal recorded — undelivered allocation released'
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
