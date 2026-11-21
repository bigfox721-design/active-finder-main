-- Process 27: Zoho Books Inbound Webhook — Automatic Stock Deduction
-- Receives Zoho Books invoice webhooks, reduces finished-product stock atomically.

-- ============================================================
-- 1. Webhook log table — idempotency + audit trail
-- ============================================================
CREATE TABLE IF NOT EXISTS public.zoho_webhook_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  zoho_invoice_id TEXT NOT NULL,
  zoho_invoice_number TEXT,
  event_type TEXT NOT NULL DEFAULT 'invoice.created',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','synced','failed','needs_attention','reversed','reversal_failed')),
  products_processed INT NOT NULL DEFAULT 0,
  total_quantity_deducted INT NOT NULL DEFAULT 0,
  error_message TEXT,
  retry_count INT NOT NULL DEFAULT 0,
  invoice_date TEXT,
  customer_name TEXT,
  invoice_total NUMERIC(12,2) DEFAULT 0,
  raw_payload JSONB,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_zoho_webhook_log_invoice_id
  ON public.zoho_webhook_log(zoho_invoice_id);

CREATE INDEX IF NOT EXISTS idx_zoho_webhook_log_status
  ON public.zoho_webhook_log(status);

-- ============================================================
-- 2. Process Zoho Invoice — atomic stock deduction RPC
-- ============================================================
CREATE OR REPLACE FUNCTION public.process_zoho_invoice(
  p_zoho_invoice_id TEXT,
  p_zoho_invoice_number TEXT DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_invoice_date TEXT DEFAULT NULL,
  p_customer_name TEXT DEFAULT NULL,
  p_invoice_total NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log_id UUID;
  v_item JSONB;
  v_zoho_item_id TEXT;
  v_quantity INT;
  v_product RECORD;
  v_prev_stock INT;
  v_new_stock INT;
  v_products_processed INT := 0;
  v_total_deducted INT := 0;
  v_errors JSONB := '[]'::jsonb;
  v_needs_attention BOOLEAN := FALSE;
  v_branch_id UUID;
BEGIN
  -- Idempotency: check if already processed
  SELECT id INTO v_log_id FROM public.zoho_webhook_log
  WHERE zoho_invoice_id = p_zoho_invoice_id AND status = 'synced';

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'already_processed',
      'message', 'Invoice ' || p_zoho_invoice_id || ' already processed',
      'log_id', v_log_id
    );
  END IF;

  -- Create or update webhook log
  INSERT INTO public.zoho_webhook_log (zoho_invoice_id, zoho_invoice_number, event_type, status, invoice_date, customer_name, invoice_total, raw_payload)
  VALUES (p_zoho_invoice_id, COALESCE(p_zoho_invoice_number, p_zoho_invoice_id), 'invoice.created', 'processing', p_invoice_date, p_customer_name, p_invoice_total, jsonb_build_object('items', p_items))
  ON CONFLICT (zoho_invoice_id) DO UPDATE SET
    status = 'processing',
    zoho_invoice_number = COALESCE(EXCLUDED.zoho_invoice_number, zoho_webhook_log.zoho_invoice_number),
    raw_payload = EXCLUDED.raw_payload,
    updated_at = NOW()
  RETURNING id INTO v_log_id;

  -- Get default branch (first branch)
  SELECT id INTO v_branch_id FROM public.branches LIMIT 1;
  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'No branch found';
  END IF;

  -- Process each line item
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_zoho_item_id := v_item->>'zoho_item_id';
    v_quantity := (v_item->>'quantity')::INT;

    IF v_zoho_item_id IS NULL OR v_quantity IS NULL OR v_quantity <= 0 THEN
      v_errors := v_errors || jsonb_build_object(
        'zoho_item_id', v_zoho_item_id,
        'error', 'Invalid item data'
      );
      CONTINUE;
    END IF;

    -- Find matching product
    SELECT p.id, p.name, p.code, p.branch_id INTO v_product
    FROM public.products p
    WHERE p.zoho_item_id = v_zoho_item_id AND p.active = TRUE;

    IF NOT FOUND THEN
      v_errors := v_errors || jsonb_build_object(
        'zoho_item_id', v_zoho_item_id,
        'error', 'No matching product found for zoho_item_id'
      );
      v_needs_attention := TRUE;
      CONTINUE;
    END IF;

    -- Use product's branch or default
    v_branch_id := COALESCE(v_product.branch_id, v_branch_id);

    -- Get current approved stock for this product
    SELECT COALESCE(SUM(a.quantity), 0) INTO v_prev_stock
    FROM public.approved_stock a
    WHERE a.product_id = v_product.id AND a.branch_id = v_branch_id;

    -- Check sufficient stock
    IF v_prev_stock < v_quantity THEN
      v_errors := v_errors || jsonb_build_object(
        'product_id', v_product.id,
        'product_name', v_product.name,
        'zoho_item_id', v_zoho_item_id,
        'error', 'Insufficient stock. Available: ' || v_prev_stock || ', Required: ' || v_quantity
      );
      v_needs_attention := TRUE;
      CONTINUE;
    END IF;

    -- Deduct from approved_stock using FIFO (oldest first)
    WITH deducted AS (
      UPDATE public.approved_stock a
      SET quantity = a.quantity - LEAST(a.quantity, v_quantity)
      WHERE a.id IN (
        SELECT a2.id FROM public.approved_stock a2
        WHERE a2.product_id = v_product.id AND a2.branch_id = v_branch_id AND a2.quantity > 0
        ORDER BY a2.approved_at ASC
        FOR UPDATE SKIP LOCKED
      )
      AND a.quantity > 0
      RETURNING a.id, a.quantity + LEAST(a.quantity, v_quantity) AS deducted_qty
    )
    SELECT COALESCE(SUM(deducted_qty), 0) INTO v_total_deducted FROM deducted;

    -- If FIFO didn't cover it, try remaining batches
    IF v_total_deducted < v_quantity THEN
      WITH remaining AS (
        UPDATE public.approved_stock a
        SET quantity = a.quantity - LEAST(a.quantity, v_quantity - v_total_deducted)
        WHERE a.product_id = v_product.id AND a.branch_id = v_branch_id AND a.quantity > 0
        AND NOT EXISTS (SELECT 1 FROM deducted d WHERE d.id = a.id)
        RETURNING LEAST(a.quantity, v_quantity - v_total_deducted) AS qty
      )
      SELECT v_total_deducted + COALESCE(SUM(qty), 0) INTO v_total_deducted FROM remaining;
    END IF;

    -- Remove zero-quantity approved_stock rows
    DELETE FROM public.approved_stock
    WHERE product_id = v_product.id AND branch_id = v_branch_id AND quantity <= 0;

    -- Calculate new stock
    v_new_stock := v_prev_stock - v_total_deducted;

    -- Create stock ledger entry
    INSERT INTO public.inventory_logs (
      branch_id, product_id, product_name, change_type, quantity_change,
      previous_stock, new_stock, reference_id, reference_type, notes, created_by
    ) VALUES (
      v_branch_id, v_product.id, v_product.name, 'ZOHO_INVOICE_SALE', -v_total_deducted,
      v_prev_stock, v_new_stock, p_zoho_invoice_id, 'zoho_invoice',
      'Zoho Invoice ' || COALESCE(p_zoho_invoice_number, p_zoho_invoice_id) || ' — ' || p_customer_name,
      auth.uid()
    );

    v_products_processed := v_products_processed + 1;
    v_total_deducted := v_total_deducted + v_total_deducted;
  END LOOP;

  -- Update webhook log
  UPDATE public.zoho_webhook_log
  SET status = CASE WHEN v_needs_attention THEN 'needs_attention' ELSE 'synced' END,
      products_processed = v_products_processed,
      total_quantity_deducted = (SELECT SUM((item->>'quantity')::INT) FROM jsonb_array_elements(p_items) item),
      error_message = CASE WHEN jsonb_array_length(v_errors) > 0 THEN v_errors::TEXT ELSE NULL END,
      processed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_log_id;

  -- Create notification
  PERFORM public.create_notification(
    v_branch_id, 'zoho_invoice_synced',
    'Zoho Invoice Processed',
    'Invoice ' || COALESCE(p_zoho_invoice_number, p_zoho_invoice_id) || ' — ' || v_products_processed || ' products deducted',
    v_log_id, 'manager',
    CASE WHEN v_needs_attention THEN 'WARNING' ELSE 'SUCCESS' END,
    'zoho'
  );

  -- Activity log
  INSERT INTO public.activity_logs (branch_id, user_id, action, entity_type, entity_id, details)
  VALUES (v_branch_id, auth.uid(), 'ZOHO_INVOICE_PROCESSED', 'zoho_webhook_log', v_log_id,
    jsonb_build_object('zoho_invoice_id', p_zoho_invoice_id, 'products', v_products_processed, 'errors', v_errors));

  RETURN jsonb_build_object(
    'status', CASE WHEN v_needs_attention THEN 'needs_attention' ELSE 'synced' END,
    'log_id', v_log_id,
    'products_processed', v_products_processed,
    'errors', v_errors
  );
END;
$$;

-- ============================================================
-- 3. Reverse Zoho Invoice — for cancellations
-- ============================================================
CREATE OR REPLACE FUNCTION public.reverse_zoho_invoice(
  p_zoho_invoice_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log RECORD;
  v_item JSONB;
  v_zoho_item_id TEXT;
  v_quantity INT;
  v_product RECORD;
  v_prev_stock INT;
  v_new_stock INT;
  v_reversed_count INT := 0;
  v_branch_id UUID;
BEGIN
  -- Find the original processed invoice
  SELECT * INTO v_log FROM public.zoho_webhook_log
  WHERE zoho_invoice_id = p_zoho_invoice_id AND status = 'synced';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'error', 'message', 'Invoice not found or not synced');
  END IF;

  -- Check if already reversed
  IF EXISTS (SELECT 1 FROM public.zoho_webhook_log WHERE zoho_invoice_id = p_zoho_invoice_id AND status = 'reversed') THEN
    RETURN jsonb_build_object('status', 'already_reversed', 'message', 'Invoice already reversed');
  END IF;

  -- Get default branch
  SELECT id INTO v_branch_id FROM public.branches LIMIT 1;

  -- Reverse each product from the original invoice
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_log.raw_payload->'items')
  LOOP
    v_zoho_item_id := v_item->>'zoho_item_id';
    v_quantity := (v_item->>'quantity')::INT;

    IF v_zoho_item_id IS NULL OR v_quantity IS NULL THEN CONTINUE; END IF;

    SELECT p.id, p.name, p.code, p.branch_id INTO v_product
    FROM public.products p WHERE p.zoho_item_id = v_zoho_item_id;

    IF NOT FOUND THEN CONTINUE; END IF;

    v_branch_id := COALESCE(v_product.branch_id, v_branch_id);

    -- Get current stock
    SELECT COALESCE(SUM(a.quantity), 0) INTO v_prev_stock
    FROM public.approved_stock a
    WHERE a.product_id = v_product.id AND a.branch_id = v_branch_id;

    -- Restore stock — insert a new approved_stock entry
    INSERT INTO public.approved_stock (branch_id, product_id, finished_goods_id, quantity, batch_number)
    VALUES (v_branch_id, v_product.id, NULL, v_quantity, 'REVERSAL-' || p_zoho_invoice_id)
    ON CONFLICT DO NOTHING;

    v_new_stock := v_prev_stock + v_quantity;

    -- Ledger entry
    INSERT INTO public.inventory_logs (
      branch_id, product_id, product_name, change_type, quantity_change,
      previous_stock, new_stock, reference_id, reference_type, notes, created_by
    ) VALUES (
      v_branch_id, v_product.id, v_product.name, 'ZOHO_INVOICE_REVERSAL', v_quantity,
      v_prev_stock, v_new_stock, p_zoho_invoice_id, 'zoho_invoice',
      'Reversal for Zoho Invoice ' || COALESCE(v_log.zoho_invoice_number, p_zoho_invoice_id),
      auth.uid()
    );

    v_reversed_count := v_reversed_count + 1;
  END LOOP;

  -- Mark as reversed
  UPDATE public.zoho_webhook_log SET status = 'reversed', updated_at = NOW()
  WHERE id = v_log.id;

  -- Notification
  PERFORM public.create_notification(
    v_branch_id, 'zoho_invoice_reversed',
    'Zoho Invoice Reversed',
    'Invoice ' || COALESCE(v_log.zoho_invoice_number, p_zoho_invoice_id) || ' — ' || v_reversed_count || ' products restored',
    v_log.id, 'manager', 'WARNING', 'zoho'
  );

  INSERT INTO public.activity_logs (branch_id, user_id, action, entity_type, entity_id, details)
  VALUES (v_branch_id, auth.uid(), 'ZOHO_INVOICE_REVERSED', 'zoho_webhook_log', v_log.id,
    jsonb_build_object('zoho_invoice_id', p_zoho_invoice_id, 'products_reversed', v_reversed_count));

  RETURN jsonb_build_object('status', 'reversed', 'products_reversed', v_reversed_count);
END;
$$;

-- ============================================================
-- 4. Retry failed webhook processing
-- ============================================================
CREATE OR REPLACE FUNCTION public.retry_zoho_webhook(
  p_log_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log RECORD;
BEGIN
  SELECT * INTO v_log FROM public.zoho_webhook_log WHERE id = p_log_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Log not found'); END IF;
  IF v_log.status NOT IN ('failed', 'needs_attention') THEN
    RETURN jsonb_build_object('status', 'error', 'message', 'Can only retry failed or needs_attention records');
  END IF;

  UPDATE public.zoho_webhook_log SET status = 'pending', retry_count = retry_count + 1, updated_at = NOW() WHERE id = p_log_id;

  RETURN jsonb_build_object('status', 'queued', 'message', 'Webhook requeued for processing');
END;
$$;

-- ============================================================
-- 5. Add ZOHO_INVOICE_SALE to inventory_logs change_type check
-- ============================================================
DO $$
BEGIN
  ALTER TABLE public.inventory_logs DROP CONSTRAINT IF EXISTS inventory_logs_change_type_check;
  ALTER TABLE public.inventory_logs ADD CONSTRAINT inventory_logs_change_type_check
    CHECK (change_type IN (
      'sale','production','manual','transfer','PRODUCTION_ADD','PRODUCTION_REDUCE',
      'RETURN','ADJUSTMENT','QC_PASS','QC_REJECT','SALES_INVOICE','SALES_INVOICE_REVERSAL',
      'PURCHASE_RECEIPT','PRODUCTION_CONSUMPTION','MATERIAL_ISSUE_REVERSAL',
      'INVOICE_DEDUCTION','INVOICE_CANCELLATION',
      'ZOHO_INVOICE_SALE','ZOHO_INVOICE_REVERSAL'
    ));
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

-- ============================================================
-- Done
-- ============================================================
