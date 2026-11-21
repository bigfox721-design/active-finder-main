-- Process 23: Confirmed Invoice to Zoho Books Synchronization
-- Sync queue, attempt tracking, auto-sync on confirm, audit logs

-- ============================================================
-- 1. Create zoho_sync_queue table
-- ============================================================
CREATE TABLE IF NOT EXISTS public.zoho_sync_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales_entries(id) ON DELETE CASCADE,
  invoice_number TEXT,
  customer_name TEXT,
  product_name TEXT,
  quantity INT NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  zoho_invoice_id TEXT,
  zoho_invoice_number TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'syncing', 'synced', 'failed')),
  attempt_count INT NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sale_id)
);

CREATE INDEX IF NOT EXISTS idx_zoho_sync_queue_status ON public.zoho_sync_queue(status);
CREATE INDEX IF NOT EXISTS idx_zoho_sync_queue_sale ON public.zoho_sync_queue(sale_id);
CREATE INDEX IF NOT EXISTS idx_zoho_sync_queue_branch ON public.zoho_sync_queue(branch_id);

ALTER TABLE public.zoho_sync_queue ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all zoho_sync_queue" ON public.zoho_sync_queue;
CREATE POLICY "auth all zoho_sync_queue"
  ON public.zoho_sync_queue FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ============================================================
-- 2. RPC: Create sync task when invoice is confirmed
-- ============================================================
CREATE OR REPLACE FUNCTION public.create_zoho_sync_task(
  p_sale_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_product RECORD;
  v_customer_name TEXT;
  v_product_name TEXT;
BEGIN
  -- Load the confirmed sale
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status = 'confirmed'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or not confirmed (id: %)', p_sale_id;
  END IF;

  -- Check if sync task already exists
  IF EXISTS (SELECT 1 FROM public.zoho_sync_queue WHERE sale_id = p_sale_id) THEN
    SELECT status INTO v_sale.status FROM public.zoho_sync_queue WHERE sale_id = p_sale_id;
    IF v_sale.status = 'synced' THEN
      RETURN jsonb_build_object(
        'success', true,
        'message', 'Already synced',
        'status', 'synced'
      );
    END IF;
    -- Update existing pending/failed task
    UPDATE public.zoho_sync_queue
    SET status = 'pending',
        attempt_count = 0,
        last_error = NULL,
        updated_at = NOW()
    WHERE sale_id = p_sale_id
      AND status IN ('pending', 'failed');

    RETURN jsonb_build_object(
      'success', true,
      'message', 'Sync task requeued',
      'status', 'pending'
    );
  END IF;

  -- Load product
  SELECT name INTO v_product_name FROM public.products WHERE id = v_sale.product_id;

  -- Load customer name from sale or branch
  v_customer_name := v_sale.customer_name;
  IF v_customer_name IS NULL THEN
    SELECT name INTO v_customer_name FROM public.branches WHERE id = v_sale.branch_id;
  END IF;

  -- Create sync task
  INSERT INTO public.zoho_sync_queue (
    branch_id, sale_id, invoice_number, customer_name, product_name,
    quantity, unit_price, tax_rate, total_amount, status
  )
  VALUES (
    v_sale.branch_id, p_sale_id,
    COALESCE(v_sale.reference_no, 'INV-' || TO_CHAR(v_sale.created_at, 'YYYYMMDD') || '-' || LPAD((SELECT COUNT(*) + 1 FROM public.sales_entries WHERE branch_id = v_sale.branch_id)::TEXT, 4, '0')),
    v_customer_name,
    COALESCE(v_product_name, 'Product'),
    v_sale.quantity,
    v_sale.unit_price,
    v_sale.tax_rate,
    v_sale.total_amount,
    'pending'
  );

  -- Activity log
  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_sale.branch_id, auth.uid(), 'INVOICE_SYNC_QUEUED',
    'Invoice queued for Zoho sync — ' || v_sale.quantity || ' units',
    p_sale_id);

  -- Notify accounts
  INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
  VALUES (v_sale.branch_id, 'zoho_sync_pending', 'Zoho Sync Pending',
    'Invoice ' || COALESCE(v_sale.reference_no, 'N/A') || ' queued for Zoho Books synchronization.',
    p_sale_id, 'accounts');

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'pending',
    'message', 'Sync task created'
  );
END;
$$;

-- ============================================================
-- 3. RPC: Update sync status (called from application layer)
-- ============================================================
CREATE OR REPLACE FUNCTION public.update_zoho_sync_status(
  p_sale_id UUID,
  p_status TEXT,
  p_zoho_invoice_id TEXT DEFAULT NULL,
  p_zoho_invoice_number TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_task RECORD;
BEGIN
  SELECT * INTO v_task
  FROM public.zoho_sync_queue
  WHERE sale_id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sync task not found for sale (id: %)', p_sale_id;
  END IF;

  IF p_status = 'syncing' THEN
    UPDATE public.zoho_sync_queue
    SET status = 'syncing',
        attempt_count = attempt_count + 1,
        last_attempt_at = NOW(),
        updated_at = NOW()
    WHERE sale_id = p_sale_id;

  ELSIF p_status = 'synced' THEN
    UPDATE public.zoho_sync_queue
    SET status = 'synced',
        zoho_invoice_id = p_zoho_invoice_id,
        zoho_invoice_number = p_zoho_invoice_number,
        synced_at = NOW(),
        last_error = NULL,
        updated_at = NOW()
    WHERE sale_id = p_sale_id;

    -- Also update sales_entries
    UPDATE public.sales_entries
    SET zoho_invoice_id = p_zoho_invoice_id,
        zoho_sync_status = 'synced',
        zoho_synced_at = NOW(),
        zoho_sync_error = NULL
    WHERE id = p_sale_id;

    -- Activity log
    INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
    VALUES (v_task.branch_id, auth.uid(), 'INVOICE_SYNCED',
      'Invoice synced to Zoho Books — Zoho ID: ' || COALESCE(p_zoho_invoice_id, 'N/A'),
      p_sale_id);

  ELSIF p_status = 'failed' THEN
    UPDATE public.zoho_sync_queue
    SET status = 'failed',
        last_error = p_error_message,
        updated_at = NOW()
    WHERE sale_id = p_sale_id;

    -- Also update sales_entries
    UPDATE public.sales_entries
    SET zoho_sync_status = 'failed',
        zoho_sync_error = p_error_message
    WHERE id = p_sale_id;

    -- Activity log
    INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
    VALUES (v_task.branch_id, auth.uid(), 'INVOICE_SYNC_FAILED',
      'Zoho sync failed — ' || COALESCE(p_error_message, 'Unknown error'),
      p_sale_id);
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', p_status,
    'attempt_count', v_task.attempt_count + CASE WHEN p_status = 'syncing' THEN 1 ELSE 0 END
  );
END;
$$;

-- ============================================================
-- 4. RPC: Get sync queue with stats
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_zoho_sync_queue(
  p_branch_id UUID DEFAULT NULL,
  p_status TEXT DEFAULT NULL
)
RETURNS SETOF public.zoho_sync_queue
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT *
  FROM public.zoho_sync_queue
  WHERE (p_branch_id IS NULL OR branch_id = p_branch_id)
    AND (p_status IS NULL OR status = p_status)
  ORDER BY created_at DESC;
$$;

-- ============================================================
-- 5. View: Sync queue with product and invoice details
-- ============================================================
CREATE OR REPLACE VIEW public.zoho_sync_queue_view AS
SELECT
  sq.*,
  se.sale_date,
  se.created_at AS invoice_created_at,
  p.name AS product_full_name,
  b.name AS branch_name
FROM public.zoho_sync_queue sq
JOIN public.sales_entries se ON se.id = sq.sale_id
JOIN public.products p ON p.id = se.product_id
JOIN public.branches b ON b.id = sq.branch_id;

-- ============================================================
-- 6. Trigger: Auto-create sync task when invoice is confirmed
-- ============================================================
CREATE OR REPLACE FUNCTION public.auto_create_zoho_sync_task()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only fire when status changes to 'confirmed'
  IF NEW.status = 'confirmed' AND (OLD.status IS DISTINCT FROM 'confirmed') THEN
    PERFORM public.create_zoho_sync_task(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_zoho_sync ON public.sales_entries;
CREATE TRIGGER trg_auto_zoho_sync
  AFTER UPDATE ON public.sales_entries
  FOR EACH ROW
  WHEN (NEW.status = 'confirmed' AND (OLD.status IS DISTINCT FROM 'confirmed'))
  EXECUTE FUNCTION public.auto_create_zoho_sync_task();

-- ============================================================
-- 7. Enhance confirm_invoice to also create sync task
--     (re-create with sync task creation built in)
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
  v_product_name TEXT;
  v_sync_result JSONB;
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

  -- Auto-create Zoho sync task
  BEGIN
    PERFORM public.create_zoho_sync_task(p_sale_id);
  EXCEPTION WHEN OTHERS THEN
    -- Don't fail invoice confirmation if sync task creation fails
    NULL;
  END;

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
-- 8. Enhance pushInvoiceToZoho to update sync queue
--     (re-create with sync queue update built in)
-- ============================================================
CREATE OR REPLACE FUNCTION public.push_invoice_to_zoho(
  p_sale_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_product RECORD;
  v_config RECORD;
  v_sync_task RECORD;
BEGIN
  -- 1. Load the sale
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status = 'confirmed'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or not confirmed (id: %)', p_sale_id;
  END IF;

  -- 2. Check if already synced
  IF v_sale.zoho_sync_status = 'synced' AND v_sale.zoho_invoice_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'sale_id', p_sale_id,
      'zoho_invoice_id', v_sale.zoho_invoice_id,
      'status', 'synced',
      'message', 'Already synced to Zoho'
    );
  END IF;

  -- 3. Load the product
  SELECT * INTO v_product
  FROM public.products
  WHERE id = v_sale.product_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found for this invoice';
  END IF;

  -- 4. Load Zoho credentials
  SELECT * INTO v_config
  FROM public.zoho_config
  LIMIT 1;

  IF NOT FOUND OR v_config.client_id IS NULL OR v_config.refresh_token IS NULL THEN
    RAISE EXCEPTION 'Zoho credentials not configured. Please save your Zoho Client ID, Client Secret, and Refresh Token in the integration settings.';
  END IF;

  IF NOT v_config.is_active THEN
    RAISE EXCEPTION 'Zoho integration is not active. Test connection first.';
  END IF;

  -- 5. Update sync queue to syncing
  UPDATE public.zoho_sync_queue
  SET status = 'syncing',
      attempt_count = attempt_count + 1,
      last_attempt_at = NOW(),
      updated_at = NOW()
  WHERE sale_id = p_sale_id;

  -- Update sales_entries
  UPDATE public.sales_entries
  SET zoho_sync_status = 'pending'
  WHERE id = p_sale_id;

  -- 6. Log the attempt
  INSERT INTO public.zoho_sync_log (sync_type, status, invoices_processed, errors, details, started_at, completed_at)
  VALUES (
    'invoice_push',
    'processing',
    1,
    '[]',
    jsonb_build_object(
      'sale_id', p_sale_id,
      'product_name', v_product.name,
      'quantity', v_sale.quantity,
      'reference_no', v_sale.reference_no
    ),
    NOW(),
    NOW()
  );

  -- 7. Return payload for application layer to make API call
  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'product_name', v_product.name,
    'product_id', v_product.id,
    'quantity', v_sale.quantity,
    'sale_date', v_sale.sale_date,
    'reference_no', v_sale.reference_no,
    'branch_id', v_sale.branch_id,
    'customer_name', COALESCE(v_sale.customer_name, 'Branch'),
    'sku', v_product.sku,
    'zoho_item_id', v_product.zoho_item_id,
    'unit_price', v_sale.unit_price,
    'tax_rate', v_sale.tax_rate,
    'total_amount', v_sale.total_amount,
    'status', 'ready_for_push',
    'message', 'Invoice validated and ready for Zoho push. Use application layer for API call.'
  );
END;
$$;

-- ============================================================
-- 9. Enhance mark_invoice_zoho_synced to update sync queue
-- ============================================================
CREATE OR REPLACE FUNCTION public.mark_invoice_zoho_synced(
  p_sale_id UUID,
  p_zoho_invoice_id TEXT,
  p_zoho_invoice_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Update sales_entries
  UPDATE public.sales_entries
  SET zoho_invoice_id = p_zoho_invoice_id,
      zoho_sync_status = 'synced',
      zoho_synced_at = NOW(),
      zoho_sync_error = NULL
  WHERE id = p_sale_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found (id: %)', p_sale_id;
  END IF;

  -- Update sync queue
  UPDATE public.zoho_sync_queue
  SET status = 'synced',
      zoho_invoice_id = p_zoho_invoice_id,
      zoho_invoice_number = p_zoho_invoice_number,
      synced_at = NOW(),
      last_error = NULL,
      updated_at = NOW()
  WHERE sale_id = p_sale_id;

  -- Log success
  INSERT INTO public.zoho_sync_log (sync_type, status, invoices_processed, errors, details, started_at, completed_at)
  VALUES (
    'invoice_push',
    'success',
    1,
    '[]',
    jsonb_build_object(
      'sale_id', p_sale_id,
      'zoho_invoice_id', p_zoho_invoice_id,
      'zoho_invoice_number', p_zoho_invoice_number
    ),
    NOW(),
    NOW()
  );

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'zoho_invoice_id', p_zoho_invoice_id,
    'status', 'synced'
  );
END;
$$;

-- ============================================================
-- 10. Enhance mark_invoice_zoho_failed to update sync queue
-- ============================================================
CREATE OR REPLACE FUNCTION public.mark_invoice_zoho_failed(
  p_sale_id UUID,
  p_error_message TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Update sales_entries
  UPDATE public.sales_entries
  SET zoho_sync_status = 'failed',
      zoho_sync_error = p_error_message
  WHERE id = p_sale_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found (id: %)', p_sale_id;
  END IF;

  -- Update sync queue
  UPDATE public.zoho_sync_queue
  SET status = 'failed',
      last_error = p_error_message,
      updated_at = NOW()
  WHERE sale_id = p_sale_id;

  -- Log failure
  INSERT INTO public.zoho_sync_log (sync_type, status, invoices_processed, errors, details, started_at, completed_at)
  VALUES (
    'invoice_push',
    'error',
    1,
    jsonb_build_array(p_error_message),
    jsonb_build_object('sale_id', p_sale_id),
    NOW(),
    NOW()
  );

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'failed',
    'error', p_error_message
  );
END;
$$;

-- ============================================================
-- Done — Process 23 migration complete
-- ============================================================
