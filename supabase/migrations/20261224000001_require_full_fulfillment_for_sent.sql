-- ============================================================================
-- REQUIRE FULL ORDER FULFILLMENT BEFORE SALES ORDER / INCOMING PO BECOMES SENT
-- ============================================================================
-- BUSINESS RULE:
--   A sales order must remain in Draft/Confirmed while only part of its ordered
--   quantity has been invoiced and receipted. It becomes Sent only when:
--     1. Every active invoice has a confirmed triplicate receipt; AND
--     2. Every ordered line has been fully invoiced; AND
--     3. Every ordered line has fully confirmed receipt quantities.
--
--   This prevents a partial invoice/receipt (for example 3 of 10 units) from
--   flipping the sales order to Sent and blocking further invoices for the
--   remaining quantity.
--
-- INVOICE CREATION GATE:
--   Invoices are allowed for any non-cancelled, current sales order that still
--   has remaining ordered quantity (quantity validation remains enforced).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Helper: has the full ordered quantity been invoiced AND receipted?
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bfso_order_fully_fulfilled(p_order_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.bfso_triplicates_complete(p_order_id)
    AND EXISTS (
      SELECT 1
        FROM public.bigfox_sales_order_lines l
       WHERE l.sales_order_id = p_order_id
         AND l.ordered_qty > 0
    )
    AND NOT EXISTS (
      SELECT 1
        FROM public.bigfox_sales_order_lines l
       WHERE l.sales_order_id = p_order_id
         AND l.ordered_qty > 0
         AND (
           COALESCE((
             SELECT SUM(i.invoiced_qty)
               FROM public.bigfox_sales_order_invoices i
              WHERE i.sales_order_id = p_order_id
                AND i.sales_order_line_id = l.id
                AND i.status = 'active'
           ), 0) < l.ordered_qty
           OR COALESCE((
             SELECT SUM(r.confirmed_qty)
               FROM public.bigfox_sales_order_invoice_receipts r
               JOIN public.bigfox_sales_order_invoices i
                 ON i.id = r.invoice_id
              WHERE i.sales_order_id = p_order_id
                AND i.sales_order_line_id = l.id
                AND i.status = 'active'
           ), 0) < l.ordered_qty
         )
    );
$$;

-- ----------------------------------------------------------------------------
-- 2. Refresh incoming PO / sales order status using full-fulfillment readiness
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_incoming_po_status(
  p_incoming_order_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po            public.incoming_production_orders%ROWTYPE;
  v_so            public.bigfox_sales_orders%ROWTYPE;
  v_ready         BOOLEAN := FALSE;
  v_latest_at     TIMESTAMPTZ;
  v_latest_by     UUID;
  v_auto_send     BOOLEAN := FALSE;
  v_new_status    TEXT;
  v_actor         UUID := auth.uid();
  v_reason        TEXT;
  v_reason_inner  TEXT;
  v_so_previous   TEXT;
  new_sent_at     TIMESTAMPTZ;
  new_sent_by     UUID;
BEGIN
  IF p_incoming_order_id IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_po
    FROM public.incoming_production_orders
   WHERE id = p_incoming_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Rejection is a terminal manual decision. Never resurrect a rejected PO
  -- through the derived lifecycle.
  IF v_po.status = 'rejected' THEN
    RETURN;
  END IF;

  -- The unique link index guarantees at most one row, but a superseded
  -- revision must still count: do not filter on `is_current` here.
  SELECT * INTO v_so
    FROM public.bigfox_sales_orders
   WHERE incoming_order_id = p_incoming_order_id
   ORDER BY is_current DESC, created_at DESC
   LIMIT 1;

  -- Business rule: If the Sales Order was reopened, the Incoming PO must
  -- revert to Draft. Previously confirmed triplicate receipts must not
  -- automatically restore Sent status after reopening.
  --
  -- New: check that every active invoice's receipt confirmation occurred
  -- after the Sales Order's sent_reopened_at timestamp. If any active
  -- invoice has a receipt confirmed on or before reopening, the PO cannot
  -- become Sent until all receipts are freshly confirmed.
  IF v_so.id IS NOT NULL AND v_so.sent_reopened_at IS NOT NULL THEN
    -- Block if any active invoice has a receipt confirmed on or before reopening.
    -- This ensures old confirmations cannot satisfy the post-reopening workflow.
    IF EXISTS (
      SELECT 1 FROM public.bigfox_sales_order_invoice_receipts r
      JOIN public.bigfox_sales_order_invoices i
        ON r.invoice_id = i.id
      WHERE i.sales_order_id = v_so.id
        AND i.status = 'active'
        AND r.confirmed_at IS NOT NULL
        AND r.confirmed_at <= v_so.sent_reopened_at
    ) THEN
      -- Old receipts block Sent; force Draft and skip auto-send.
      v_new_status := 'draft';
      v_reason := coalesce(p_reason, 'Sales Order was reopened');
      v_reason_inner := 'Sales Order was reopened';
      v_ready := FALSE;
      v_auto_send := FALSE;
    ELSE
      -- All active invoices' receipts are fresh (confirmed after reopening).
      -- Fall through to the full fulfillment check below.
      v_new_status := NULL;
      v_reason := NULL;
      v_ready := public.bfso_order_fully_fulfilled(v_so.id);

      SELECT r.confirmed_at, r.confirmed_by
        INTO v_latest_at, v_latest_by
        FROM public.bigfox_sales_order_invoice_receipts r
       WHERE r.sales_order_id = v_so.id
       ORDER BY r.confirmed_at DESC, r.id DESC
       LIMIT 1;

      v_auto_send :=
        v_ready
        AND v_so.status <> 'cancelled'
        AND (
          v_so.sent_reopened_at IS NULL
          OR (v_latest_at IS NOT NULL AND v_latest_at > v_so.sent_reopened_at)
        );
    END IF;
  ELSE
    IF v_so.id IS NULL THEN
      v_new_status := 'draft';
      v_reason := coalesce(p_reason, 'No linked sales order');
    ELSE
      v_ready := public.bfso_order_fully_fulfilled(v_so.id);

      SELECT r.confirmed_at, r.confirmed_by
        INTO v_latest_at, v_latest_by
        FROM public.bigfox_sales_order_invoice_receipts r
       WHERE r.sales_order_id = v_so.id
       ORDER BY r.confirmed_at DESC, r.id DESC
       LIMIT 1;

      v_auto_send :=
        v_ready
        AND v_so.status <> 'cancelled'
        AND (
          v_so.sent_reopened_at IS NULL
          OR (v_latest_at IS NOT NULL AND v_latest_at > v_so.sent_reopened_at)
        );
    END IF;
  END IF;

    IF v_auto_send THEN
      v_new_status := 'sent';
      v_reason := 'Full ordered quantity fulfilled with confirmed triplicate receipts';
    ELSE
      v_new_status := 'draft';
      -- Determine the audit reason with proper precedence:
      -- 1. Sales Order cancellation reason (strongest priority)
      -- 2. Sales Order reopening reason (takes priority over trigger reasons)
      -- 3. Full ordered quantity / triplicate receipts pending
      -- 4. Receipt confirmation reason (only for INSERT, not overriding stronger reasons)
      -- 5. Trigger-provided p_reason as last resort
      v_reason := CASE
        WHEN v_so.status = 'cancelled' THEN
          'Linked sales order cancelled'
        WHEN v_so.sent_reopened_at IS NOT NULL AND v_reason_inner = 'Sales Order was reopened' AND v_new_status = 'draft' THEN
          'Linked sales order reopened'
        WHEN NOT v_ready THEN
          'Order quantity not fully fulfilled'
        ELSE
          p_reason
      END;
    END IF;

    -- Keep the sales order in step with the derivation.
    IF v_auto_send AND v_so.status <> 'sent' THEN
      v_so_previous := v_so.status;
      UPDATE public.bigfox_sales_orders
         SET status = 'sent',
             sent_at = coalesce(v_latest_at, now()),
             sent_by = coalesce(v_latest_by, v_actor),
             updated_at = now()
       WHERE id = v_so.id;

      INSERT INTO public.bigfox_sales_order_audit_events
        (sales_order_id, branch_id, entity_type, entity_id, action, actor_id,
         before_json, after_json, reason)
      VALUES
        (v_so.id, v_so.branch_id, 'order', v_so.id, 'sent',
         coalesce(v_latest_by, v_actor),
         jsonb_build_object('status', v_so_previous),
         jsonb_build_object('status', 'sent', 'triplicates', public.bfso_triplicate_progress(v_so.id)),
         'Full ordered quantity invoiced and confirmed via triplicate receipts');
    ELSIF NOT v_auto_send AND v_so.status = 'sent' THEN
      UPDATE public.bigfox_sales_orders
         SET status = 'confirmed',
             sent_at = NULL,
             sent_by = NULL,
             updated_at = now()
       WHERE id = v_so.id;

      INSERT INTO public.bigfox_sales_order_audit_events
        (sales_order_id, branch_id, entity_type, entity_id, action, actor_id,
         before_json, after_json, reason)
      VALUES
        (v_so.id, v_so.branch_id, 'order', v_so.id, 'reopened', v_actor,
         jsonb_build_object('status', 'sent'),
         jsonb_build_object('status', 'confirmed', 'triplicates', public.bfso_triplicate_progress(v_so.id)),
         v_reason);
    END IF;

  -- Compute the expected new lifecycle metadata values after the update.
  -- This is used by the idempotency guard to determine whether the PO's
  -- sent_at/sent_by would change, even if the status remains the same.
  -- The authoritative source is the latest receipt confirmation timestamp/user;
  -- existing potentially incorrect values are not preserved.
  IF v_new_status = 'sent' THEN
    new_sent_at := coalesce(v_latest_at, now());
    new_sent_by := coalesce(v_latest_by, v_actor);
  ELSE
    new_sent_at := NULL;
    new_sent_by := NULL;
  END IF;

  -- Idempotency guard: only update the incoming PO and create audit entry
  -- if the PO's actual state would change. This includes not just the status
  -- but all derived lifecycle metadata (sent_at, sent_by). This allows the
  -- function to be safely called multiple times (e.g. via triggers after
  -- invoice/receipt changes) without creating duplicate audit entries or
  -- modifying data that is already correct.
  IF v_po.status IS DISTINCT FROM v_new_status
      OR v_po.sales_order_id IS DISTINCT FROM v_so.id
      OR v_po.sales_order_number IS DISTINCT FROM v_so.so_number
      OR v_po.sent_at IS DISTINCT FROM new_sent_at
      OR v_po.sent_by IS DISTINCT FROM new_sent_by THEN
    UPDATE public.incoming_production_orders
       SET status = v_new_status,
           sent_at = CASE WHEN v_new_status = 'sent'
                          THEN new_sent_at ELSE NULL END,
           sent_by = CASE WHEN v_new_status = 'sent'
                          THEN new_sent_by ELSE NULL END,
           sales_order_id = v_so.id,
           sales_order_number = v_so.so_number,
           updated_at = now()
     WHERE id = p_incoming_order_id;

    IF v_po.status IS DISTINCT FROM v_new_status THEN
      INSERT INTO public.incoming_production_order_audit
        (branch_id, order_id, entity_type, entity_id, action, actor_id,
         before, after, reason)
      VALUES
        (v_po.branch_id, v_po.id, 'order', v_po.id, 'status_changed',
         coalesce(v_latest_by, v_actor),
         jsonb_build_object(
           'status', v_po.status,
           'sales_order_id', v_po.sales_order_id,
           'sales_order_number', v_po.sales_order_number
         ),
         jsonb_build_object(
           'status', v_new_status,
           'sales_order_id', v_so.id,
           'sales_order_number', v_so.so_number,
           'sent_at', v_latest_at
         ),
         v_reason);
    END IF;
  ELSE
    -- Nothing changed; function is now idempotent; return early.
    RETURN;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Allow new invoices while any ordered quantity remains (non-cancelled)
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
  -- Invoices may be created against any non-cancelled current sales order
  -- that still has remaining ordered quantity (checked below).
  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled sales orders cannot receive invoices';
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
-- 4. Grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.bfso_order_fully_fulfilled(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.refresh_incoming_po_status(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_bigfox_so_invoice(UUID, UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bigfox_so_invoice(UUID, UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT, UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Backfill: demote any prematurely-Sent orders that are not fully fulfilled
--    Updating status fires bfso_order_sync_incoming_po_trg, which refreshes the
--    linked incoming PO to Draft and records the audit reason.
-- ----------------------------------------------------------------------------
UPDATE public.bigfox_sales_orders so
   SET status = 'confirmed',
       sent_at = NULL,
       sent_by = NULL,
       updated_at = now()
 WHERE so.status = 'sent'
   AND NOT public.bfso_order_fully_fulfilled(so.id);
