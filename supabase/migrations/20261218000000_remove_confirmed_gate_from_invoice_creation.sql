-- ============================================================================
-- REMOVE MANDATORY CONFIRMATION GATE FROM INVOICE CREATION
-- ============================================================================
-- This migration removes the requirement that a Sales Order must be in
-- 'confirmed' status before invoices can be created.
--
-- BUSINESS RULE CHANGE:
--   Before: Invoices could only be created when SO status = 'confirmed'
--   After:  Invoices can be created when SO status = 'draft' or 'confirmed'
--           Cancelled orders still block invoice creation
--
-- DERIVED WORKFLOW CHANGE:
--   - Sales Orders start in 'draft'
--   - Invoices can now be created from 'draft' status
--   - Creating invoices does NOT change the SO status
--   - SO auto-becomes 'sent' only when all active invoices have confirmed
--     triplicate receipts (via refresh_incoming_po_status() trigger)
--   - The 'confirmed' status remains available for unrelated workflows
--
-- PRESERVED BUSINESS RULES:
--   - Cancelled invoices still blocked from invoice creation
--   - Quantity validation preserved
--   - Invoice number validation preserved
--   - Idempotency preserved
--   - Stock logic preserved (deduplication on confirm_bigfox_invoice_triplicate_receipt)
--   - Branch authorization preserved (bigfox_so_user_can_access_branch)
--   - Audit logging preserved (bigfox_sales_order_audit_events)
--   - One PO per branch uniqueness (uq_so_branch_po_ref)
--   - Duplicate reference rejection (normalize_po_number -> NULL check)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Modify create_bigfox_so_invoice: replace the 'confirmed' status gate
--    with a 'cancelled' status gate only.
--    All other validations (qty, number, idempotency, branch auth, etc.)
--    remain exactly as they were.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_bigfox_so_invoice(
  p_order_id UUID,
  p_line_id UUID,
  p_invoice_number TEXT,
  p_invoice_date DATE,
  p_qty INT,
  p_unit_price NUMERIC,
  p_tax_rate NUMERIC,
  p_notes TEXT,
  p_idempotency_key UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_line public.bigfox_sales_order_lines%ROWTYPE;
  v_existing_link public.bigfox_sales_order_invoice_links%ROWTYPE;
  v_existing_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_root_id UUID;
  v_invoiced BIGINT;
  v_remaining BIGINT;
  v_link_id UUID;
  v_invoice_id UUID;
  v_subtotal NUMERIC(14,2);
  v_tax NUMERIC(14,2);
  v_total NUMERIC(14,2);
BEGIN
  PERFORM public.assert_not_maintenance();

  IF v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can create invoices';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required';
  END IF;
  IF p_invoice_number IS NULL OR btrim(p_invoice_number) = '' THEN
    RAISE EXCEPTION 'Invoice number is required';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Invoice quantity must be positive';
  END IF;
  IF p_unit_price IS NULL OR p_unit_price < 0 THEN
    RAISE EXCEPTION 'Unit price cannot be negative';
  END IF;
  IF p_tax_rate IS NULL OR p_tax_rate < 0 THEN
    RAISE EXCEPTION 'Tax rate cannot be negative';
  END IF;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  SELECT * INTO v_line FROM public.bigfox_sales_order_lines WHERE id = p_line_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order line not found'; END IF;
  IF v_line.sales_order_id IS DISTINCT FROM v_order.id THEN
    RAISE EXCEPTION 'Line does not belong to this sales order';
  END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  -- Invoices may only be created against Draft or Confirmed sales orders.
    -- Cancelled and superseded orders are blocked by separate checks below.
  IF v_order.status NOT IN ('draft', 'confirmed') THEN
    RAISE EXCEPTION 'Invoices can only be created against a draft or confirmed sales order';
  END IF;
  IF NOT v_order.is_current THEN
    RAISE EXCEPTION 'Superseded orders cannot receive new invoices';
  END IF;
  IF v_line.product_id IS NULL THEN
    RAISE EXCEPTION 'The selected line is not mapped to a product; stock deduction is impossible';
  END IF;

  v_root_id := COALESCE(v_order.root_order_id, v_order.id);

  -- Idempotent retry resolves on the stable lineage identity.
  SELECT * INTO v_existing_link
  FROM public.bigfox_sales_order_invoice_links
  WHERE order_root_id = v_root_id
    AND line_no = v_line.line_no
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_existing_invoice
    FROM public.bigfox_sales_order_invoices
    WHERE invoice_link_id = v_existing_link.id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true,
        'idempotent', true,
        'invoice_id', v_existing_invoice.id,
        'link_id', v_existing_link.id
      );
    END IF;
  END IF;

  SELECT COALESCE(SUM(i.invoiced_qty), 0)
    INTO v_invoiced
  FROM public.bigfox_sales_order_invoice_links i
  WHERE i.sales_order_line_id = p_line_id
    AND i.status = 'active';

  v_remaining := v_line.ordered_qty - v_invoiced;
  IF p_qty > v_remaining THEN
    RAISE EXCEPTION 'Invoice quantity (%) exceeds the remaining ordered quantity (%)', p_qty, v_remaining;
  END IF;

  INSERT INTO public.bigfox_sales_order_invoice_links (
    sales_order_id, sales_order_line_id, branch_id, order_root_id, line_no,
    invoice_number, invoiced_qty, idempotency_key, created_by
  ) VALUES (
    v_order.id, p_line_id, v_order.branch_id, v_root_id, v_line.line_no,
    btrim(p_invoice_number), p_qty, p_idempotency_key, auth.uid()
  )
  RETURNING id INTO v_link_id;

  v_subtotal := round(p_qty * p_unit_price, 2);
  v_tax := round(v_subtotal * (p_tax_rate / 100.0), 2);
  v_total := v_subtotal + v_tax;

  INSERT INTO public.bigfox_sales_order_invoices (
    sales_order_id, sales_order_line_id, branch_id, invoice_link_id,
    invoice_number, invoice_date, product_id, sub_product_id,
    invoiced_qty, unit_price, tax_rate, subtotal, tax_amount, total_amount,
    notes, created_by
  ) VALUES (
    v_order.id, p_line_id, v_order.branch_id, v_link_id,
    btrim(p_invoice_number), COALESCE(p_invoice_date, CURRENT_DATE), v_line.product_id, v_line.sub_product_id,
    p_qty, p_unit_price, p_tax_rate, v_subtotal, v_tax, v_total,
    NULLIF(btrim(COALESCE(p_notes, '')), ''), auth.uid()
  )
  RETURNING id INTO v_invoice_id;

  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata
  ) VALUES (
    v_order.id, v_order.branch_id, 'invoice', v_invoice_id, 'invoice_created', auth.uid(),
    jsonb_build_object(
      'invoice_number', btrim(p_invoice_number),
      'line_no', v_line.line_no,
      'qty', p_qty,
      'total_amount', v_total,
      'product_id', v_line.product_id
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'invoice_id', v_invoice_id,
    'link_id', v_link_id,
    'total_amount', v_total
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Grant execute to authenticated users (consistent with other invoice RPCs)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_bigfox_so_invoice(UUID, UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bigfox_so_invoice(UUID, UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT, UUID) TO authenticated;