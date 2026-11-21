-- Process 16: Goods Receipt to Raw Material Inventory Ledger
-- Adds draft/confirm/cancel workflow, inventory ledger, duplicate prevention.

-- ════════════════════════════════════════════════════════════════
-- 1. Add status + receipt_number to raw_material_receipts
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.raw_material_receipts
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('draft', 'confirmed', 'cancelled')),
  ADD COLUMN IF NOT EXISTS receipt_number TEXT;

-- Backfill existing receipts as confirmed with receipt numbers using CTE
WITH numbered AS (
  SELECT id,
    'GR-' || TO_CHAR(created_at, 'YYYYMMDD') || '-' || LPAD(ROW_NUMBER() OVER (PARTITION BY DATE(created_at) ORDER BY created_at)::TEXT, 4, '0') AS rn
  FROM public.raw_material_receipts
  WHERE receipt_number IS NULL
)
UPDATE public.raw_material_receipts r
SET status = 'confirmed',
    receipt_number = n.rn
FROM numbered n
WHERE r.id = n.id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_raw_material_receipts_number
  ON public.raw_material_receipts(receipt_number) WHERE receipt_number IS NOT NULL;

-- ════════════════════════════════════════════════════════════════
-- 2. Add PURCHASE_RECEIPT to inventory_logs.change_type
-- ════════════════════════════════════════════════════════════════
DO $$
BEGIN
  -- Drop old constraint if exists
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'inventory_logs_change_type_check'
  ) THEN
    ALTER TABLE public.inventory_logs
      DROP CONSTRAINT inventory_logs_change_type_check;
  END IF;
END $$;

ALTER TABLE public.inventory_logs
  ADD CONSTRAINT inventory_logs_change_type_check
    CHECK (change_type IN ('sale', 'production', 'manual', 'transfer', 'PURCHASE_RECEIPT'));

-- ════════════════════════════════════════════════════════════════
-- 3. RPC: Generate receipt number
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.generate_receipt_number()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date TEXT;
  v_next INT;
  v_number TEXT;
BEGIN
  v_date := TO_CHAR(NOW(), 'YYYYMMDD');

  SELECT COALESCE(MAX(
    (regexp_replace(receipt_number, '^GR-' || v_date || '-', ''))::INT
  ), 0) + 1
  INTO v_next
  FROM public.raw_material_receipts
  WHERE receipt_number LIKE 'GR-' || v_date || '-%';

  v_number := 'GR-' || v_date || '-' || LPAD(v_next::TEXT, 4, '0');
  RETURN v_number;
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 4. Rewrite receive_po_goods → creates DRAFT receipt only
-- ════════════════════════════════════════════════════════════════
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
  -- Fetch the PO (must be confirmed or partially received)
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

  -- Generate receipt number
  v_receipt_number := public.generate_receipt_number();

  -- Create DRAFT receipt (NO stock update)
  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id,
    quantity_received, received_by, notes, purchase_order_id,
    status, receipt_number
  ) VALUES (
    v_po.branch_id, v_po.purchase_request_id, v_po.raw_material_id,
    p_quantity, auth.uid(), p_notes, p_po_id,
    'draft', v_receipt_number
  ) RETURNING id INTO v_receipt_id;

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

-- ════════════════════════════════════════════════════════════════
-- 5. Rewrite receive_purchase_goods → creates DRAFT receipt only
-- ════════════════════════════════════════════════════════════════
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

  -- Generate receipt number
  v_receipt_number := public.generate_receipt_number();

  -- Create DRAFT receipt (NO stock update)
  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id,
    quantity_received, received_by, notes,
    status, receipt_number
  ) VALUES (
    v_request.branch_id, p_request_id, v_request.raw_material_id,
    p_quantity, auth.uid(), p_notes,
    'draft', v_receipt_number
  ) RETURNING id INTO v_receipt_id;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_number', v_receipt_number,
    'request_id', p_request_id,
    'quantity_requested', p_quantity,
    'pr_remaining', v_remaining,
    'status', 'draft',
    'message', 'Receipt created as draft. Confirm to update stock.'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 6. RPC: Confirm receipt → updates stock + ledger + PO + PR
--    Uses database transaction for atomicity.
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.confirm_receipt(
  p_receipt_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt RECORD;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_po RECORD;
  v_new_po_received INT;
  v_new_pr_received INT;
  v_pr RECORD;
BEGIN
  -- Fetch receipt (must be draft) with lock
  SELECT * INTO v_receipt
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found or not in draft status (id: %)', p_receipt_id;
  END IF;

  -- Get current stock before update
  SELECT COALESCE(quantity, 0) INTO v_stock_before
  FROM public.raw_material_stock
  WHERE raw_material_id = v_receipt.raw_material_id
    AND branch_id = v_receipt.branch_id;

  v_stock_after := COALESCE(v_stock_before, 0) + v_receipt.quantity_received;

  -- 1. Update raw_material_stock
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_receipt.raw_material_id, v_receipt.branch_id, v_receipt.quantity_received)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET quantity = public.raw_material_stock.quantity + v_receipt.quantity_received;

  -- 2. Update raw_inventory (legacy)
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_receipt.branch_id, v_receipt.raw_material_id, v_receipt.quantity_received)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET quantity = public.raw_inventory.quantity + v_receipt.quantity_received;

  -- 3. Create inventory ledger entry
  INSERT INTO public.inventory_logs (
    raw_material_id, change_type, quantity_change,
    previous_stock, new_stock, reference_id,
    branch_id, created_by
  ) VALUES (
    v_receipt.raw_material_id, 'PURCHASE_RECEIPT', v_receipt.quantity_received,
    COALESCE(v_stock_before, 0)::INT, v_stock_after::INT,
    p_receipt_id::TEXT,
    v_receipt.branch_id, auth.uid()
  );

  -- 4. Mark receipt as confirmed
  UPDATE public.raw_material_receipts
  SET status = 'confirmed'
  WHERE id = p_receipt_id;

  -- 5. Update PO if linked
  IF v_receipt.purchase_order_id IS NOT NULL THEN
    SELECT * INTO v_po
    FROM public.purchase_orders
    WHERE id = v_receipt.purchase_order_id
    FOR UPDATE;

    IF FOUND THEN
      v_new_po_received := v_po.received_qty + v_receipt.quantity_received;

      UPDATE public.purchase_orders
      SET received_qty = v_new_po_received,
          status = CASE
            WHEN v_new_po_received >= v_po.quantity THEN 'fully_received'
            ELSE 'partially_received'
          END,
          updated_at = NOW()
      WHERE id = v_receipt.purchase_order_id;
    END IF;

    -- 6. Update parent PR aggregated received_qty
    IF FOUND AND v_po IS NOT NULL THEN
      SELECT * INTO v_pr
      FROM public.purchase_requests
      WHERE id = v_po.purchase_request_id;

      IF FOUND THEN
        v_new_pr_received := (
          SELECT COALESCE(SUM(received_qty), 0)
          FROM public.purchase_orders
          WHERE purchase_request_id = v_po.purchase_request_id
        );

        -- Add any PR-direct receipts
        v_new_pr_received := v_new_pr_received + (
          SELECT COALESCE(SUM(quantity_received), 0)
          FROM public.raw_material_receipts
          WHERE purchase_request_id = v_po.purchase_request_id
            AND purchase_order_id IS NULL
            AND status = 'confirmed'
        );

        UPDATE public.purchase_requests
        SET received_qty = v_new_pr_received,
            status = CASE
              WHEN v_new_pr_received >= v_pr.quantity THEN 'received'
              ELSE 'purchased'
            END,
            received_at = CASE
              WHEN v_new_pr_received >= v_pr.quantity THEN NOW()
              ELSE received_at
            END,
            updated_at = NOW()
        WHERE id = v_po.purchase_request_id;
      END IF;
    END IF;
  ELSE
    -- PR-direct receipt (no PO): update PR received_qty
    SELECT * INTO v_pr
    FROM public.purchase_requests
    WHERE id = v_receipt.purchase_request_id
    FOR UPDATE;

    IF FOUND THEN
      v_new_pr_received := COALESCE(v_pr.received_qty, 0) + v_receipt.quantity_received;

      UPDATE public.purchase_requests
      SET received_qty = v_new_pr_received,
          status = CASE
            WHEN v_new_pr_received >= v_pr.quantity THEN 'received'
            ELSE 'purchased'
          END,
          received_at = CASE
            WHEN v_new_pr_received >= v_pr.quantity THEN NOW()
            ELSE received_at
          END,
          updated_at = NOW()
      WHERE id = v_receipt.purchase_request_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', p_receipt_id,
    'status', 'confirmed',
    'quantity_received', v_receipt.quantity_received,
    'stock_before', COALESCE(v_stock_before, 0),
    'stock_after', v_stock_after
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 7. RPC: Cancel receipt (only draft receipts)
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.cancel_receipt(
  p_receipt_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt RECORD;
BEGIN
  SELECT * INTO v_receipt
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found or not in draft status (id: %)', p_receipt_id;
  END IF;

  UPDATE public.raw_material_receipts
  SET status = 'cancelled'
  WHERE id = p_receipt_id;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', p_receipt_id,
    'status', 'cancelled'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 8. VIEW: Raw material stock summary with purchase/consumption totals
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.raw_material_stock_summary AS
SELECT
  rm.id AS raw_material_id,
  rm.name AS raw_material_name,
  rm.unit,
  COALESCE(rms.quantity, 0) AS current_stock,
  COALESCE((
    SELECT SUM(il.quantity_change)
    FROM public.inventory_logs il
    WHERE il.raw_material_id = rm.id
      AND il.change_type = 'PURCHASE_RECEIPT'
  ), 0) AS total_purchased,
  COALESCE((
    SELECT ABS(SUM(il.quantity_change))
    FROM public.inventory_logs il
    WHERE il.raw_material_id = rm.id
      AND il.change_type = 'production'
  ), 0) AS total_consumed,
  COALESCE(rms.quantity, 0) AS available_stock,
  (
    SELECT MAX(il.created_at)
    FROM public.inventory_logs il
    WHERE il.raw_material_id = rm.id
      AND il.change_type = 'PURCHASE_RECEIPT'
  ) AS last_receipt_date
FROM public.raw_materials rm
LEFT JOIN public.raw_material_stock rms ON rms.raw_material_id = rm.id;
