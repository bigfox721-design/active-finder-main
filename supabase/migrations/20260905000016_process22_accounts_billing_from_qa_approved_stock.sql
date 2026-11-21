-- Process 22: Accounts Billing from QA-Approved Finished Stock
-- Billing queue, batch-traced invoices, stock deduction on confirm, cancellation with restoration

-- ============================================================
-- 1. Add billing columns to sales_entries
-- ============================================================
ALTER TABLE public.sales_entries
  ADD COLUMN IF NOT EXISTS batch_number TEXT,
  ADD COLUMN IF NOT EXISTS finished_goods_id UUID REFERENCES public.finished_goods(id),
  ADD COLUMN IF NOT EXISTS unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

-- ============================================================
-- 2. Add batch_number to approved_stock for traceability
-- ============================================================
ALTER TABLE public.approved_stock
  ADD COLUMN IF NOT EXISTS batch_number TEXT;

-- ============================================================
-- 3. Backfill approved_stock.batch_number from finished_goods
-- ============================================================
UPDATE public.approved_stock AS asd
SET batch_number = fg.batch_number
FROM public.finished_goods fg
WHERE asd.finished_goods_id = fg.id
  AND asd.batch_number IS NULL;

-- ============================================================
-- 4. Index on sales_entries.finished_goods_id
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_sales_entries_fg ON public.sales_entries(finished_goods_id);
CREATE INDEX IF NOT EXISTS idx_sales_entries_status ON public.sales_entries(status);

-- ============================================================
-- 5. View: billing_queue_view — billable finished goods with available quantities
-- ============================================================
CREATE OR REPLACE VIEW public.billing_queue_view AS
SELECT
  fg.id AS finished_goods_id,
  fg.branch_id,
  fg.product_id,
  p.name AS product_name,
  p.unit AS product_unit,
  p.code AS product_code,
  fg.batch_number,
  fg.quantity AS produced_qty,
  COALESCE(SUM(asd.quantity), 0) AS approved_qty,
  (SELECT COALESCE(SUM(se.quantity), 0)
   FROM public.sales_entries se
   WHERE se.finished_goods_id = fg.id
     AND se.status = 'confirmed') AS billed_qty,
  COALESCE(SUM(asd.quantity), 0) AS available_qty,
  fg.produced_at,
  MAX(asd.approved_at) AS qa_approved_at
FROM public.finished_goods fg
JOIN public.products p ON p.id = fg.product_id
LEFT JOIN public.approved_stock asd ON asd.finished_goods_id = fg.id
WHERE fg.billable = TRUE
  AND fg.qa_status = 'passed'
GROUP BY fg.id, fg.branch_id, fg.product_id, p.name, p.unit, p.code,
         fg.batch_number, fg.quantity, fg.produced_at
HAVING COALESCE(SUM(asd.quantity), 0) > 0;

-- ============================================================
-- 6. View: billing_blocked_view — finished goods that cannot be billed
-- ============================================================
CREATE OR REPLACE VIEW public.billing_blocked_view AS
SELECT
  fg.id AS finished_goods_id,
  fg.branch_id,
  fg.product_id,
  p.name AS product_name,
  p.unit AS product_unit,
  fg.batch_number,
  fg.quantity,
  fg.qa_status,
  fg.billable,
  fg.produced_at,
  CASE
    WHEN fg.qa_status = 'pending' THEN 'QA inspection pending'
    WHEN fg.qa_status = 'pending_reinspection' THEN 'Quantity in rework — awaiting re-inspection'
    WHEN fg.qa_status = 'rejected' THEN 'Quantity rejected by QA'
    WHEN fg.qa_status = 'passed' AND fg.billable = FALSE THEN 'Approved but not marked billable'
    ELSE 'No approved stock available'
  END AS block_reason
FROM public.finished_goods fg
JOIN public.products p ON p.id = fg.product_id
WHERE fg.qa_status IN ('pending', 'pending_reinspection', 'rejected')
   OR (fg.qa_status = 'passed' AND fg.billable = FALSE);

-- ============================================================
-- 7. Function: generate_invoice_number
-- ============================================================
CREATE OR REPLACE FUNCTION public.generate_invoice_number(p_branch_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INT;
BEGIN
  SELECT COUNT(*) + 1 INTO v_seq
  FROM public.sales_entries
  WHERE branch_id = p_branch_id;

  RETURN 'INV-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

-- ============================================================
-- 8. Rewrite: record_sale_approved → create_billing_invoice
--    Creates DRAFT invoice with batch traceability and billing details
-- ============================================================
CREATE OR REPLACE FUNCTION public.record_sale_approved(
  p_product_id UUID,
  p_quantity INT,
  p_branch_id UUID,
  p_sale_date DATE DEFAULT CURRENT_DATE,
  p_reference_no TEXT DEFAULT NULL,
  p_finished_goods_id UUID DEFAULT NULL,
  p_unit_price NUMERIC DEFAULT 0,
  p_tax_rate NUMERIC DEFAULT 0,
  p_customer_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_approved INT;
  v_sale_id UUID;
  v_subtotal NUMERIC;
  v_total NUMERIC;
  v_batch_number TEXT;
  v_invoice_number TEXT;
  v_fg RECORD;
BEGIN
  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be greater than 0';
  END IF;

  -- Validate specific batch if provided
  IF p_finished_goods_id IS NOT NULL THEN
    SELECT * INTO v_fg
    FROM public.finished_goods
    WHERE id = p_finished_goods_id
      AND qa_status = 'passed'
      AND billable = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected batch is not billable. Only QA-approved finished goods can be invoiced.';
    END IF;

    IF v_fg.product_id != p_product_id THEN
      RAISE EXCEPTION 'Selected batch does not belong to the chosen product.';
    END IF;

    -- Check available stock for this specific batch
    SELECT COALESCE(SUM(quantity), 0) INTO v_total_approved
    FROM public.approved_stock
    WHERE finished_goods_id = p_finished_goods_id;

    IF v_total_approved < p_quantity THEN
      RAISE EXCEPTION 'Insufficient approved stock for batch %: have % available, need %. Available billable quantity is %.',
        COALESCE(v_fg.batch_number, 'N/A'), v_total_approved, p_quantity, v_total_approved;
    END IF;

    v_batch_number := v_fg.batch_number;
  ELSE
    -- Check total approved stock for product+branch
    SELECT COALESCE(SUM(quantity), 0) INTO v_total_approved
    FROM public.approved_stock
    WHERE product_id = p_product_id
      AND branch_id = p_branch_id;

    IF v_total_approved < p_quantity THEN
      RAISE EXCEPTION 'Insufficient QA-approved stock: have % approved, need %. Only QA-approved products can be billed.',
        v_total_approved, p_quantity;
    END IF;
  END IF;

  -- Calculate amounts
  v_subtotal := p_quantity * p_unit_price;
  v_total := v_subtotal + (v_subtotal * p_tax_rate / 100);

  -- Generate invoice number
  v_invoice_number := public.generate_invoice_number(p_branch_id);

  -- Insert DRAFT sale entry (stock NOT deducted yet)
  INSERT INTO public.sales_entries (
    branch_id, product_id, quantity, sale_date, reference_no,
    created_by, status, batch_number, finished_goods_id,
    unit_price, tax_rate, subtotal, total_amount, customer_name
  )
  VALUES (
    p_branch_id, p_product_id, p_quantity, p_sale_date,
    COALESCE(p_reference_no, v_invoice_number),
    auth.uid(), 'draft', v_batch_number, p_finished_goods_id,
    p_unit_price, p_tax_rate, v_subtotal, v_total, p_customer_name
  )
  RETURNING id INTO v_sale_id;

  -- Activity log
  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (p_branch_id, auth.uid(), 'INVOICE_CREATED',
    'Draft invoice created for ' || p_quantity || ' units'
    || CASE WHEN v_batch_number IS NOT NULL THEN ' (batch: ' || v_batch_number || ')' ELSE '' END
    || CASE WHEN p_customer_name IS NOT NULL THEN ' — Customer: ' || p_customer_name ELSE '' END
    || CASE WHEN v_total > 0 THEN ' — Total: ₹' || v_total::TEXT ELSE '' END,
    v_sale_id);

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', v_sale_id,
    'invoice_number', COALESCE(p_reference_no, v_invoice_number),
    'batch_number', v_batch_number,
    'status', 'draft',
    'subtotal', v_subtotal,
    'total', v_total,
    'approved_remaining', v_total_approved,
    'message', 'Draft invoice created. Confirm to deduct from approved stock.'
  );
END;
$$;

-- ============================================================
-- 9. Rewrite: confirm_invoice — deduct from approved_stock + inventory, audit logs
-- ============================================================
CREATE OR REPLACE FUNCTION public.confirm_invoice(
  p_sale_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_total_approved INT;
  v_remaining INT;
  v_row RECORD;
  v_inventory_prev INT;
  v_inventory_new INT;
BEGIN
  -- Lock the sale row, verify it is draft
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or already confirmed/cancelled (id: %)', p_sale_id;
  END IF;

  -- Re-check approved stock at confirmation time
  SELECT COALESCE(SUM(quantity), 0) INTO v_total_approved
  FROM public.approved_stock
  WHERE product_id = v_sale.product_id
    AND branch_id = v_sale.branch_id;

  IF v_total_approved < v_sale.quantity THEN
    RAISE EXCEPTION 'Insufficient QA-approved stock at confirmation: have % approved, need %. Stock may have been used by another invoice.',
      v_total_approved, v_sale.quantity;
  END IF;

  -- Deduct from approved_stock (FIFO: oldest first)
  v_remaining := v_sale.quantity;
  FOR v_row IN
    SELECT id, quantity
    FROM public.approved_stock
    WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id
    ORDER BY approved_at ASC
    FOR UPDATE
  LOOP
    IF v_remaining <= 0 THEN EXIT; END IF;
    IF v_row.quantity <= v_remaining THEN
      v_remaining := v_remaining - v_row.quantity;
      DELETE FROM public.approved_stock WHERE id = v_row.id;
    ELSE
      UPDATE public.approved_stock
      SET quantity = quantity - v_remaining
      WHERE id = v_row.id;
      v_remaining := 0;
    END IF;
  END LOOP;

  -- Get current inventory before deduction
  SELECT COALESCE(quantity, 0) INTO v_inventory_prev
  FROM public.inventory
  WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id;

  -- Also deduct from inventory (keep inventory in sync)
  UPDATE public.inventory
  SET quantity = quantity - v_sale.quantity, updated_at = NOW()
  WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id;

  v_inventory_new := v_inventory_prev - v_sale.quantity;

  -- Mark invoice as confirmed
  UPDATE public.sales_entries
  SET status = 'confirmed',
      confirmed_at = NOW(),
      confirmed_by = auth.uid()
  WHERE id = p_sale_id;

  -- Inventory transaction: SALES_INVOICE
  INSERT INTO public.inventory_logs (
    branch_id, product_id, change_type, quantity_change,
    previous_stock, new_stock, reference_id, reference_type, notes, created_by
  )
  VALUES (
    v_sale.branch_id, v_sale.product_id, 'SALES_INVOICE', -v_sale.quantity,
    v_inventory_prev, v_inventory_new, p_sale_id, 'sales_entries',
    'Invoice confirmed'
    || CASE WHEN v_sale.batch_number IS NOT NULL THEN ' — Batch: ' || v_sale.batch_number ELSE '' END
    || CASE WHEN v_sale.customer_name IS NOT NULL THEN ' — Customer: ' || v_sale.customer_name ELSE '' END,
    auth.uid()
  );

  -- Activity logs
  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_CONFIRMED',
    'Invoice confirmed — ' || v_sale.quantity || ' units deducted from approved stock'
    || CASE WHEN v_sale.batch_number IS NOT NULL THEN ' (batch: ' || v_sale.batch_number || ')' ELSE '' END
    || CASE WHEN v_sale.total_amount > 0 THEN ' — Total: ₹' || v_sale.total_amount::TEXT ELSE '' END,
    p_sale_id);

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_sale.branch_id, auth.uid(), 'FINISHED_STOCK_DEDUCTED',
    v_sale.quantity || ' units deducted from approved finished stock'
    || CASE WHEN v_sale.batch_number IS NOT NULL THEN ' (batch: ' || v_sale.batch_number || ')' ELSE '' END
    || ' — Remaining approved: ' || (v_total_approved - v_sale.quantity)::TEXT,
    p_sale_id);

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'confirmed',
    'quantity_sold', v_sale.quantity,
    'batch_number', v_sale.batch_number,
    'approved_remaining', v_total_approved - v_sale.quantity
  );
END;
$$;

-- ============================================================
-- 10. Rewrite: cancel_invoice — handle both draft and confirmed with stock restoration
-- ============================================================
CREATE OR REPLACE FUNCTION public.cancel_invoice(
  p_sale_id UUID,
  p_cancel_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_inventory_prev INT;
  v_inventory_new INT;
BEGIN
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status IN ('draft', 'confirmed')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or already cancelled (id: %)', p_sale_id;
  END IF;

  IF v_sale.status = 'draft' THEN
    -- Simple cancel — no stock was deducted
    UPDATE public.sales_entries
    SET status = 'cancelled',
        cancelled_at = NOW(),
        cancelled_by = auth.uid(),
        cancel_reason = p_cancel_reason
    WHERE id = p_sale_id;

    -- Activity log
    INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
    VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_CANCELLED',
      'Draft invoice cancelled'
      || CASE WHEN p_cancel_reason IS NOT NULL THEN ' — Reason: ' || p_cancel_reason ELSE '' END,
      p_sale_id);

    RETURN jsonb_build_object(
      'success', true,
      'sale_id', p_sale_id,
      'status', 'cancelled',
      'message', 'Draft invoice cancelled.'
    );
  END IF;

  -- For confirmed invoices: restore approved_stock + inventory
  -- Get current inventory before restoration
  SELECT COALESCE(quantity, 0) INTO v_inventory_prev
  FROM public.inventory
  WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id;

  -- Restore approved_stock (add back as a new row with same batch)
  INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity, batch_number)
  VALUES (v_sale.branch_id, v_sale.product_id, v_sale.finished_goods_id, v_sale.quantity, v_sale.batch_number);

  -- Restore inventory
  UPDATE public.inventory
  SET quantity = quantity + v_sale.quantity, updated_at = NOW()
  WHERE product_id = v_sale.product_id AND branch_id = v_sale.branch_id;

  v_inventory_new := v_inventory_prev + v_sale.quantity;

  -- Mark invoice as cancelled
  UPDATE public.sales_entries
  SET status = 'cancelled',
      cancelled_at = NOW(),
      cancelled_by = auth.uid(),
      cancel_reason = p_cancel_reason
  WHERE id = p_sale_id;

  -- Inventory reversal transaction
  INSERT INTO public.inventory_logs (
    branch_id, product_id, change_type, quantity_change,
    previous_stock, new_stock, reference_id, reference_type, notes, created_by
  )
  VALUES (
    v_sale.branch_id, v_sale.product_id, 'SALES_INVOICE_REVERSAL', v_sale.quantity,
    v_inventory_prev, v_inventory_new, p_sale_id, 'sales_entries',
    'Confirmed invoice cancelled — stock restored'
    || CASE WHEN v_sale.batch_number IS NOT NULL THEN ' — Batch: ' || v_sale.batch_number ELSE '' END
    || CASE WHEN p_cancel_reason IS NOT NULL THEN ' — Reason: ' || p_cancel_reason ELSE '' END,
    auth.uid()
  );

  -- Activity logs
  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_CANCELLED',
    'Confirmed invoice cancelled — ' || v_sale.quantity || ' units restored'
    || CASE WHEN v_sale.batch_number IS NOT NULL THEN ' (batch: ' || v_sale.batch_number || ')' ELSE '' END
    || CASE WHEN p_cancel_reason IS NOT NULL THEN ' — Reason: ' || p_cancel_reason ELSE '' END,
    p_sale_id);

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_sale.branch_id, auth.uid(), 'FINISHED_STOCK_RESTORED',
    v_sale.quantity || ' units restored to approved finished stock'
    || CASE WHEN v_sale.batch_number IS NOT NULL THEN ' (batch: ' || v_sale.batch_number || ')' ELSE '' END,
    p_sale_id);

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'cancelled',
    'quantity_restored', v_sale.quantity,
    'message', 'Confirmed invoice cancelled. ' || v_sale.quantity || ' units restored to approved stock.'
  );
END;
$$;

-- ============================================================
-- 11. View: billing_summary — aggregate billing stats per branch
-- ============================================================
CREATE OR REPLACE VIEW public.billing_summary AS
SELECT
  branch_id,
  COUNT(*) FILTER (WHERE status = 'draft') AS draft_count,
  SUM(quantity) FILTER (WHERE status = 'draft') AS draft_qty,
  COUNT(*) FILTER (WHERE status = 'confirmed') AS confirmed_count,
  SUM(quantity) FILTER (WHERE status = 'confirmed') AS confirmed_qty,
  SUM(total_amount) FILTER (WHERE status = 'confirmed') AS confirmed_revenue,
  COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled_count,
  SUM(quantity) FILTER (WHERE status = 'cancelled') AS cancelled_qty
FROM public.sales_entries
GROUP BY branch_id;

-- ============================================================
-- 12. Notification function: notify accounts when QA approves finished goods
-- ============================================================
CREATE OR REPLACE FUNCTION public.notify_accounts_on_qa_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product_name TEXT;
  v_branch_id UUID;
BEGIN
  -- Only fire when status changes to passed AND billable becomes TRUE
  IF NEW.qa_status = 'passed' AND NEW.billable = TRUE
     AND (OLD.qa_status IS DISTINCT FROM 'passed' OR OLD.billable IS DISTINCT FROM TRUE) THEN

    SELECT name INTO v_product_name FROM public.products WHERE id = NEW.product_id;
    v_branch_id := NEW.branch_id;

    -- Notify accounts role
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES (
      v_branch_id,
      'qa_approved_billing',
      'QA Approved — Ready for Billing',
      COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(NEW.batch_number, 'N/A')
      || ' — ' || NEW.quantity || ' units approved and ready for invoicing.',
      NEW.id,
      'accounts'
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_accounts_on_qa_approval ON public.finished_goods;
CREATE TRIGGER trg_notify_accounts_on_qa_approval
  AFTER UPDATE ON public.finished_goods
  FOR EACH ROW
  WHEN (NEW.qa_status = 'passed' AND NEW.billable = TRUE
        AND (OLD.qa_status IS DISTINCT FROM 'passed' OR OLD.billable IS DISTINCT FROM TRUE))
  EXECUTE FUNCTION public.notify_accounts_on_qa_approval();

-- ============================================================
-- 13. Add qa_approved_billing to ROLE_NOTIFICATION_MAP (via comments only;
--     the app's TypeScript ROLE_NOTIFICATION_MAP must be updated separately)
-- ============================================================
-- Notification type 'qa_approved_billing' targets role 'accounts'
-- See useNotifications.ts ROLE_NOTIFICATION_MAP update

-- ============================================================
-- 14. Enhance process_qa_result to also notify accounts on approval
--     (re-create with notification built in)
-- ============================================================
CREATE OR REPLACE FUNCTION public.process_qa_result(
  p_finished_goods_id UUID,
  p_passed_qty INT,
  p_rework_qty INT DEFAULT 0,
  p_rework_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fg RECORD;
  v_rework_fg_id UUID;
  v_product_name TEXT;
BEGIN
  SELECT * INTO v_fg
  FROM public.finished_goods
  WHERE id = p_finished_goods_id
    AND qa_status IN ('pending', 'pending_reinspection')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Finished goods batch not found or not in inspectable status (id: %)', p_finished_goods_id;
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_fg.product_id;

  IF p_passed_qty <= 0 THEN
    RAISE EXCEPTION 'Passed quantity must be greater than 0';
  END IF;

  IF p_passed_qty + p_rework_qty > v_fg.quantity THEN
    RAISE EXCEPTION 'Passed (%) + rework (%) cannot exceed produced quantity (%)',
      p_passed_qty, p_rework_qty, v_fg.quantity;
  END IF;

  -- All passed
  IF p_rework_qty = 0 THEN
    UPDATE public.finished_goods
    SET qa_status = 'passed',
        billable = TRUE,
        notes = COALESCE(notes, '') || E'\nQA Approved: ' || p_passed_qty || ' units'
    WHERE id = p_finished_goods_id;

    INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity, batch_number)
    VALUES (v_fg.branch_id, v_fg.product_id, p_finished_goods_id, p_passed_qty, v_fg.batch_number);

    -- Activity log
    INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
    VALUES (v_fg.branch_id, auth.uid(), 'QA_APPROVED',
      COALESCE(v_product_name, 'Product') || ' — ' || p_passed_qty || ' units approved'
      || CASE WHEN v_fg.batch_number IS NOT NULL THEN ' (batch: ' || v_fg.batch_number || ')' ELSE '' END,
      p_finished_goods_id);

    -- Notify production
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES (v_fg.branch_id, 'quality_passed', 'QA Passed',
      COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
      || ' — ' || p_passed_qty || ' units passed QA.',
      p_finished_goods_id, NULL);

    -- Notify accounts (via trigger on finished_goods update, or directly here)
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES (v_fg.branch_id, 'qa_approved_billing', 'QA Approved — Ready for Billing',
      COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
      || ' — ' || p_passed_qty || ' units approved and ready for invoicing.',
      p_finished_goods_id, 'accounts');

    RETURN jsonb_build_object(
      'success', true, 'finished_goods_id', p_finished_goods_id,
      'approved_qty', p_passed_qty, 'status', 'passed'
    );
  END IF;

  -- Partial pass + rework
  UPDATE public.finished_goods
  SET quantity = p_passed_qty,
      qa_status = 'passed',
      billable = TRUE,
      notes = COALESCE(notes, '') || E'\nQA Split — Passed: ' || p_passed_qty || ', Rework: ' || p_rework_qty
  WHERE id = p_finished_goods_id;

  INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity, batch_number)
  VALUES (v_fg.branch_id, v_fg.product_id, p_finished_goods_id, p_passed_qty, v_fg.batch_number);

  -- Create rework finished goods for rework portion
  INSERT INTO public.finished_goods (
    branch_id, production_order_id, product_id, sub_product_id,
    quantity, qa_status, billable, batch_number, notes, produced_by, produced_at
  )
  VALUES (
    v_fg.branch_id, v_fg.production_order_id, v_fg.product_id, v_fg.sub_product_id,
    p_rework_qty, 'pending', FALSE, v_fg.batch_number || '-RW',
    'Rework from batch ' || COALESCE(v_fg.batch_number, 'N/A') || ' — ' || COALESCE(p_rework_reason, 'No reason'),
    auth.uid(), NOW()
  )
  RETURNING id INTO v_rework_fg_id;

  -- Create rework order
  INSERT INTO public.rework_orders (
    branch_id, finished_goods_id, production_order_id, product_id, sub_product_id,
    original_qty, rework_qty, rework_reason, status, rework_cycle, parent_rework_id, created_by
  )
  VALUES (
    v_fg.branch_id, p_finished_goods_id, v_fg.production_order_id, v_fg.product_id, v_fg.sub_product_id,
    v_fg.quantity, p_rework_qty, p_rework_reason, 'pending',
    COALESCE((SELECT MAX(rework_cycle) FROM public.rework_orders WHERE finished_goods_id = p_finished_goods_id), 0) + 1,
    NULL, auth.uid()
  );

  -- Activity logs
  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_fg.branch_id, auth.uid(), 'QA_APPROVED',
    COALESCE(v_product_name, 'Product') || ' — ' || p_passed_qty || ' units approved (partial)',
    p_finished_goods_id);

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_fg.branch_id, auth.uid(), 'REWORK_STARTED',
    COALESCE(v_product_name, 'Product') || ' — ' || p_rework_qty || ' units sent for rework',
    v_rework_fg_id);

  -- Notify production (rework)
  INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
  VALUES (v_fg.branch_id, 'quality_resubmission', 'Rework Required',
    COALESCE(v_product_name, 'Product') || ' — ' || p_rework_qty || ' units require rework.',
    v_rework_fg_id, NULL);

  -- Notify accounts (approved portion)
  INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
  VALUES (v_fg.branch_id, 'qa_approved_billing', 'QA Approved — Ready for Billing',
    COALESCE(v_product_name, 'Product') || ' batch ' || COALESCE(v_fg.batch_number, 'N/A')
    || ' — ' || p_passed_qty || ' units approved and ready for invoicing.',
    p_finished_goods_id, 'accounts');

  RETURN jsonb_build_object(
    'success', true, 'finished_goods_id', p_finished_goods_id,
    'approved_qty', p_passed_qty, 'rework_fg_id', v_rework_fg_id,
    'rework_qty', p_rework_qty, 'status', 'partial_pass'
  );
END;
$$;

-- ============================================================
-- Done — Process 22 migration complete
-- ============================================================
