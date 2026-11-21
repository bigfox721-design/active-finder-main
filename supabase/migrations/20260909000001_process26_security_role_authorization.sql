-- Process 26: Security — Add role-based authorization to all critical RPCs
-- This migration adds role checks to every data-modifying RPC function.
-- Functions are recreated with the same signature but with authorization checks.

-- ============================================================
-- Helper: get current user's role
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.users WHERE id = auth.uid();
$$;

-- ============================================================
-- 1. QA functions — quality role only
-- ============================================================

-- process_qa_result
CREATE OR REPLACE FUNCTION public.process_qa_result(
  p_finished_goods_id UUID,
  p_qa_status TEXT,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL,
  p_rework_qty INT DEFAULT 0,
  p_rework_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch_id UUID;
  v_product_id UUID;
  v_sub_product_id UUID;
  v_production_order_id UUID;
  v_existing_rework RECORD;
  v_new_fg_id UUID;
  v_original_batch TEXT;
  v_current_cycle INT;
  v_parent_rework_id UUID;
  v_final_batch TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('quality', 'manager') THEN
    RAISE EXCEPTION 'Only quality or manager role can process QA results';
  END IF;

  SELECT branch_id, product_id, sub_product_id, production_order_id, batch_number
  INTO v_branch_id, v_product_id, v_sub_product_id, v_production_order_id, v_original_batch
  FROM public.finished_goods WHERE id = p_finished_goods_id;

  IF v_branch_id IS NULL THEN RAISE EXCEPTION 'Finished goods not found'; END IF;

  UPDATE public.finished_goods
  SET qa_status = p_qa_status, notes = COALESCE(p_notes, notes)
  WHERE id = p_finished_goods_id;

  IF p_qa_status = 'passed' THEN
    INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity, batch_number)
    VALUES (v_branch_id, v_product_id, p_finished_goods_id, p_quantity, v_original_batch);

    UPDATE public.finished_goods SET billable = TRUE WHERE id = p_finished_goods_id;

    PERFORM public.create_notification(
      v_branch_id, 'qa_approved',
      'QA Approved', 'Batch ' || COALESCE(v_original_batch, 'N/A') || ' approved — ' || p_quantity || ' units',
      p_finished_goods_id, 'accounts', 'SUCCESS', 'qa'
    );

    INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
    VALUES (v_branch_id, auth.uid(), 'QA_APPROVED', 'QA Approved', jsonb_build_object('entity_type','finished_goods','entity_id',p_finished_goods_id,'status','passed','quantity',p_quantity,'batch',v_original_batch));

  ELSIF p_qa_status = 'rejected' THEN
    PERFORM public.create_notification(
      v_branch_id, 'qa_rejected',
      'QA Rejected', 'Batch ' || COALESCE(v_original_batch, 'N/A') || ' rejected — ' || p_quantity || ' units',
      p_finished_goods_id, 'manager', 'URGENT', 'qa'
    );

    INSERT INTO public.rejected_stock (branch_id, finished_goods_id, production_order_id, product_id, sub_product_id, batch_number, quantity, rejection_reason, rework_qty, created_by)
    VALUES (v_branch_id, p_finished_goods_id, v_production_order_id, v_product_id, v_sub_product_id, v_original_batch, p_quantity, p_notes, p_rework_qty, auth.uid());

    INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
    VALUES (v_branch_id, auth.uid(), 'QA_REJECTED', 'QA Rejected', jsonb_build_object('entity_type','finished_goods','entity_id',p_finished_goods_id,'status','rejected','quantity',p_quantity,'reason',p_notes));

  ELSIF p_qa_status = 'rework' THEN
    SELECT ro.id, ro.rework_cycle, ro.parent_rework_id
    INTO v_existing_rework
    FROM public.rework_orders ro
    WHERE ro.finished_goods_id = p_finished_goods_id AND ro.status IN ('pending','in_progress')
    LIMIT 1;

    v_current_cycle := 1;
    v_parent_rework_id := NULL;

    IF FOUND THEN
      v_current_cycle := v_existing_rework.rework_cycle + 1;
      v_parent_rework_id := v_existing_rework.id;
    END IF;

    v_final_batch := public.generate_batch_number();

    INSERT INTO public.rework_orders (branch_id, finished_goods_id, production_order_id, product_id, sub_product_id, original_qty, rework_qty, rework_reason, status, rework_cycle, parent_rework_id, created_by)
    VALUES (v_branch_id, p_finished_goods_id, v_production_order_id, v_product_id, v_sub_product_id, p_quantity, p_rework_qty, p_notes, 'pending', v_current_cycle, v_parent_rework_id, auth.uid())
    RETURNING id INTO v_parent_rework_id;

    INSERT INTO public.finished_goods (branch_id, production_order_id, product_id, sub_product_id, quantity, qa_status, notes, produced_by, batch_number)
    VALUES (v_branch_id, v_production_order_id, v_product_id, v_sub_product_id, p_rework_qty, 'pending', 'Rework cycle ' || v_current_cycle || ': ' || COALESCE(p_notes,''), auth.uid(), v_final_batch)
    RETURNING id INTO v_new_fg_id;

    UPDATE public.rework_orders SET completed_finished_goods_id = v_new_fg_id, status = 'completed', completed_by = auth.uid(), completed_at = NOW() WHERE id = v_parent_rework_id;

    PERFORM public.create_notification(
      v_branch_id, 'rework_required',
      'Rework Required', 'Batch ' || COALESCE(v_original_batch,'N/A') || ' — ' || p_rework_qty || ' units need rework',
      p_finished_goods_id, 'user', 'WARNING', 'qa'
    );

    INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
    VALUES (v_branch_id, auth.uid(), 'QA_REWORK', 'QA Rework', jsonb_build_object('entity_type','finished_goods','entity_id',p_finished_goods_id,'status','rework','rework_qty',p_rework_qty,'cycle',v_current_cycle));
  END IF;
END;
$$;

-- reject_finished_goods
CREATE OR REPLACE FUNCTION public.reject_finished_goods(
  p_finished_goods_id UUID,
  p_quantity INT,
  p_rejection_reason TEXT,
  p_rework_qty INT DEFAULT 0
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fg RECORD;
  v_rejected_id UUID;
BEGIN
  IF public.get_current_user_role() NOT IN ('quality', 'manager') THEN
    RAISE EXCEPTION 'Only quality or manager role can reject finished goods';
  END IF;

  SELECT * INTO v_fg FROM public.finished_goods WHERE id = p_finished_goods_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Finished goods not found'; END IF;
  IF p_quantity > v_fg.quantity THEN RAISE EXCEPTION 'Reject quantity exceeds produced quantity'; END IF;

  INSERT INTO public.rejected_stock (branch_id, finished_goods_id, production_order_id, product_id, sub_product_id, batch_number, quantity, rejection_reason, rework_qty, created_by)
  VALUES (v_fg.branch_id, p_finished_goods_id, v_fg.production_order_id, v_fg.product_id, v_fg.sub_product_id, v_fg.batch_number, p_quantity, p_rejection_reason, p_rework_qty, auth.uid())
  RETURNING id INTO v_rejected_id;

  UPDATE public.finished_goods SET qa_status = 'rejected', notes = p_rejection_reason WHERE id = p_finished_goods_id;

  PERFORM public.create_notification(
    v_fg.branch_id, 'qa_rejected', 'Finished Goods Rejected',
    'Batch ' || COALESCE(v_fg.batch_number,'N/A') || ' — ' || p_quantity || ' units rejected',
    p_finished_goods_id, 'manager', 'URGENT', 'qa'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_fg.branch_id, auth.uid(), 'GOODS_REJECTED', 'Goods Rejected', jsonb_build_object('entity_type','finished_goods','entity_id',p_finished_goods_id,'quantity',p_quantity,'reason',p_rejection_reason,'rework_qty',p_rework_qty));

  RETURN v_rejected_id;
END;
$$;

-- complete_rework
CREATE OR REPLACE FUNCTION public.complete_rework(
  p_rework_order_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rework RECORD;
  v_batch TEXT;
  v_fg_id UUID;
BEGIN
  IF public.get_current_user_role() NOT IN ('quality', 'user', 'manager') THEN
    RAISE EXCEPTION 'Only quality, user, or manager role can complete rework';
  END IF;

  SELECT * INTO v_rework FROM public.rework_orders WHERE id = p_rework_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rework order not found'; END IF;
  IF v_rework.status NOT IN ('pending','in_progress') THEN RAISE EXCEPTION 'Rework order is not active'; END IF;

  v_batch := public.generate_batch_number();

  INSERT INTO public.finished_goods (branch_id, production_order_id, product_id, sub_product_id, quantity, qa_status, notes, produced_by, batch_number)
  VALUES (v_rework.branch_id, v_rework.production_order_id, v_rework.product_id, v_rework.sub_product_id, p_quantity, 'pending_reinspection', COALESCE(p_notes,'Rework completed'), auth.uid(), v_batch)
  RETURNING id INTO v_fg_id;

  UPDATE public.rework_orders SET status = 'completed', completed_finished_goods_id = v_fg_id, completed_by = auth.uid(), completed_at = NOW() WHERE id = p_rework_order_id;

  PERFORM public.create_notification(
    v_rework.branch_id, 'rework_completed', 'Rework Completed',
    'Rework order completed — ' || p_quantity || ' units ready for re-inspection',
    v_fg_id, 'quality', 'INFO', 'qa'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_rework.branch_id, auth.uid(), 'REWORK_COMPLETED', 'Rework Completed', jsonb_build_object('entity_type','rework_orders','entity_id',p_rework_order_id,'quantity',p_quantity,'new_batch',v_batch));

  RETURN v_fg_id;
END;
$$;

-- start_rework (drop first because return type changes from JSONB → VOID)
DROP FUNCTION IF EXISTS public.start_rework(UUID);
CREATE OR REPLACE FUNCTION public.start_rework(
  p_rework_order_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.get_current_user_role() NOT IN ('quality', 'user', 'manager') THEN
    RAISE EXCEPTION 'Only quality, user, or manager role can start rework';
  END IF;

  UPDATE public.rework_orders SET status = 'in_progress' WHERE id = p_rework_order_id AND status = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Rework order not found or not pending'; END IF;
END;
$$;

-- ============================================================
-- 2. Invoice functions — accounts role only
-- ============================================================

-- confirm_invoice (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.confirm_invoice(UUID);
CREATE OR REPLACE FUNCTION public.confirm_invoice(
  p_sale_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_available INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can confirm invoices';
  END IF;

  SELECT * INTO v_sale FROM public.sales_entries WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  IF v_sale.status != 'draft' THEN RAISE EXCEPTION 'Invoice is not in draft status'; END IF;

  SELECT COALESCE(SUM(a.quantity), 0) INTO v_available
  FROM public.approved_stock a
  WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;

  IF v_available < v_sale.quantity THEN
    RAISE EXCEPTION 'Insufficient approved stock. Available: %, Required: %', v_available, v_sale.quantity;
  END IF;

  UPDATE public.sales_entries SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = auth.uid() WHERE id = p_sale_id;

  UPDATE public.approved_stock SET quantity = quantity - v_sale.quantity
  WHERE finished_goods_id = v_sale.finished_goods_id AND branch_id = v_sale.branch_id;

  INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, reference_type, notes, created_by)
  SELECT v_sale.branch_id, v_sale.product_id, 'INVOICE_DEDUCTION', -v_sale.quantity,
    a.quantity + v_sale.quantity, a.quantity, p_sale_id, 'sale', 'Invoice confirmed: ' || v_sale.batch_number, auth.uid()
  FROM public.approved_stock a WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;

  IF v_sale.finished_goods_id IS NOT NULL THEN
    UPDATE public.finished_goods SET quantity = quantity - v_sale.quantity WHERE id = v_sale.finished_goods_id;
  END IF;

  PERFORM public.create_notification(
    v_sale.branch_id, 'invoice_confirmed', 'Invoice Confirmed',
    'Invoice for ' || v_sale.quantity || ' units confirmed', p_sale_id, 'manager', 'SUCCESS', 'billing'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_CONFIRMED', 'Invoice Confirmed', jsonb_build_object('entity_type','sales_entries','entity_id',p_sale_id,'quantity',v_sale.quantity,'batch',v_sale.batch_number));

  IF NOT EXISTS (SELECT 1 FROM public.zoho_sync_queue WHERE sale_id = p_sale_id) THEN
    PERFORM public.create_zoho_sync_task(p_sale_id);
  END IF;
END;
$$;

-- cancel_invoice
DROP FUNCTION IF EXISTS public.cancel_invoice(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.cancel_invoice(
  p_sale_id UUID,
  p_cancel_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can cancel invoices';
  END IF;

  SELECT * INTO v_sale FROM public.sales_entries WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  IF v_sale.status = 'cancelled' THEN RAISE EXCEPTION 'Invoice already cancelled'; END IF;

  UPDATE public.sales_entries SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = p_cancel_reason WHERE id = p_sale_id;

  IF v_sale.status = 'confirmed' AND v_sale.finished_goods_id IS NOT NULL THEN
    UPDATE public.approved_stock SET quantity = quantity + v_sale.quantity
    WHERE finished_goods_id = v_sale.finished_goods_id AND branch_id = v_sale.branch_id;

    UPDATE public.finished_goods SET quantity = quantity + v_sale.quantity WHERE id = v_sale.finished_goods_id;

    INSERT INTO public.inventory_logs (branch_id, product_id, change_type, quantity_change, previous_stock, new_stock, reference_id, reference_type, notes, created_by)
    SELECT v_sale.branch_id, v_sale.product_id, 'INVOICE_CANCELLATION', v_sale.quantity,
      a.quantity - v_sale.quantity, a.quantity, p_sale_id, 'sale', 'Invoice cancelled: ' || COALESCE(p_cancel_reason,''), auth.uid()
    FROM public.approved_stock a WHERE a.finished_goods_id = v_sale.finished_goods_id AND a.branch_id = v_sale.branch_id;
  END IF;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_CANCELLED', 'Invoice Cancelled', jsonb_build_object('entity_type','sales_entries','entity_id',p_sale_id,'reason',p_cancel_reason,'was_status',v_sale.status));
END;
$$;

-- record_sale_approved
CREATE OR REPLACE FUNCTION public.record_sale_approved(
  p_branch_id UUID,
  p_product_id UUID,
  p_finished_goods_id UUID,
  p_quantity INT,
  p_batch_number TEXT DEFAULT NULL,
  p_unit_price NUMERIC DEFAULT 0,
  p_tax_rate NUMERIC DEFAULT 0,
  p_customer_name TEXT DEFAULT NULL,
  p_reference_no TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_id UUID;
  v_subtotal NUMERIC;
  v_total NUMERIC;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can create invoices';
  END IF;

  v_subtotal := p_quantity * p_unit_price;
  v_total := v_subtotal + (v_subtotal * p_tax_rate / 100);

  INSERT INTO public.sales_entries (branch_id, product_id, finished_goods_id, quantity, batch_number, unit_price, tax_rate, subtotal, total_amount, customer_name, reference_no, status, created_by)
  VALUES (p_branch_id, p_product_id, p_finished_goods_id, p_quantity, p_batch_number, p_unit_price, p_tax_rate, v_subtotal, v_total, p_customer_name, p_reference_no, 'draft', auth.uid())
  RETURNING id INTO v_sale_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (p_branch_id, auth.uid(), 'INVOICE_CREATED', 'Invoice Created', jsonb_build_object('entity_type','sales_entries','entity_id',v_sale_id,'quantity',p_quantity,'total',v_total,'batch',p_batch_number));

  RETURN v_sale_id;
END;
$$;

-- ============================================================
-- 3. Production functions — user/production role
-- ============================================================

-- issue_production_materials
CREATE OR REPLACE FUNCTION public.issue_production_materials(
  p_production_order_id UUID,
  p_materials JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_mat JSONB;
  v_rm_id UUID;
  v_qty NUMERIC;
  v_prev_stock NUMERIC;
  v_new_stock NUMERIC;
  v_total_issued NUMERIC;
BEGIN
  IF public.get_current_user_role() NOT IN ('user', 'manager') THEN
    RAISE EXCEPTION 'Only production or manager role can issue materials';
  END IF;

  SELECT * INTO v_po FROM public.production_orders WHERE id = p_production_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production order not found'; END IF;
  IF v_po.material_status = 'fully_issued' THEN RAISE EXCEPTION 'Materials already fully issued'; END IF;

  FOR v_mat IN SELECT * FROM jsonb_array_elements(p_materials)
  LOOP
    v_rm_id := (v_mat->>'raw_material_id')::UUID;
    v_qty := (v_mat->>'quantity')::NUMERIC;

    SELECT quantity INTO v_prev_stock FROM public.raw_material_stock
    WHERE raw_material_id = v_rm_id AND branch_id = v_po.branch_id FOR UPDATE;

    IF v_prev_stock IS NULL OR v_prev_stock < v_qty THEN
      RAISE EXCEPTION 'Insufficient stock for raw material %', v_rm_id;
    END IF;

    v_new_stock := v_prev_stock - v_qty;

    UPDATE public.raw_material_stock SET quantity = v_new_stock, updated_at = NOW()
    WHERE raw_material_id = v_rm_id AND branch_id = v_po.branch_id;

    INSERT INTO public.material_consumption (branch_id, production_order_id, raw_material_id, quantity, previous_stock, new_stock, consumed_by)
    VALUES (v_po.branch_id, p_production_order_id, v_rm_id, v_qty, v_prev_stock, v_new_stock, auth.uid());

    INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, reference_id, reference_type, notes, created_by)
    VALUES (v_po.branch_id, v_rm_id, 'PRODUCTION_CONSUMPTION', -v_qty, v_prev_stock, v_new_stock, p_production_order_id, 'production_order', 'Material issued for PO', auth.uid());
  END LOOP;

  SELECT COALESCE(SUM(quantity), 0) INTO v_total_issued FROM public.material_consumption WHERE production_order_id = p_production_order_id;

  UPDATE public.production_orders SET material_status = 'fully_issued' WHERE id = p_production_order_id;

  PERFORM public.create_notification(
    v_po.branch_id, 'material_issued', 'Materials Issued',
    'Materials issued for production order', p_production_order_id, 'quality', 'INFO', 'production'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_po.branch_id, auth.uid(), 'MATERIAL_ISSUED', 'Materials Issued', jsonb_build_object('entity_type','production_orders','entity_id',p_production_order_id,'materials_count',jsonb_array_length(p_materials)));
END;
$$;

-- start_production (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.start_production(UUID);
CREATE OR REPLACE FUNCTION public.start_production(
  p_production_order_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.get_current_user_role() NOT IN ('user', 'manager') THEN
    RAISE EXCEPTION 'Only production or manager role can start production';
  END IF;

  UPDATE public.production_orders
  SET production_status = 'in_production', production_started_at = NOW()
  WHERE id = p_production_order_id AND production_status = 'planned';

  IF NOT FOUND THEN RAISE EXCEPTION 'Production order not found or not in planned status'; END IF;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES ((SELECT branch_id FROM public.production_orders WHERE id = p_production_order_id),
    auth.uid(), 'PRODUCTION_STARTED', 'Production Started', jsonb_build_object('entity_type','production_orders','entity_id',p_production_order_id));
END;
$$;

-- complete_production_order (drop first: JSONB → UUID)
DROP FUNCTION IF EXISTS public.complete_production_order(UUID, INT, TEXT);
CREATE OR REPLACE FUNCTION public.complete_production_order(
  p_production_order_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_fg_id UUID;
  v_batch TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('user', 'manager') THEN
    RAISE EXCEPTION 'Only production or manager role can complete production';
  END IF;

  SELECT * INTO v_po FROM public.production_orders WHERE id = p_production_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production order not found'; END IF;
  IF p_quantity <= 0 THEN RAISE EXCEPTION 'Quantity must be positive'; END IF;

  v_batch := public.generate_batch_number();

  INSERT INTO public.finished_goods (branch_id, production_order_id, product_id, sub_product_id, quantity, qa_status, notes, produced_by, batch_number)
  VALUES (v_po.branch_id, p_production_order_id, v_po.product_id, v_po.sub_product_id, p_quantity, 'pending', p_notes, auth.uid(), v_batch)
  RETURNING id INTO v_fg_id;

  UPDATE public.production_orders SET production_status = 'completed' WHERE id = p_production_order_id;

  PERFORM public.create_notification(
    v_po.branch_id, 'production_completed', 'Production Completed',
    'Production order completed — ' || p_quantity || ' units ready for QA', v_fg_id, 'quality', 'INFO', 'production'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_po.branch_id, auth.uid(), 'PRODUCTION_COMPLETED', 'Production Completed', jsonb_build_object('entity_type','production_orders','entity_id',p_production_order_id,'quantity',p_quantity,'batch',v_batch,'fg_id',v_fg_id));

  RETURN v_fg_id;
END;
$$;

-- cancel_material_issue (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.cancel_material_issue(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.cancel_material_issue(
  p_consumption_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mc RECORD;
  v_new_stock NUMERIC;
BEGIN
  IF public.get_current_user_role() NOT IN ('user', 'manager') THEN
    RAISE EXCEPTION 'Only production or manager role can cancel material issue';
  END IF;

  SELECT * INTO v_mc FROM public.material_consumption WHERE id = p_consumption_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Material consumption record not found'; END IF;

  UPDATE public.raw_material_stock SET quantity = quantity + v_mc.quantity, updated_at = NOW()
  WHERE raw_material_id = v_mc.raw_material_id AND branch_id = v_mc.branch_id;

  SELECT quantity INTO v_new_stock FROM public.raw_material_stock
  WHERE raw_material_id = v_mc.raw_material_id AND branch_id = v_mc.branch_id;

  INSERT INTO public.inventory_logs (branch_id, raw_material_id, change_type, quantity_change, previous_stock, new_stock, reference_id, reference_type, notes, created_by)
  VALUES (v_mc.branch_id, v_mc.raw_material_id, 'MATERIAL_ISSUE_REVERSAL', v_mc.quantity, v_new_stock - v_mc.quantity, v_new_stock, v_mc.production_order_id, 'material_consumption', p_reason, auth.uid());

  DELETE FROM public.material_consumption WHERE id = p_consumption_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_mc.branch_id, auth.uid(), 'MATERIAL_ISSUE_CANCELLED', 'Material Issue Cancelled', jsonb_build_object('entity_type','material_consumption','entity_id',p_consumption_id,'reason',p_reason,'quantity_restored',v_mc.quantity));
END;
$$;

-- ============================================================
-- 4. Goods Receipt / Purchase functions — purchase role
-- ============================================================

-- confirm_receipt (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.confirm_receipt(UUID);
CREATE OR REPLACE FUNCTION public.confirm_receipt(
  p_receipt_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt RECORD;
  v_stock_before INT;
  v_stock_after INT;
  v_po RECORD;
  v_new_po_received INT;
  v_pr RECORD;
  v_new_pr_received INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can confirm receipts';
  END IF;

  SELECT * INTO v_receipt FROM public.raw_material_receipts WHERE id = p_receipt_id AND status = 'draft' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Receipt not found or not in draft status (id: %)', p_receipt_id; END IF;

  SELECT COALESCE(quantity, 0) INTO v_stock_before
  FROM public.raw_material_stock
  WHERE raw_material_id = v_receipt.raw_material_id AND branch_id = v_receipt.branch_id;

  v_stock_after := COALESCE(v_stock_before, 0) + v_receipt.quantity_received;

  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_receipt.raw_material_id, v_receipt.branch_id, v_receipt.quantity_received)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET quantity = public.raw_material_stock.quantity + v_receipt.quantity_received;

  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_receipt.branch_id, v_receipt.raw_material_id, v_receipt.quantity_received)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET quantity = public.raw_inventory.quantity + v_receipt.quantity_received;

  INSERT INTO public.inventory_logs (raw_material_id, change_type, quantity_change, previous_stock, new_stock, reference_id, branch_id, created_by)
  VALUES (v_receipt.raw_material_id, 'PURCHASE_RECEIPT', v_receipt.quantity_received, COALESCE(v_stock_before, 0), v_stock_after, p_receipt_id::TEXT, v_receipt.branch_id, auth.uid());

  UPDATE public.raw_material_receipts SET status = 'confirmed' WHERE id = p_receipt_id;

  IF v_receipt.purchase_order_id IS NOT NULL THEN
    SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_receipt.purchase_order_id FOR UPDATE;
    IF FOUND THEN
      v_new_po_received := v_po.received_qty + v_receipt.quantity_received;
      UPDATE public.purchase_orders SET received_qty = v_new_po_received,
        status = CASE WHEN v_new_po_received >= v_po.quantity THEN 'fully_received' ELSE 'partially_received' END,
        updated_at = NOW()
      WHERE id = v_receipt.purchase_order_id;

      SELECT * INTO v_pr FROM public.purchase_requests WHERE id = v_po.purchase_request_id;
      IF FOUND THEN
        v_new_pr_received := (
          SELECT COALESCE(SUM(received_qty), 0) FROM public.purchase_orders WHERE purchase_request_id = v_po.purchase_request_id
        );
        v_new_pr_received := v_new_pr_received + (
          SELECT COALESCE(SUM(quantity_received), 0) FROM public.raw_material_receipts
          WHERE purchase_request_id = v_po.purchase_request_id AND purchase_order_id IS NULL AND status = 'confirmed'
        );
        UPDATE public.purchase_requests SET received_qty = v_new_pr_received,
          status = CASE WHEN v_new_pr_received >= v_pr.quantity THEN 'received' ELSE 'purchased' END,
          received_at = CASE WHEN v_new_pr_received >= v_pr.quantity THEN NOW() ELSE received_at END,
          updated_at = NOW()
        WHERE id = v_po.purchase_request_id;
      END IF;
    END IF;
  ELSE
    SELECT * INTO v_pr FROM public.purchase_requests WHERE id = v_receipt.purchase_request_id FOR UPDATE;
    IF FOUND THEN
      v_new_pr_received := COALESCE(v_pr.received_qty, 0) + v_receipt.quantity_received;
      UPDATE public.purchase_requests SET received_qty = v_new_pr_received,
        status = CASE WHEN v_new_pr_received >= v_pr.quantity THEN 'received' ELSE 'purchased' END,
        received_at = CASE WHEN v_new_pr_received >= v_pr.quantity THEN NOW() ELSE received_at END,
        updated_at = NOW()
      WHERE id = v_receipt.purchase_request_id;
    END IF;
  END IF;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_receipt.branch_id, auth.uid(), 'RECEIPT_CONFIRMED', 'Receipt Confirmed', jsonb_build_object('entity_type','raw_material_receipts','entity_id',p_receipt_id,'quantity',v_receipt.quantity_received,'new_stock',v_stock_after));
END;
$$;

-- receive_purchase_goods (drop first: different params from process16 version)
DROP FUNCTION IF EXISTS public.receive_purchase_goods(UUID, UUID, NUMERIC, TEXT);
CREATE OR REPLACE FUNCTION public.receive_purchase_goods(
  p_request_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request RECORD;
  v_remaining INT;
  v_receipt_id UUID;
  v_receipt_number TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can receive purchase goods';
  END IF;

  SELECT * INTO v_request
  FROM public.purchase_requests
  WHERE id = p_request_id
    AND status IN ('approved', 'purchased', 'received')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not in a receivable status';
  END IF;

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than 0';
  END IF;

  v_remaining := v_request.quantity - COALESCE(v_request.received_qty, 0);
  IF v_remaining <= 0 THEN
    RAISE EXCEPTION 'This purchase request has already been fully received';
  END IF;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Cannot receive % — only % remaining', p_quantity, v_remaining;
  END IF;

  v_receipt_number := public.generate_receipt_number();

  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id,
    quantity_received, received_by, notes,
    status, receipt_number
  ) VALUES (
    v_request.branch_id, p_request_id, v_request.raw_material_id,
    p_quantity, auth.uid(), p_notes,
    'draft', v_receipt_number
  ) RETURNING id INTO v_receipt_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_request.branch_id, auth.uid(), 'GOODS_RECEIVED_DRAFT', 'Goods Received Draft', jsonb_build_object('entity_type','raw_material_receipts','entity_id',v_receipt_id,'request_id',p_request_id,'receipt_number',v_receipt_number,'quantity',p_quantity));

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_number', v_receipt_number,
    'request_id', p_request_id,
    'quantity_requested', p_quantity,
    'remaining', v_remaining,
    'status', 'draft',
    'message', 'Receipt created as draft. Confirm to update stock.'
  );
END;
$$;

-- receive_po_goods (drop first: different params from process16 version)
DROP FUNCTION IF EXISTS public.receive_po_goods(UUID, UUID, NUMERIC, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.receive_po_goods(
  p_po_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_remaining INT;
  v_receipt_id UUID;
  v_receipt_number TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can receive PO goods';
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
    AND status IN ('confirmed', 'partially_received')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found, not confirmed, or already fully received/cancelled (id: %)', p_po_id;
  END IF;

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than 0';
  END IF;

  v_remaining := v_po.quantity - v_po.received_qty;
  IF v_remaining <= 0 THEN
    RAISE EXCEPTION 'This purchase order has already been fully received';
  END IF;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Cannot receive % — only % remaining', p_quantity, v_remaining;
  END IF;

  v_receipt_number := public.generate_receipt_number();

  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id,
    quantity_received, received_by, notes, purchase_order_id,
    status, receipt_number
  ) VALUES (
    v_po.branch_id, v_po.purchase_request_id, v_po.raw_material_id,
    p_quantity, auth.uid(), p_notes, p_po_id,
    'draft', v_receipt_number
  ) RETURNING id INTO v_receipt_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_po.branch_id, auth.uid(), 'GOODS_RECEIVED_DRAFT', 'Goods Received Draft', jsonb_build_object('entity_type','raw_material_receipts','entity_id',v_receipt_id,'po_id',p_po_id,'receipt_number',v_receipt_number,'quantity',p_quantity));

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_number', v_receipt_number,
    'po_id', p_po_id,
    'quantity_requested', p_quantity,
    'po_remaining', v_remaining,
    'status', 'draft',
    'message', 'Receipt created as draft. Confirm to update stock.'
  );
END;
$$;

-- create_purchase_order (drop first: different params/return from process15 version)
DROP FUNCTION IF EXISTS public.create_purchase_order(UUID, UUID, NUMERIC, NUMERIC, TEXT);
CREATE OR REPLACE FUNCTION public.create_purchase_order(
  p_purchase_request_id UUID,
  p_supplier_id UUID,
  p_quantity INT,
  p_unit_price NUMERIC DEFAULT 0,
  p_tax_percent NUMERIC DEFAULT 0,
  p_expected_delivery_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pr RECORD;
  v_po_id UUID;
  v_po_number TEXT;
  v_total NUMERIC;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can create purchase orders';
  END IF;

  SELECT * INTO v_pr
  FROM public.purchase_requests
  WHERE id = p_purchase_request_id
    AND status = 'approved'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not approved (id: %)', p_purchase_request_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers WHERE id = p_supplier_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Supplier not found or inactive (id: %)', p_supplier_id;
  END IF;

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Order quantity must be greater than 0';
  END IF;

  IF p_quantity > (v_pr.quantity - COALESCE(v_pr.received_qty, 0)) THEN
    RAISE EXCEPTION 'Order quantity (%) exceeds remaining (%)', p_quantity, v_pr.quantity - COALESCE(v_pr.received_qty, 0);
  END IF;

  v_po_number := public.generate_po_number();
  v_total := p_quantity * p_unit_price * (1 + p_tax_percent / 100);

  INSERT INTO public.purchase_orders (
    po_number, branch_id, supplier_id, purchase_request_id,
    raw_material_id, quantity, unit, unit_price, tax_percent,
    total_amount, expected_delivery_date, notes, created_by
  ) VALUES (
    v_po_number, v_pr.branch_id, p_supplier_id, p_purchase_request_id,
    v_pr.raw_material_id, p_quantity, v_pr.unit, p_unit_price, p_tax_percent,
    v_total, p_expected_delivery_date, p_notes, auth.uid()
  ) RETURNING id INTO v_po_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_pr.branch_id, auth.uid(), 'PURCHASE_ORDER_CREATED', 'Purchase Order Created', jsonb_build_object('entity_type','purchase_orders','entity_id',v_po_id,'purchase_request_id',p_purchase_request_id,'supplier_id',p_supplier_id,'quantity',p_quantity,'po_number',v_po_number));

  RETURN jsonb_build_object(
    'success', true,
    'po_id', v_po_id,
    'po_number', v_po_number,
    'supplier_id', p_supplier_id,
    'quantity', p_quantity,
    'total_amount', v_total
  );
END;
$$;

-- update_po_status (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.update_po_status(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.update_po_status(
  p_po_id UUID,
  p_new_status TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can update PO status';
  END IF;

  UPDATE public.purchase_orders SET status = p_new_status WHERE id = p_po_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;
END;
$$;

-- ============================================================
-- 5. Manager functions — manager role only
-- ============================================================

-- review_manager_exception (already has role check, but let's ensure it)
-- review_rejected_stock (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.review_rejected_stock(UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.review_rejected_stock(
  p_rejected_stock_id UUID,
  p_decision TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rs RECORD;
BEGIN
  IF public.get_current_user_role() NOT IN ('manager') THEN
    RAISE EXCEPTION 'Only managers can review rejected stock';
  END IF;

  SELECT * INTO v_rs FROM public.rejected_stock WHERE id = p_rejected_stock_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rejected stock not found'; END IF;
  IF v_rs.status != 'pending' THEN RAISE EXCEPTION 'Already reviewed'; END IF;
  IF p_decision NOT IN ('disposed','reworked','released') THEN RAISE EXCEPTION 'Invalid decision'; END IF;

  UPDATE public.rejected_stock SET status = p_decision, manager_decision = p_decision, manager_notes = p_notes, reviewed_by = auth.uid(), reviewed_at = NOW() WHERE id = p_rejected_stock_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_rs.branch_id, auth.uid(), 'REJECTED_STOCK_REVIEWED', 'Rejected Stock Reviewed', jsonb_build_object('entity_type','rejected_stock','entity_id',p_rejected_stock_id,'decision',p_decision,'notes',p_notes));
END;
$$;

-- ============================================================
-- 6. Customer functions — accounts/manager role
-- ============================================================

-- create_customer_requirement
CREATE OR REPLACE FUNCTION public.create_customer_requirement(
  p_branch_id UUID,
  p_customer_id UUID,
  p_product_id UUID,
  p_required_qty INT,
  p_requirement_month INT,
  p_requirement_year INT,
  p_approved_stock_snapshot INT DEFAULT 0,
  p_sub_product_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_production_required INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can create customer requirements';
  END IF;

  v_production_required := GREATEST(0, p_required_qty - p_approved_stock_snapshot);

  INSERT INTO public.customer_requirements (branch_id, customer_id, product_id, sub_product_id, required_qty, requirement_month, requirement_year, production_required, approved_stock_snapshot, created_by)
  VALUES (p_branch_id, p_customer_id, p_product_id, p_sub_product_id, p_required_qty, p_requirement_month, p_requirement_year, v_production_required, p_approved_stock_snapshot, auth.uid())
  RETURNING id INTO v_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (p_branch_id, auth.uid(), 'CUSTOMER_REQUIREMENT_CREATED', 'Customer Requirement Created', jsonb_build_object('entity_type','customer_requirements','entity_id',v_id,'customer_id',p_customer_id,'required_qty',p_required_qty,'production_required',v_production_required));

  RETURN v_id;
END;
$$;

-- create_customer_fulfillment
CREATE OR REPLACE FUNCTION public.create_customer_fulfillment(
  p_requirement_id UUID,
  p_product_id UUID,
  p_finished_goods_id UUID,
  p_quantity INT,
  p_notes TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req RECORD;
  v_id UUID;
  v_available INT;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can create fulfillments';
  END IF;

  SELECT * INTO v_req FROM public.customer_requirements WHERE id = p_requirement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found'; END IF;

  SELECT COALESCE(SUM(quantity), 0) INTO v_available
  FROM public.approved_stock WHERE finished_goods_id = p_finished_goods_id;

  IF v_available < p_quantity THEN
    RAISE EXCEPTION 'Insufficient approved stock';
  END IF;

  INSERT INTO public.customer_fulfillments (requirement_id, branch_id, customer_id, product_id, finished_goods_id, fulfilled_qty, notes, fulfilled_by)
  VALUES (p_requirement_id, v_req.branch_id, v_req.customer_id, p_product_id, p_finished_goods_id, p_quantity, p_notes, auth.uid())
  RETURNING id INTO v_id;

  UPDATE public.approved_stock SET quantity = quantity - p_quantity WHERE finished_goods_id = p_finished_goods_id;

  UPDATE public.customer_requirements SET fulfilled_qty = fulfilled_qty + p_quantity, remaining_qty = GREATEST(0, required_qty - fulfilled_qty - p_quantity),
    status = CASE WHEN fulfilled_qty + p_quantity >= required_qty THEN 'fulfilled' ELSE 'partially_fulfilled' END
    WHERE id = p_requirement_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_req.branch_id, auth.uid(), 'FULFILLMENT_CREATED', 'Fulfillment Created', jsonb_build_object('entity_type','customer_fulfillments','entity_id',v_id,'requirement_id',p_requirement_id,'quantity',p_quantity));

  RETURN v_id;
END;
$$;

-- confirm_customer_fulfillment (drop first: JSONB → VOID)
DROP FUNCTION IF EXISTS public.confirm_customer_fulfillment(UUID);
CREATE OR REPLACE FUNCTION public.confirm_customer_fulfillment(
  p_fulfillment_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ful RECORD;
BEGIN
  IF public.get_current_user_role() NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager role can confirm fulfillments';
  END IF;

  SELECT * INTO v_ful FROM public.customer_fulfillments WHERE id = p_fulfillment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fulfillment not found'; END IF;
  IF v_ful.status = 'confirmed' THEN RAISE EXCEPTION 'Already confirmed'; END IF;

  UPDATE public.customer_fulfillments SET status = 'confirmed', confirmed_at = NOW(), confirmed_by = auth.uid() WHERE id = p_fulfillment_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, metadata)
  VALUES (v_ful.branch_id, auth.uid(), 'FULFILLMENT_CONFIRMED', 'Fulfillment Confirmed', jsonb_build_object('entity_type','customer_fulfillments','entity_id',p_fulfillment_id));
END;
$$;

-- ============================================================
-- Done
-- ============================================================
