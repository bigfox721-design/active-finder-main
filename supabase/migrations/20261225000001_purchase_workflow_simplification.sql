-- ============================================================================
-- Simplified Purchase Workflow
-- Purchase Request -> Purchase Order -> Supplier Purchase Bill
-- -> Actual Received Quantity -> Explicit Update Stock
--
-- This migration is additive / forward-only:
--   * keeps all historical statuses, bills, receipts and ledger rows intact
--   * extends purchase_orders.status to include 'ordered'
--   * adds nullable bill / stock-posting references
--   * replaces purchase RPCs with branch, role, validation and idempotency
--     checks while preserving legacy signatures and legacy data
--   * tightens write RLS and private supplier bill document policies
--
-- Bill upload NEVER touches stock. Stock only changes inside
-- confirm_purchase_order_stock(), which posts each receipt at most once.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Schema additions
-- ----------------------------------------------------------------------------

-- 1a. Purchase order status check: add 'ordered' while keeping every legacy value.
ALTER TABLE public.purchase_orders
  DROP CONSTRAINT IF EXISTS purchase_orders_status_check;

ALTER TABLE public.purchase_orders
  ADD CONSTRAINT purchase_orders_status_check
  CHECK (status IN (
    'draft',
    'ordered',
    'sent',
    'proforma_uploaded',
    'confirmed',
    'partially_received',
    'fully_received',
    'cancelled'
  ));

-- 1b. Receipt -> bill / stock posting audit columns (nullable, historical rows untouched).
ALTER TABLE public.raw_material_receipts
  ADD COLUMN IF NOT EXISTS purchase_bill_id UUID REFERENCES public.purchase_bills(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS stock_posted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stock_posted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- 1c. Inventory ledger purchase references (nullable, historical rows untouched).
ALTER TABLE public.inventory_logs
  ADD COLUMN IF NOT EXISTS purchase_order_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_bill_id UUID REFERENCES public.purchase_bills(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_receipt_id UUID REFERENCES public.raw_material_receipts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reference_type TEXT;

-- 1d. Indexes.
CREATE INDEX IF NOT EXISTS idx_raw_material_receipts_purchase_bill
  ON public.raw_material_receipts(purchase_bill_id);
CREATE INDEX IF NOT EXISTS idx_inventory_logs_purchase_order
  ON public.inventory_logs(purchase_order_id);
CREATE INDEX IF NOT EXISTS idx_inventory_logs_purchase_bill
  ON public.inventory_logs(purchase_bill_id);

-- Database-level guard against duplicate stock ledger rows for the same receipt.
-- Only new PO receipts are covered (purchase_receipt_id IS NOT NULL).
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_logs_purchase_receipt
  ON public.inventory_logs(purchase_receipt_id)
  WHERE purchase_receipt_id IS NOT NULL AND change_type = 'PURCHASE_RECEIPT';

-- ----------------------------------------------------------------------------
-- 2. Authorization helpers
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.purchase_user_can_access_branch(p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_branch_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = auth.uid()
        AND (
          (
            u.role = 'manager'
            AND EXISTS (
              SELECT 1
              FROM public.user_branch_selection s
              WHERE s.user_id = u.id
                AND s.selected_branch_id IS NOT NULL
                AND s.selected_branch_id = p_branch_id
            )
          )
          OR (
            u.role IS DISTINCT FROM 'manager'
            AND u.role IS NOT NULL
            AND u.branch_id = p_branch_id
          )
        )
    );
$$;

COMMENT ON FUNCTION public.purchase_user_can_access_branch(UUID) IS
  'Purchase workflow branch authorization: managers use user_branch_selection.selected_branch_id; other roles use users.branch_id. NULL/missing branch or selection denies.';

CREATE OR REPLACE FUNCTION public.purchase_safe_uuid(p_value TEXT)
RETURNS UUID
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN NULL;
  END IF;
  IF p_value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::UUID;
EXCEPTION
  WHEN others THEN
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.purchase_user_can_access_branch(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_user_can_access_branch(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.purchase_safe_uuid(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_safe_uuid(TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. RPC: Record Supplier Purchase Bill (does NOT update stock)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.record_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.record_purchase_order_bill(
  p_po_id UUID,
  p_supplier_bill_number TEXT,
  p_bill_date DATE,
  p_bill_amount NUMERIC,
  p_document_path TEXT,
  p_remarks TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_bill_id UUID;
  v_bill_number TEXT;
  v_supplier_bill_number TEXT;
  v_document_path TEXT;
  v_remarks TEXT;
  v_user_name TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager', 'accounts') THEN
    RAISE EXCEPTION 'Only purchase, manager or accounts role can record supplier purchase bills';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found (id: %)', p_po_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_po.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Supplier bills cannot be recorded for a cancelled purchase order';
  END IF;

  v_supplier_bill_number := btrim(COALESCE(p_supplier_bill_number, ''));
  IF v_supplier_bill_number = '' THEN
    RAISE EXCEPTION 'Supplier bill number is required';
  END IF;
  IF length(v_supplier_bill_number) > 120 THEN
    RAISE EXCEPTION 'Supplier bill number must be 120 characters or less';
  END IF;

  IF p_bill_date IS NULL THEN
    RAISE EXCEPTION 'Bill date is required';
  END IF;

  IF p_bill_amount IS NULL OR p_bill_amount <= 0 THEN
    RAISE EXCEPTION 'Bill amount must be greater than 0';
  END IF;

  v_document_path := btrim(COALESCE(p_document_path, ''));
  IF v_document_path = '' THEN
    RAISE EXCEPTION 'Bill document is required';
  END IF;
  IF position('..' in v_document_path) > 0
     OR position('\' in v_document_path) > 0
     OR left(v_document_path, 1) = '/' THEN
    RAISE EXCEPTION 'Bill document path is invalid';
  END IF;
  IF v_document_path NOT LIKE (v_po.branch_id::TEXT || '/' || v_po.id::TEXT || '/%') THEN
    RAISE EXCEPTION 'Bill document must be stored inside this purchase order folder';
  END IF;
  IF lower(v_document_path) !~ '\.(pdf|jpg|jpeg|png|webp)$' THEN
    RAISE EXCEPTION 'Bill document must be a PDF or image file (PDF, JPG, JPEG, PNG, WEBP)';
  END IF;

  -- Duplicate supplier invoice number for the same supplier (case-insensitive).
  IF EXISTS (
    SELECT 1
    FROM public.purchase_bills b
    WHERE b.supplier_id = v_po.supplier_id
      AND lower(btrim(b.supplier_invoice_number)) = lower(v_supplier_bill_number)
  ) THEN
    RAISE EXCEPTION 'A supplier bill with number % already exists for this supplier', v_supplier_bill_number;
  END IF;

  v_remarks := NULLIF(btrim(COALESCE(p_remarks, '')), '');
  v_bill_number := public.generate_bill_number();

  INSERT INTO public.purchase_bills (
    bill_number,
    branch_id,
    purchase_order_id,
    supplier_id,
    raw_material_id,
    supplier_invoice_number,
    supplier_invoice_date,
    invoice_amount,
    tax_percent,
    total_amount,
    invoice_document_url,
    notes,
    status,
    created_by
  ) VALUES (
    v_bill_number,
    v_po.branch_id,
    v_po.id,
    v_po.supplier_id,
    v_po.raw_material_id,
    v_supplier_bill_number,
    p_bill_date,
    p_bill_amount,
    0,
    p_bill_amount,
    v_document_path,
    v_remarks,
    'draft',
    auth.uid()
  ) RETURNING id INTO v_bill_id;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id, user_id, user_name, action, description, metadata
  ) VALUES (
    v_po.branch_id,
    auth.uid(),
    v_user_name,
    'PURCHASE_BILL_RECORDED',
    'Supplier bill ' || v_supplier_bill_number || ' recorded for PO ' || v_po.po_number,
    jsonb_build_object(
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'bill_id', v_bill_id,
      'bill_number', v_bill_number,
      'supplier_bill_number', v_supplier_bill_number,
      'bill_date', p_bill_date,
      'bill_amount', p_bill_amount,
      'document_path', v_document_path
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', v_bill_id,
    'bill_number', v_bill_number,
    'po_id', v_po.id,
    'supplier_bill_number', v_supplier_bill_number,
    'bill_date', p_bill_date,
    'bill_amount', p_bill_amount,
    'document_path', v_document_path,
    'message', 'Supplier bill recorded. Stock has not been updated.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. RPC: Record Actual Received Quantity (creates DRAFT receipt, no stock)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.receive_po_goods(UUID, INT, TEXT);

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
  v_pending_draft INT;
  v_remaining INT;
  v_receipt_id UUID;
  v_receipt_number TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can record received quantities';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found (id: %)', p_po_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_po.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled purchase orders cannot receive goods';
  ELSIF v_po.status = 'draft' THEN
    RAISE EXCEPTION 'Purchase order must be marked as Ordered before recording received quantity';
  ELSIF v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'This purchase order has already been fully received';
  ELSIF v_po.status NOT IN ('ordered', 'sent', 'proforma_uploaded', 'confirmed', 'partially_received') THEN
    RAISE EXCEPTION 'Purchase order cannot receive goods in status %', v_po.status;
  END IF;

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than 0';
  END IF;

  -- Reserve quantities already entered as draft receipts awaiting stock update.
  SELECT COALESCE(SUM(quantity_received), 0)
  INTO v_pending_draft
  FROM public.raw_material_receipts
  WHERE purchase_order_id = p_po_id
    AND status = 'draft';

  v_remaining := v_po.quantity - COALESCE(v_po.received_qty, 0) - v_pending_draft;

  IF v_remaining <= 0 THEN
    IF v_pending_draft > 0 THEN
      RAISE EXCEPTION 'No quantity remaining: % already recorded in draft receipts awaiting stock update', v_pending_draft;
    ELSE
      RAISE EXCEPTION 'This purchase order has already been fully received';
    END IF;
  END IF;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Cannot record received quantity % - only % remaining', p_quantity, v_remaining;
  END IF;

  v_receipt_number := public.generate_receipt_number();

  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id,
    quantity_received, received_by, notes, purchase_order_id,
    status, receipt_number
  ) VALUES (
    v_po.branch_id, v_po.purchase_request_id, v_po.raw_material_id,
    p_quantity, auth.uid(), NULLIF(btrim(COALESCE(p_notes, '')), ''), p_po_id,
    'draft', v_receipt_number
  ) RETURNING id INTO v_receipt_id;

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_number', v_receipt_number,
    'po_id', p_po_id,
    'quantity_requested', p_quantity,
    'po_remaining', v_remaining - p_quantity,
    'pending_draft_qty', v_pending_draft + p_quantity,
    'status', 'draft',
    'message', 'Received quantity recorded as draft. Record the supplier bill and use Update Stock to increase inventory.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.receive_po_goods(UUID, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_po_goods(UUID, INT, TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5. RPC: Update Stock for a PO receipt (atomic + idempotent)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.confirm_purchase_order_stock(UUID, UUID);

CREATE OR REPLACE FUNCTION public.confirm_purchase_order_stock(
  p_receipt_id UUID,
  p_bill_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt0 RECORD;
  v_receipt RECORD;
  v_po RECORD;
  v_bill RECORD;
  v_pr RECORD;
  v_user_name TEXT;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_new_po_received INT;
  v_new_pr_received INT;
  v_po_status TEXT;
  v_ledger_id UUID;
  v_pr_id UUID;
  v_pr_received INT;
  v_pr_status TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can update purchase stock';
  END IF;

  PERFORM public.assert_not_maintenance();

  -- Resolve the PO first, then lock in the consistent PO -> receipt order.
  SELECT * INTO v_receipt0
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found (id: %)', p_receipt_id;
  END IF;

  IF v_receipt0.purchase_order_id IS NULL THEN
    RAISE EXCEPTION 'Receipt is not linked to a purchase order; use confirm_receipt for direct purchase request receipts';
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = v_receipt0.purchase_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked purchase order not found';
  END IF;

  SELECT * INTO v_receipt
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found (id: %)', p_receipt_id;
  END IF;

  IF v_receipt.branch_id IS DISTINCT FROM v_po.branch_id
     OR v_receipt.raw_material_id IS DISTINCT FROM v_po.raw_material_id
     OR v_receipt.purchase_request_id IS DISTINCT FROM v_po.purchase_request_id THEN
    RAISE EXCEPTION 'Receipt is inconsistent with the linked purchase order';
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_po.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  -- Idempotency: a confirmed receipt has already posted stock; never post again.
  IF v_receipt.status = 'confirmed' THEN
    SELECT COALESCE(rms.quantity, 0)
    INTO v_stock_after
    FROM public.raw_material_stock rms
    WHERE rms.raw_material_id = v_receipt.raw_material_id
      AND rms.branch_id = v_receipt.branch_id;

    RETURN jsonb_build_object(
      'success', true,
      'already_posted', true,
      'receipt_id', p_receipt_id,
      'receipt_number', v_receipt.receipt_number,
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'po_status', v_po.status,
      'po_quantity', v_po.quantity,
      'po_received_qty', v_po.received_qty,
      'po_pending_qty', GREATEST(v_po.quantity - COALESCE(v_po.received_qty, 0), 0),
      'bill_id', v_receipt.purchase_bill_id,
      'quantity_received', v_receipt.quantity_received,
      'stock_after', COALESCE(v_stock_after, 0),
      'message', 'Stock was already updated for this receipt'
    );
  END IF;

  IF v_receipt.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled receipts cannot update stock';
  END IF;

  IF v_receipt.status <> 'draft' THEN
    RAISE EXCEPTION 'Receipt is not awaiting stock update (status: %)', v_receipt.status;
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled purchase orders cannot update stock';
  ELSIF v_po.status = 'draft' THEN
    RAISE EXCEPTION 'Purchase order must be marked as Ordered before updating stock';
  ELSIF v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'Purchase order is already fully received';
  ELSIF v_po.status NOT IN ('ordered', 'sent', 'proforma_uploaded', 'confirmed', 'partially_received') THEN
    RAISE EXCEPTION 'Purchase order cannot update stock in status %', v_po.status;
  END IF;

  IF p_bill_id IS NULL THEN
    RAISE EXCEPTION 'A supplier purchase bill must be selected before updating stock';
  END IF;

  SELECT * INTO v_bill
  FROM public.purchase_bills
  WHERE id = p_bill_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier purchase bill not found';
  END IF;

  IF v_bill.purchase_order_id IS DISTINCT FROM v_po.id THEN
    RAISE EXCEPTION 'Supplier purchase bill does not belong to this purchase order';
  END IF;

  IF v_bill.branch_id IS DISTINCT FROM v_po.branch_id
     OR v_bill.supplier_id IS DISTINCT FROM v_po.supplier_id
     OR v_bill.raw_material_id IS DISTINCT FROM v_po.raw_material_id THEN
    RAISE EXCEPTION 'Supplier purchase bill does not match this purchase order';
  END IF;

  IF btrim(COALESCE(v_bill.supplier_invoice_number, '')) = ''
     OR v_bill.supplier_invoice_date IS NULL
     OR COALESCE(v_bill.invoice_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Supplier purchase bill is missing required bill details';
  END IF;

  IF btrim(COALESCE(v_bill.invoice_document_url, '')) = '' THEN
    RAISE EXCEPTION 'Supplier purchase bill document is required before updating stock';
  END IF;

  -- Defense in depth alongside the unique index on purchase_receipt_id.
  IF EXISTS (
    SELECT 1
    FROM public.inventory_logs
    WHERE purchase_receipt_id = p_receipt_id
      AND change_type = 'PURCHASE_RECEIPT'
  ) THEN
    RAISE EXCEPTION 'Stock ledger entry already exists for this receipt; refusing duplicate stock update';
  END IF;

  v_new_po_received := COALESCE(v_po.received_qty, 0) + v_receipt.quantity_received;

  IF v_new_po_received > v_po.quantity THEN
    RAISE EXCEPTION 'Received quantity would exceed ordered quantity (% ordered, % already received, % this receipt)',
      v_po.quantity, COALESCE(v_po.received_qty, 0), v_receipt.quantity_received;
  END IF;

  -- 1. Increase raw material stock by exactly the actual received quantity.
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_receipt.raw_material_id, v_receipt.branch_id, v_receipt.quantity_received)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET
    quantity = public.raw_material_stock.quantity + EXCLUDED.quantity,
    updated_at = NOW()
  RETURNING quantity INTO v_stock_after;

  v_stock_before := v_stock_after - v_receipt.quantity_received;

  -- 2. Keep legacy raw_inventory in sync.
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_receipt.branch_id, v_receipt.raw_material_id, v_receipt.quantity_received)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET
    quantity = public.raw_inventory.quantity + EXCLUDED.quantity,
    updated_at = NOW();

  -- 3. Write inventory ledger with user/date/qty/PO/bill/receipt references.
  INSERT INTO public.inventory_logs (
    raw_material_id, branch_id, change_type, quantity_change,
    previous_stock, new_stock, reference_id, reference_type, notes,
    created_by, purchase_order_id, purchase_bill_id, purchase_receipt_id
  ) VALUES (
    v_receipt.raw_material_id,
    v_receipt.branch_id,
    'PURCHASE_RECEIPT',
    v_receipt.quantity_received,
    v_stock_before::INT,
    v_stock_after::INT,
    p_receipt_id::TEXT,
    'PURCHASE_RECEIPT',
    'PO ' || v_po.po_number
      || ' | Bill ' || v_bill.supplier_invoice_number
      || ' | Receipt ' || COALESCE(v_receipt.receipt_number, p_receipt_id::TEXT),
    auth.uid(),
    v_po.id,
    v_bill.id,
    p_receipt_id
  ) RETURNING id INTO v_ledger_id;

  -- 4. Mark receipt confirmed and link the bill / poster audit fields.
  UPDATE public.raw_material_receipts
  SET status = 'confirmed',
      purchase_bill_id = v_bill.id,
      stock_posted_at = NOW(),
      stock_posted_by = auth.uid()
  WHERE id = p_receipt_id;

  -- 5. Update PO received/pending quantities and status.
  v_po_status := CASE
    WHEN v_new_po_received >= v_po.quantity THEN 'fully_received'
    ELSE 'partially_received'
  END;

  UPDATE public.purchase_orders
  SET received_qty = v_new_po_received,
      status = v_po_status,
      updated_at = NOW()
  WHERE id = v_po.id;

  -- 6. Recompute parent PR received quantity/status from source rows.
  IF v_po.purchase_request_id IS NOT NULL THEN
    SELECT * INTO v_pr
    FROM public.purchase_requests
    WHERE id = v_po.purchase_request_id
    FOR UPDATE;

    IF FOUND THEN
      SELECT COALESCE(SUM(received_qty), 0)
      INTO v_new_pr_received
      FROM public.purchase_orders
      WHERE purchase_request_id = v_po.purchase_request_id;

      v_new_pr_received := v_new_pr_received + COALESCE((
        SELECT SUM(quantity_received)
        FROM public.raw_material_receipts
        WHERE purchase_request_id = v_po.purchase_request_id
          AND purchase_order_id IS NULL
          AND status = 'confirmed'
      ), 0);

      IF v_pr.status <> 'cancelled' THEN
        UPDATE public.purchase_requests
        SET received_qty = v_new_pr_received,
            status = CASE
              WHEN v_new_pr_received >= v_pr.quantity THEN 'received'
              ELSE 'purchased'
            END,
            purchased_at = COALESCE(purchased_at, NOW()),
            received_at = CASE
              WHEN v_new_pr_received >= v_pr.quantity THEN COALESCE(received_at, NOW())
              ELSE received_at
            END,
            updated_at = NOW()
        WHERE id = v_pr.id
        RETURNING status INTO v_pr_status;

        v_pr_id := v_pr.id;
        v_pr_received := v_new_pr_received;
      ELSE
        v_pr_id := v_pr.id;
        v_pr_received := COALESCE(v_pr.received_qty, 0);
        v_pr_status := v_pr.status;
      END IF;
    END IF;
  END IF;

  -- 7. Audit log.
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id, user_id, user_name, action, description, metadata
  ) VALUES (
    v_po.branch_id,
    auth.uid(),
    v_user_name,
    'PURCHASE_STOCK_UPDATED',
    'Stock updated for PO ' || v_po.po_number || ': +' || v_receipt.quantity_received || ' ' || v_po.unit
      || ' (receipt ' || COALESCE(v_receipt.receipt_number, p_receipt_id::TEXT)
      || ', bill ' || v_bill.supplier_invoice_number || ')',
    jsonb_build_object(
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'receipt_id', p_receipt_id,
      'receipt_number', v_receipt.receipt_number,
      'bill_id', v_bill.id,
      'supplier_bill_number', v_bill.supplier_invoice_number,
      'quantity_received', v_receipt.quantity_received,
      'stock_before', v_stock_before,
      'stock_after', v_stock_after,
      'ledger_id', v_ledger_id,
      'po_received_qty', v_new_po_received,
      'po_pending_qty', v_po.quantity - v_new_po_received,
      'po_status', v_po_status,
      'pr_id', v_pr_id,
      'pr_received_qty', v_pr_received,
      'pr_status', v_pr_status
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_posted', false,
    'receipt_id', p_receipt_id,
    'receipt_number', v_receipt.receipt_number,
    'po_id', v_po.id,
    'po_number', v_po.po_number,
    'po_status', v_po_status,
    'po_quantity', v_po.quantity,
    'po_received_qty', v_new_po_received,
    'po_pending_qty', v_po.quantity - v_new_po_received,
    'bill_id', v_bill.id,
    'supplier_bill_number', v_bill.supplier_invoice_number,
    'quantity_received', v_receipt.quantity_received,
    'stock_before', v_stock_before,
    'stock_after', v_stock_after,
    'ledger_id', v_ledger_id,
    'pr_id', v_pr_id,
    'pr_received_qty', v_pr_received,
    'pr_status', v_pr_status,
    'message', 'Stock updated by ' || v_receipt.quantity_received || ' ' || v_po.unit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_purchase_order_stock(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_purchase_order_stock(UUID, UUID) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. RPC: confirm_receipt (legacy-compatible wrapper; PO receipts require bill)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.confirm_receipt(UUID);

CREATE OR REPLACE FUNCTION public.confirm_receipt(
  p_receipt_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt0 RECORD;
  v_receipt RECORD;
  v_pr RECORD;
  v_bill_id UUID;
  v_user_name TEXT;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_new_pr_received INT;
  v_pr_po_received INT;
  v_pr_direct_received INT;
  v_ledger_id UUID;
  v_pr_status TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can confirm receipts';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_receipt0
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found (id: %)', p_receipt_id;
  END IF;

  -- PO-linked receipts always go through the bill-gated PO stock posting path.
  IF v_receipt0.purchase_order_id IS NOT NULL THEN
    v_bill_id := v_receipt0.purchase_bill_id;

    IF v_bill_id IS NULL THEN
      SELECT b.id
      INTO v_bill_id
      FROM public.purchase_bills b
      WHERE b.purchase_order_id = v_receipt0.purchase_order_id
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT 1;
    END IF;

    IF v_bill_id IS NULL AND v_receipt0.status = 'draft' THEN
      RAISE EXCEPTION 'Supplier purchase bill must be recorded before updating stock for this purchase order';
    END IF;

    RETURN public.confirm_purchase_order_stock(p_receipt_id, v_bill_id);
  END IF;

  -- Legacy PR-direct receipt path (kept working, with branch/role/idempotency fixes).
  SELECT * INTO v_receipt
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found (id: %)', p_receipt_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_receipt.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_receipt.status = 'confirmed' THEN
    SELECT COALESCE(rms.quantity, 0)
    INTO v_stock_after
    FROM public.raw_material_stock rms
    WHERE rms.raw_material_id = v_receipt.raw_material_id
      AND rms.branch_id = v_receipt.branch_id;

    RETURN jsonb_build_object(
      'success', true,
      'already_posted', true,
      'receipt_id', p_receipt_id,
      'status', 'confirmed',
      'quantity_received', v_receipt.quantity_received,
      'stock_after', COALESCE(v_stock_after, 0),
      'message', 'Stock was already updated for this receipt'
    );
  END IF;

  IF v_receipt.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled receipts cannot update stock';
  END IF;

  IF v_receipt.status <> 'draft' THEN
    RAISE EXCEPTION 'Receipt is not awaiting stock update (status: %)', v_receipt.status;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.inventory_logs
    WHERE purchase_receipt_id = p_receipt_id
      AND change_type = 'PURCHASE_RECEIPT'
  ) THEN
    RAISE EXCEPTION 'Stock ledger entry already exists for this receipt; refusing duplicate stock update';
  END IF;

  SELECT * INTO v_pr
  FROM public.purchase_requests
  WHERE id = v_receipt.purchase_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked purchase request not found';
  END IF;

  IF v_pr.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled purchase requests cannot update stock';
  END IF;

  SELECT COALESCE(SUM(received_qty), 0)
  INTO v_pr_po_received
  FROM public.purchase_orders
  WHERE purchase_request_id = v_pr.id;

  SELECT COALESCE(SUM(quantity_received), 0)
  INTO v_pr_direct_received
  FROM public.raw_material_receipts
  WHERE purchase_request_id = v_pr.id
    AND purchase_order_id IS NULL
    AND status = 'confirmed';

  IF v_pr_po_received + v_pr_direct_received + v_receipt.quantity_received > v_pr.quantity THEN
    RAISE EXCEPTION 'Receipt quantity exceeds remaining purchase request quantity';
  END IF;

  -- 1. Update raw material stock.
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_receipt.raw_material_id, v_receipt.branch_id, v_receipt.quantity_received)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET
    quantity = public.raw_material_stock.quantity + EXCLUDED.quantity,
    updated_at = NOW()
  RETURNING quantity INTO v_stock_after;

  v_stock_before := v_stock_after - v_receipt.quantity_received;

  -- 2. Update legacy raw_inventory.
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_receipt.branch_id, v_receipt.raw_material_id, v_receipt.quantity_received)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET
    quantity = public.raw_inventory.quantity + EXCLUDED.quantity,
    updated_at = NOW();

  -- 3. Create inventory ledger entry.
  INSERT INTO public.inventory_logs (
    raw_material_id, branch_id, change_type, quantity_change,
    previous_stock, new_stock, reference_id, reference_type, notes,
    created_by, purchase_receipt_id
  ) VALUES (
    v_receipt.raw_material_id,
    v_receipt.branch_id,
    'PURCHASE_RECEIPT',
    v_receipt.quantity_received,
    v_stock_before::INT,
    v_stock_after::INT,
    p_receipt_id::TEXT,
    'PURCHASE_RECEIPT',
    'Direct PR receipt ' || COALESCE(v_receipt.receipt_number, p_receipt_id::TEXT),
    auth.uid(),
    p_receipt_id
  ) RETURNING id INTO v_ledger_id;

  -- 4. Mark receipt confirmed.
  UPDATE public.raw_material_receipts
  SET status = 'confirmed',
      stock_posted_at = NOW(),
      stock_posted_by = auth.uid()
  WHERE id = p_receipt_id;

  -- 5. Recompute parent PR received quantity/status from source rows.
  SELECT COALESCE(SUM(received_qty), 0)
  INTO v_new_pr_received
  FROM public.purchase_orders
  WHERE purchase_request_id = v_pr.id;

  v_new_pr_received := v_new_pr_received + COALESCE((
    SELECT SUM(quantity_received)
    FROM public.raw_material_receipts
    WHERE purchase_request_id = v_pr.id
      AND purchase_order_id IS NULL
      AND status = 'confirmed'
  ), 0);

  UPDATE public.purchase_requests
  SET received_qty = v_new_pr_received,
      status = CASE
        WHEN v_new_pr_received >= v_pr.quantity THEN 'received'
        ELSE 'purchased'
      END,
      purchased_at = COALESCE(purchased_at, NOW()),
      received_at = CASE
        WHEN v_new_pr_received >= v_pr.quantity THEN COALESCE(received_at, NOW())
        ELSE received_at
      END,
      updated_at = NOW()
  WHERE id = v_pr.id
  RETURNING status INTO v_pr_status;

  -- 6. Activity log.
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id, user_id, user_name, action, description, metadata
  ) VALUES (
    v_receipt.branch_id,
    auth.uid(),
    v_user_name,
    'RECEIPT_CONFIRMED',
    'Receipt ' || COALESCE(v_receipt.receipt_number, p_receipt_id::TEXT)
      || ' confirmed. +' || v_receipt.quantity_received,
    jsonb_build_object(
      'receipt_id', p_receipt_id,
      'purchase_request_id', v_pr.id,
      'quantity_received', v_receipt.quantity_received,
      'stock_before', v_stock_before,
      'stock_after', v_stock_after,
      'ledger_id', v_ledger_id,
      'pr_received_qty', v_new_pr_received,
      'pr_status', v_pr_status
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_posted', false,
    'receipt_id', p_receipt_id,
    'receipt_number', v_receipt.receipt_number,
    'status', 'confirmed',
    'quantity_received', v_receipt.quantity_received,
    'stock_before', v_stock_before,
    'stock_after', v_stock_after,
    'ledger_id', v_ledger_id,
    'pr_id', v_pr.id,
    'pr_received_qty', v_new_pr_received,
    'pr_status', v_pr_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_receipt(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_receipt(UUID) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. RPC: cancel_receipt (draft only, role + branch checked)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.cancel_receipt(UUID);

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
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can cancel receipts';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_receipt
  FROM public.raw_material_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found (id: %)', p_receipt_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_receipt.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_receipt.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft receipts can be cancelled (current status: %)', v_receipt.status;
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

REVOKE ALL ON FUNCTION public.cancel_receipt(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_receipt(UUID) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. RPC: update_po_status (no manual received transitions, branch checked)
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.update_po_status(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.update_po_status(
  p_po_id UUID,
  p_new_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_pr RECORD;
  v_allowed BOOLEAN := FALSE;
  v_user_name TEXT;
  v_new_pr_received INT;
  v_has_other_po BOOLEAN;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can update PO status';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found';
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_po.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  -- No-op on identical status.
  IF v_po.status = p_new_status THEN
    RETURN jsonb_build_object('success', true, 'status', v_po.status, 'message', 'No change');
  END IF;

  -- Ordering statuses only. Received statuses are earned exclusively through
  -- confirm_purchase_order_stock(); cancelled POs can never update stock.
  v_allowed := CASE v_po.status
    WHEN 'draft' THEN p_new_status IN ('ordered', 'sent', 'cancelled')
    WHEN 'ordered' THEN p_new_status IN ('cancelled')
    WHEN 'sent' THEN p_new_status IN ('ordered', 'proforma_uploaded', 'confirmed', 'cancelled')
    WHEN 'proforma_uploaded' THEN p_new_status IN ('confirmed', 'cancelled')
    WHEN 'confirmed' THEN p_new_status IN ('cancelled')
    WHEN 'partially_received' THEN p_new_status IN ('cancelled')
    ELSE FALSE
  END;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Cannot transition from % to %', v_po.status, p_new_status;
  END IF;

  UPDATE public.purchase_orders
  SET status = p_new_status,
      updated_at = NOW()
  WHERE id = p_po_id;

  IF p_new_status = 'cancelled' THEN
    -- Pending draft receipts can no longer post stock.
    UPDATE public.raw_material_receipts
    SET status = 'cancelled'
    WHERE purchase_order_id = p_po_id
      AND status = 'draft';

    IF v_po.purchase_request_id IS NOT NULL THEN
      SELECT * INTO v_pr
      FROM public.purchase_requests
      WHERE id = v_po.purchase_request_id
      FOR UPDATE;

      IF FOUND AND v_pr.status <> 'cancelled' THEN
        SELECT COALESCE(SUM(received_qty), 0)
        INTO v_new_pr_received
        FROM public.purchase_orders
        WHERE purchase_request_id = v_pr.id;

        v_new_pr_received := v_new_pr_received + COALESCE((
          SELECT SUM(quantity_received)
          FROM public.raw_material_receipts
          WHERE purchase_request_id = v_pr.id
            AND purchase_order_id IS NULL
            AND status = 'confirmed'
        ), 0);

        SELECT EXISTS (
          SELECT 1
          FROM public.purchase_orders
          WHERE purchase_request_id = v_pr.id
            AND status <> 'cancelled'
            AND id <> p_po_id
        ) INTO v_has_other_po;

        IF v_new_pr_received >= v_pr.quantity THEN
          UPDATE public.purchase_requests
          SET received_qty = v_new_pr_received,
              status = 'received',
              received_at = COALESCE(received_at, NOW()),
              updated_at = NOW()
          WHERE id = v_pr.id;
        ELSIF NOT v_has_other_po AND v_pr.status = 'purchased' THEN
          UPDATE public.purchase_requests
          SET received_qty = v_new_pr_received,
              status = 'approved',
              updated_at = NOW()
          WHERE id = v_pr.id;
        ELSE
          UPDATE public.purchase_requests
          SET received_qty = v_new_pr_received,
              updated_at = NOW()
          WHERE id = v_pr.id;
        END IF;
      END IF;
    END IF;
  ELSIF p_new_status IN ('ordered', 'confirmed') AND v_po.purchase_request_id IS NOT NULL THEN
    -- PO now exists as an order: move the request out of pending/approved.
    SELECT * INTO v_pr
    FROM public.purchase_requests
    WHERE id = v_po.purchase_request_id
    FOR UPDATE;

    IF FOUND AND v_pr.status IN ('pending', 'approved') THEN
      UPDATE public.purchase_requests
      SET status = 'purchased',
          purchased_at = COALESCE(purchased_at, NOW()),
          updated_at = NOW()
      WHERE id = v_pr.id;
    END IF;
  END IF;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id, user_id, user_name, action, description, metadata
  ) VALUES (
    v_po.branch_id,
    auth.uid(),
    v_user_name,
    'PO_STATUS_CHANGED',
    'PO ' || v_po.po_number || ' status: ' || v_po.status || ' -> ' || p_new_status,
    jsonb_build_object(
      'po_id', p_po_id,
      'po_number', v_po.po_number,
      'old_status', v_po.status,
      'new_status', p_new_status
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'status', p_new_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_po_status(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_po_status(UUID, TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. RPC: create_purchase_order
--    Adds optional p_po_number while keeping 7-argument calls working.
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.create_purchase_order(UUID, UUID, INT, NUMERIC, NUMERIC, DATE, TEXT);

CREATE OR REPLACE FUNCTION public.create_purchase_order(
  p_purchase_request_id UUID,
  p_supplier_id UUID,
  p_quantity INT,
  p_unit_price NUMERIC DEFAULT 0,
  p_tax_percent NUMERIC DEFAULT 0,
  p_expected_delivery_date DATE DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_po_number TEXT DEFAULT NULL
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
  v_total_ordered INT;
  v_other_received INT;
  v_remaining INT;
  v_user_name TEXT;
BEGIN
  IF public.get_current_user_role() NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can create purchase orders';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_pr
  FROM public.purchase_requests
  WHERE id = p_purchase_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found (id: %)', p_purchase_request_id;
  END IF;

  IF NOT public.purchase_user_can_access_branch(v_pr.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_pr.status NOT IN ('pending', 'approved', 'purchased') THEN
    RAISE EXCEPTION 'Purchase request cannot be converted to a purchase order in status %', v_pr.status;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.suppliers
    WHERE id = p_supplier_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Supplier not found or inactive (id: %)', p_supplier_id;
  END IF;

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Order quantity must be greater than 0';
  END IF;

  IF p_unit_price IS NULL OR p_unit_price < 0 THEN
    RAISE EXCEPTION 'Purchase rate must be 0 or greater';
  END IF;

  IF COALESCE(p_tax_percent, 0) < 0 OR COALESCE(p_tax_percent, 0) > 100 THEN
    RAISE EXCEPTION 'Tax percent must be between 0 and 100';
  END IF;

  IF p_expected_delivery_date IS NOT NULL AND p_expected_delivery_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'Expected delivery date cannot be in the past';
  END IF;

  -- Remaining requested quantity = requested - active PO quantities - receipts
  -- already posted without an active PO (PR-direct or cancelled-PO receipts).
  SELECT COALESCE(SUM(quantity), 0)
  INTO v_total_ordered
  FROM public.purchase_orders
  WHERE purchase_request_id = p_purchase_request_id
    AND status <> 'cancelled';

  SELECT COALESCE(SUM(r.quantity_received), 0)
  INTO v_other_received
  FROM public.raw_material_receipts r
  LEFT JOIN public.purchase_orders po ON po.id = r.purchase_order_id
  WHERE r.purchase_request_id = p_purchase_request_id
    AND r.status = 'confirmed'
    AND (r.purchase_order_id IS NULL OR po.status = 'cancelled');

  v_remaining := v_pr.quantity - v_total_ordered - v_other_received;

  IF v_remaining <= 0 THEN
    RAISE EXCEPTION 'Purchase request is already fully covered by purchase orders/receipts';
  END IF;

  IF p_quantity > v_remaining THEN
    RAISE EXCEPTION 'Order quantity (%) exceeds remaining to order (%)', p_quantity, v_remaining;
  END IF;

  v_po_number := NULLIF(btrim(COALESCE(p_po_number, '')), '');

  IF v_po_number IS NULL THEN
    v_po_number := public.generate_po_number();
  ELSE
    IF length(v_po_number) > 64 THEN
      RAISE EXCEPTION 'PO number must be 64 characters or less';
    END IF;
    IF v_po_number !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$' THEN
      RAISE EXCEPTION 'PO number may only contain letters, numbers, dot, dash, slash and underscore';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.purchase_orders
      WHERE lower(po_number) = lower(v_po_number)
    ) THEN
      RAISE EXCEPTION 'Purchase order number already exists: %', v_po_number;
    END IF;
  END IF;

  v_total := ROUND(p_quantity * p_unit_price * (1 + COALESCE(p_tax_percent, 0) / 100.0), 2);

  INSERT INTO public.purchase_orders (
    po_number, branch_id, supplier_id, purchase_request_id,
    raw_material_id, quantity, unit, unit_price, tax_percent,
    total_amount, expected_delivery_date, notes, status, created_by
  ) VALUES (
    v_po_number, v_pr.branch_id, p_supplier_id, p_purchase_request_id,
    v_pr.raw_material_id, p_quantity, v_pr.unit, p_unit_price, COALESCE(p_tax_percent, 0),
    v_total, p_expected_delivery_date, NULLIF(btrim(COALESCE(p_notes, '')), ''),
    'draft', auth.uid()
  ) RETURNING id INTO v_po_id;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id, user_id, user_name, action, description, metadata
  ) VALUES (
    v_pr.branch_id,
    auth.uid(),
    v_user_name,
    'PURCHASE_ORDER_CREATED',
    'Purchase Order ' || v_po_number || ' created',
    jsonb_build_object(
      'po_id', v_po_id,
      'po_number', v_po_number,
      'purchase_request_id', p_purchase_request_id,
      'supplier_id', p_supplier_id,
      'quantity', p_quantity,
      'unit_price', p_unit_price,
      'tax_percent', COALESCE(p_tax_percent, 0),
      'total_amount', v_total
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'po_id', v_po_id,
    'po_number', v_po_number,
    'status', 'draft',
    'supplier_id', p_supplier_id,
    'quantity', p_quantity,
    'total_amount', v_total,
    'remaining_to_order', v_remaining - p_quantity
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_purchase_order(UUID, UUID, INT, NUMERIC, NUMERIC, DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase_order(UUID, UUID, INT, NUMERIC, NUMERIC, DATE, TEXT, TEXT) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 10. RLS tightening (write policies gain branch checks; ledger reads scoped)
-- ----------------------------------------------------------------------------

ALTER TABLE public.purchase_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_material_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_inventory ENABLE ROW LEVEL SECURITY;

-- purchase_requests
DROP POLICY IF EXISTS "purchase_requests_insert_purchase_manager" ON public.purchase_requests;
DROP POLICY IF EXISTS "purchase_requests_update_purchase_manager" ON public.purchase_requests;

CREATE POLICY "purchase_requests_insert_purchase_manager"
  ON public.purchase_requests FOR INSERT TO authenticated
  WITH CHECK (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  );

CREATE POLICY "purchase_requests_update_purchase_manager"
  ON public.purchase_requests FOR UPDATE TO authenticated
  USING (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  )
  WITH CHECK (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  );

-- purchase_orders
DROP POLICY IF EXISTS "purchase_orders_insert_purchase_manager" ON public.purchase_orders;
DROP POLICY IF EXISTS "purchase_orders_update_purchase_manager_accounts" ON public.purchase_orders;

CREATE POLICY "purchase_orders_insert_purchase_manager"
  ON public.purchase_orders FOR INSERT TO authenticated
  WITH CHECK (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  );

CREATE POLICY "purchase_orders_update_purchase_manager_accounts"
  ON public.purchase_orders FOR UPDATE TO authenticated
  USING (
    get_current_user_role() IN ('purchase', 'manager', 'accounts')
    AND public.purchase_user_can_access_branch(branch_id)
  )
  WITH CHECK (
    get_current_user_role() IN ('purchase', 'manager', 'accounts')
    AND public.purchase_user_can_access_branch(branch_id)
  );

-- raw_material_receipts
DROP POLICY IF EXISTS "raw_material_receipts_insert_purchase_manager" ON public.raw_material_receipts;
DROP POLICY IF EXISTS "raw_material_receipts_update_purchase_manager" ON public.raw_material_receipts;

CREATE POLICY "raw_material_receipts_insert_purchase_manager"
  ON public.raw_material_receipts FOR INSERT TO authenticated
  WITH CHECK (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  );

CREATE POLICY "raw_material_receipts_update_purchase_manager"
  ON public.raw_material_receipts FOR UPDATE TO authenticated
  USING (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  )
  WITH CHECK (
    get_current_user_role() IN ('purchase', 'manager')
    AND public.purchase_user_can_access_branch(branch_id)
  );

-- purchase_bills (direct writes remain accounts-only and branch-scoped;
-- purchase/manager record bills through record_purchase_order_bill RPC)
DROP POLICY IF EXISTS "Accounts full access on purchase_bills" ON public.purchase_bills;
DROP POLICY IF EXISTS "purchase_bills_insert_accounts" ON public.purchase_bills;
DROP POLICY IF EXISTS "purchase_bills_update_accounts" ON public.purchase_bills;

CREATE POLICY "purchase_bills_insert_accounts"
  ON public.purchase_bills FOR INSERT TO authenticated
  WITH CHECK (
    get_current_user_role() = 'accounts'
    AND public.purchase_user_can_access_branch(branch_id)
  );

CREATE POLICY "purchase_bills_update_accounts"
  ON public.purchase_bills FOR UPDATE TO authenticated
  USING (
    get_current_user_role() = 'accounts'
    AND public.purchase_user_can_access_branch(branch_id)
  )
  WITH CHECK (
    get_current_user_role() = 'accounts'
    AND public.purchase_user_can_access_branch(branch_id)
  );

-- inventory_logs: branch-scoped read (manager sees all branches, others own branch)
DROP POLICY IF EXISTS "inventory_logs_select_auth" ON public.inventory_logs;
DROP POLICY IF EXISTS "Allow all authenticated read inventory_logs" ON public.inventory_logs;
DROP POLICY IF EXISTS "Allow all authenticated insert inventory_logs" ON public.inventory_logs;

CREATE POLICY "inventory_logs_select_auth"
  ON public.inventory_logs FOR SELECT TO authenticated
  USING (
    get_current_user_role() = 'manager'
    OR branch_id = user_branch_id()
  );

-- raw_inventory: branch-scoped read (writes via SECURITY DEFINER RPCs only)
DROP POLICY IF EXISTS "raw_inventory_select_auth" ON public.raw_inventory;
DROP POLICY IF EXISTS "All authenticated can read raw inventory" ON public.raw_inventory;
DROP POLICY IF EXISTS "All authenticated can insert raw inventory" ON public.raw_inventory;
DROP POLICY IF EXISTS "All authenticated can update raw inventory" ON public.raw_inventory;

CREATE POLICY "raw_inventory_select_auth"
  ON public.raw_inventory FOR SELECT TO authenticated
  USING (
    get_current_user_role() = 'manager'
    OR branch_id = user_branch_id()
  );

-- ----------------------------------------------------------------------------
-- 11. Private supplier bill document storage
--     Path layout: <branch_id>/<purchase_order_id>/<file>
--     Legacy bucket-wide policies are removed; only role + branch scoped,
--     PO-verified paths are allowed. If the migration role is not the storage
--     owner the old policies stay and a WARNING is raised for manual follow-up.
-- ----------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public)
VALUES ('supplier-invoices', 'supplier-invoices', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DO $storage$
DECLARE
  v_is_owner BOOLEAN;
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE WARNING 'storage.objects is missing; skipping supplier-invoices storage policies.';
    RETURN;
  END IF;

  IF to_regprocedure('public.purchase_user_can_access_branch(uuid)') IS NULL
     OR to_regprocedure('public.purchase_safe_uuid(text)') IS NULL THEN
    RAISE WARNING 'Purchase helper functions are missing; skipping supplier-invoices storage policies.';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname = 'objects'
      AND (
        c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        OR EXISTS (
          SELECT 1 FROM pg_roles r WHERE r.rolname = current_user AND r.rolsuper
        )
      )
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    RAISE WARNING
      'Purchase supplier-invoices storage policies were NOT applied: current role cannot CREATE POLICY on storage.objects. Re-run the storage policy section as the storage owner.';
    RETURN;
  END IF;

  EXECUTE 'DROP POLICY IF EXISTS "Accounts can upload supplier invoices" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Accounts can update supplier invoices" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Accounts can delete supplier invoices" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Authenticated can read supplier invoices" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS purchase_supplier_invoices_select ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS purchase_supplier_invoices_insert ON storage.objects';

  EXECUTE $policy$
    CREATE POLICY purchase_supplier_invoices_select ON storage.objects
      FOR SELECT TO authenticated
      USING (
        bucket_id = 'supplier-invoices'
        AND public.get_current_user_role() IN ('purchase', 'manager', 'accounts')
        AND public.purchase_user_can_access_branch(
          public.purchase_safe_uuid((storage.foldername(name))[1])
        )
      )
  $policy$;

  EXECUTE $policy$
    CREATE POLICY purchase_supplier_invoices_insert ON storage.objects
      FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'supplier-invoices'
        AND array_length(storage.foldername(name), 1) = 2
        AND lower(name) ~ '\.(pdf|jpg|jpeg|png|webp)$'
        AND public.get_current_user_role() IN ('purchase', 'manager', 'accounts')
        AND public.purchase_user_can_access_branch(
          public.purchase_safe_uuid((storage.foldername(name))[1])
        )
        AND EXISTS (
          SELECT 1
          FROM public.purchase_orders po
          WHERE po.id = public.purchase_safe_uuid((storage.foldername(name))[2])
            AND po.branch_id = public.purchase_safe_uuid((storage.foldername(name))[1])
            AND po.status <> 'cancelled'
        )
      )
  $policy$;

  RAISE NOTICE 'Purchase supplier-invoices storage policies applied.';
END
$storage$;

-- ----------------------------------------------------------------------------
-- Done. No historical rows were deleted or rewritten.
-- ----------------------------------------------------------------------------
