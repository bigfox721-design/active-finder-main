-- Multi-item Purchase Orders with one supplier and one order-level bill.
--
-- Additive and backward compatible:
--   * legacy single-material purchase orders keep using their existing columns
--   * new orders store material rows in purchase_order_items
--   * one supplier and one supplier bill belong to the purchase order header
--   * Update Stock posts every material row once, atomically and idempotently
--   * existing Goods Receipt / single-item detail flow is left intact

-- ---------------------------------------------------------------------------
-- 1. Purchase order header extensions
-- ---------------------------------------------------------------------------
ALTER TABLE public.purchase_orders
  ALTER COLUMN purchase_request_id DROP NOT NULL,
  ALTER COLUMN raw_material_id DROP NOT NULL,
  ALTER COLUMN quantity DROP NOT NULL,
  ALTER COLUMN unit DROP NOT NULL;

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS stock_posted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stock_posted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 2. Purchase order material rows
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.purchase_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL DEFAULT 'pcs',
  stock_posted_at TIMESTAMPTZ,
  stock_posted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_order_items_order_material_uq UNIQUE (purchase_order_id, raw_material_id)
);

CREATE INDEX IF NOT EXISTS idx_purchase_order_items_order
  ON public.purchase_order_items(purchase_order_id);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_material
  ON public.purchase_order_items(raw_material_id);

ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.purchase_order_items FROM anon, authenticated;
GRANT SELECT ON public.purchase_order_items TO authenticated;
GRANT ALL ON public.purchase_order_items TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Branch/role helpers (self-contained for databases where later purchase
--    workflow migrations have not yet been applied)
-- ---------------------------------------------------------------------------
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

REVOKE ALL ON FUNCTION public.purchase_user_can_access_branch(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_user_can_access_branch(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.purchase_current_branch_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN u.role = 'manager' THEN (
      SELECT s.selected_branch_id
      FROM public.user_branch_selection s
      WHERE s.user_id = u.id
    )
    ELSE u.branch_id
  END
  FROM public.users u
  WHERE u.id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.purchase_current_branch_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_current_branch_id() TO authenticated, service_role;

DROP POLICY IF EXISTS "purchase_order_items_select" ON public.purchase_order_items;
CREATE POLICY "purchase_order_items_select"
  ON public.purchase_order_items FOR SELECT TO authenticated
  USING (
    public.get_current_user_role() IN ('purchase', 'manager', 'accounts')
    AND public.purchase_user_can_access_branch((
      SELECT po.branch_id
      FROM public.purchase_orders po
      WHERE po.id = purchase_order_id
    ))
  );

-- Backfill one item row for every legacy single-material purchase order.
INSERT INTO public.purchase_order_items (
  purchase_order_id,
  raw_material_id,
  quantity,
  unit,
  stock_posted_at
)
SELECT
  po.id,
  po.raw_material_id,
  po.quantity,
  COALESCE(NULLIF(btrim(po.unit), ''), 'pcs'),
  CASE WHEN po.status = 'fully_received' THEN COALESCE(po.updated_at, po.created_at) END
FROM public.purchase_orders po
WHERE po.raw_material_id IS NOT NULL
  AND po.quantity IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.purchase_order_items i
    WHERE i.purchase_order_id = po.id
      AND i.raw_material_id = po.raw_material_id
  );

-- ---------------------------------------------------------------------------
-- 4. Order-level bill support
--    New multi-item orders use one bill per PO with raw_material_id = NULL.
--    Legacy single-material bills keep their raw_material_id.
-- ---------------------------------------------------------------------------
ALTER TABLE public.purchase_bills
  ALTER COLUMN raw_material_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_bills_order_level_po
  ON public.purchase_bills(purchase_order_id)
  WHERE raw_material_id IS NULL;

-- ---------------------------------------------------------------------------
-- 5. Inventory ledger item references and duplicate-posting guard
-- ---------------------------------------------------------------------------
ALTER TABLE public.inventory_logs
  ADD COLUMN IF NOT EXISTS purchase_order_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_bill_id UUID REFERENCES public.purchase_bills(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_order_item_id UUID REFERENCES public.purchase_order_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_logs_purchase_order
  ON public.inventory_logs(purchase_order_id);
CREATE INDEX IF NOT EXISTS idx_inventory_logs_purchase_bill
  ON public.inventory_logs(purchase_bill_id);
CREATE INDEX IF NOT EXISTS idx_inventory_logs_purchase_order_item
  ON public.inventory_logs(purchase_order_item_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_logs_purchase_order_item
  ON public.inventory_logs(purchase_order_item_id)
  WHERE purchase_order_item_id IS NOT NULL
    AND change_type = 'PURCHASE_RECEIPT';

-- ---------------------------------------------------------------------------
-- 6. RPC: Create multi-item purchase order (one supplier, many materials)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_purchase_order_with_items(UUID, JSONB, DATE, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.create_purchase_order_with_items(
  p_supplier_id UUID,
  p_items JSONB,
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
  v_role TEXT;
  v_branch_id UUID;
  v_po_id UUID;
  v_po_number TEXT;
  v_input_po_number TEXT;
  v_supplier RECORD;
  v_item JSONB;
  v_raw_material_id UUID;
  v_quantity INTEGER;
  v_unit TEXT;
  v_seen_materials UUID[] := ARRAY[]::UUID[];
  v_item_count INTEGER := 0;
  v_total_quantity BIGINT := 0;
  v_user_name TEXT;
BEGIN
  v_role := public.get_current_user_role();
  IF v_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can create purchase orders';
  END IF;

  PERFORM public.assert_not_maintenance();

  SELECT * INTO v_supplier
  FROM public.suppliers
  WHERE id = p_supplier_id
    AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier not found or inactive';
  END IF;

  v_branch_id := public.purchase_current_branch_id();
  IF v_branch_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.branches WHERE id = v_branch_id
  ) THEN
    RAISE EXCEPTION 'No active branch selected. Select a branch before creating a purchase order.';
  END IF;

  IF p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one raw material to the purchase order';
  END IF;

  IF jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'A purchase order can contain at most 100 raw materials';
  END IF;

  IF p_expected_delivery_date IS NOT NULL
     AND p_expected_delivery_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'Expected delivery date cannot be in the past';
  END IF;

  v_input_po_number := NULLIF(btrim(COALESCE(p_po_number, '')), '');
  IF v_input_po_number IS NOT NULL THEN
    IF length(v_input_po_number) > 64 THEN
      RAISE EXCEPTION 'PO number must be 64 characters or less';
    END IF;
    IF v_input_po_number !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$' THEN
      RAISE EXCEPTION 'PO number may only contain letters, numbers, dot, dash, slash and underscore';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.purchase_orders
      WHERE lower(po_number) = lower(v_input_po_number)
    ) THEN
      RAISE EXCEPTION 'Purchase order number already exists: %', v_input_po_number;
    END IF;
    v_po_number := v_input_po_number;
  ELSE
    -- Serialize auto-number generation to avoid two simultaneous POs receiving
    -- the same generated number.
    PERFORM pg_advisory_xact_lock(hashtext('purchase_orders_po_number'));
    v_po_number := public.generate_po_number();
  END IF;

  INSERT INTO public.purchase_orders (
    po_number,
    branch_id,
    supplier_id,
    purchase_request_id,
    raw_material_id,
    quantity,
    unit,
    unit_price,
    tax_percent,
    total_amount,
    expected_delivery_date,
    notes,
    status,
    received_qty,
    created_by
  ) VALUES (
    v_po_number,
    v_branch_id,
    p_supplier_id,
    NULL,
    NULL,
    NULL,
    NULL,
    0,
    0,
    0,
    p_expected_delivery_date,
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    'draft',
    0,
    auth.uid()
  )
  RETURNING id INTO v_po_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Each material row must be a valid object';
    END IF;

    BEGIN
      v_raw_material_id := NULLIF(btrim(COALESCE(v_item ->> 'raw_material_id', '')), '')::UUID;
    EXCEPTION
      WHEN others THEN
        RAISE EXCEPTION 'Each material row must have a valid raw material';
    END;

    IF v_raw_material_id IS NULL THEN
      RAISE EXCEPTION 'Each material row must have a valid raw material';
    END IF;

    IF COALESCE(v_item ->> 'quantity', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Quantity must be a positive whole number for every material';
    END IF;

    v_quantity := (v_item ->> 'quantity')::INTEGER;
    IF v_quantity <= 0 THEN
      RAISE EXCEPTION 'Quantity must be greater than 0 for every material';
    END IF;

    IF v_raw_material_id = ANY(v_seen_materials) THEN
      RAISE EXCEPTION 'The same raw material cannot be added twice to one purchase order';
    END IF;
    v_seen_materials := array_append(v_seen_materials, v_raw_material_id);

    SELECT COALESCE(NULLIF(btrim(unit), ''), 'pcs')
    INTO v_unit
    FROM public.raw_materials
    WHERE id = v_raw_material_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Raw material not found';
    END IF;

    INSERT INTO public.purchase_order_items (
      purchase_order_id,
      raw_material_id,
      quantity,
      unit
    ) VALUES (
      v_po_id,
      v_raw_material_id,
      v_quantity,
      v_unit
    );

    v_item_count := v_item_count + 1;
    v_total_quantity := v_total_quantity + v_quantity;
  END LOOP;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'Add at least one raw material to the purchase order';
  END IF;

  IF v_total_quantity > 2147483647 THEN
    RAISE EXCEPTION 'Total quantity is too large';
  END IF;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id,
    action,
    description,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_branch_id,
    'PURCHASE_ORDER_CREATED',
    'Purchase Order ' || v_po_number || ' created with ' || v_item_count || ' material(s)',
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'po_id', v_po_id,
      'po_number', v_po_number,
      'supplier_id', p_supplier_id,
      'item_count', v_item_count,
      'total_quantity', v_total_quantity
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'po_id', v_po_id,
    'po_number', v_po_number,
    'item_count', v_item_count,
    'total_quantity', v_total_quantity
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_purchase_order_with_items(UUID, JSONB, DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase_order_with_items(UUID, JSONB, DATE, TEXT, TEXT) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. RPC: Record one order-level supplier bill (does NOT update stock)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.record_multi_item_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.record_multi_item_purchase_order_bill(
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
  v_role TEXT;
  v_po RECORD;
  v_bill_id UUID;
  v_bill_number TEXT;
  v_supplier_bill_number TEXT;
  v_document_path TEXT;
  v_remarks TEXT;
  v_item_count INTEGER;
  v_total_quantity BIGINT;
  v_user_name TEXT;
BEGIN
  v_role := public.get_current_user_role();
  IF v_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can record supplier bills for purchase orders';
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

  IF v_po.raw_material_id IS NOT NULL THEN
    RAISE EXCEPTION 'This purchase order uses the legacy single-material bill workflow';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Supplier bills cannot be recorded for a cancelled purchase order';
  END IF;

  IF v_po.stock_posted_at IS NOT NULL OR v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'Stock has already been updated for this purchase order';
  END IF;

  SELECT COUNT(*), COALESCE(SUM(quantity), 0)
  INTO v_item_count, v_total_quantity
  FROM public.purchase_order_items
  WHERE purchase_order_id = p_po_id;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'Purchase order has no material rows';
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
  IF p_bill_amount > 999999999999.99 THEN
    RAISE EXCEPTION 'Bill amount is too large';
  END IF;

  v_document_path := btrim(COALESCE(p_document_path, ''));
  IF v_document_path = '' THEN
    RAISE EXCEPTION 'Bill document is required';
  END IF;
  IF position('..' IN v_document_path) > 0
     OR position('\' IN v_document_path) > 0
     OR left(v_document_path, 1) = '/' THEN
    RAISE EXCEPTION 'Bill document path is invalid';
  END IF;
  IF v_document_path NOT LIKE (v_po.branch_id::TEXT || '/' || v_po.id::TEXT || '/%') THEN
    RAISE EXCEPTION 'Bill document must be stored inside this purchase order folder';
  END IF;
  IF lower(v_document_path) !~ '\.(pdf|jpg|jpeg|png|webp)$' THEN
    RAISE EXCEPTION 'Bill document must be a PDF or image file (PDF, JPG, JPEG, PNG, WEBP)';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.purchase_bills b
    WHERE b.supplier_id = v_po.supplier_id
      AND lower(btrim(b.supplier_invoice_number)) = lower(v_supplier_bill_number)
  ) THEN
    RAISE EXCEPTION 'A supplier bill with number % already exists for this supplier', v_supplier_bill_number;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.purchase_bills b
    WHERE b.purchase_order_id = p_po_id
      AND b.raw_material_id IS NULL
  ) THEN
    RAISE EXCEPTION 'A supplier bill is already recorded for this purchase order';
  END IF;

  v_remarks := NULLIF(btrim(COALESCE(p_remarks, '')), '');
  PERFORM pg_advisory_xact_lock(hashtext('purchase_bills_bill_number'));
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
    created_by,
    invoiced_qty
  ) VALUES (
    v_bill_number,
    v_po.branch_id,
    v_po.id,
    v_po.supplier_id,
    NULL,
    v_supplier_bill_number,
    p_bill_date,
    p_bill_amount,
    0,
    p_bill_amount,
    v_document_path,
    v_remarks,
    'draft',
    auth.uid(),
    LEAST(v_total_quantity, 2147483647)::INTEGER
  )
  RETURNING id INTO v_bill_id;

  UPDATE public.purchase_orders
  SET total_amount = p_bill_amount,
      updated_at = NOW()
  WHERE id = v_po.id;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id,
    action,
    description,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_po.branch_id,
    'PURCHASE_BILL_RECORDED',
    'Supplier bill ' || v_supplier_bill_number || ' recorded for PO ' || v_po.po_number,
    auth.uid(),
    v_user_name,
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

REVOKE ALL ON FUNCTION public.record_multi_item_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_multi_item_purchase_order_bill(UUID, TEXT, DATE, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. RPC: Update stock for every item in a purchase order (atomic + idempotent)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.update_multi_item_purchase_order_stock(UUID);

CREATE OR REPLACE FUNCTION public.update_multi_item_purchase_order_stock(
  p_po_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_po RECORD;
  v_bill RECORD;
  v_item RECORD;
  v_item_count INTEGER;
  v_stock_before NUMERIC;
  v_stock_after NUMERIC;
  v_ledger_id UUID;
  v_results JSONB := '[]'::JSONB;
  v_user_name TEXT;
BEGIN
  v_role := public.get_current_user_role();
  IF v_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can update purchase stock';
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

  IF v_po.raw_material_id IS NOT NULL THEN
    RAISE EXCEPTION 'This purchase order uses the legacy single-material stock workflow';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled purchase orders cannot update stock';
  END IF;

  -- Idempotency: an already-posted order never increases stock again.
  IF v_po.stock_posted_at IS NOT NULL OR v_po.status = 'fully_received' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_posted', true,
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'message', 'Stock was already updated for this purchase order'
    );
  END IF;

  IF v_po.status <> 'draft' THEN
    RAISE EXCEPTION 'Purchase order cannot update stock in status %', v_po.status;
  END IF;

  SELECT COUNT(*) INTO v_item_count
  FROM public.purchase_order_items
  WHERE purchase_order_id = p_po_id;

  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'Purchase order has no material rows';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.purchase_order_items
    WHERE purchase_order_id = p_po_id
      AND stock_posted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Purchase order items are in an inconsistent stock-posted state';
  END IF;

  SELECT * INTO v_bill
  FROM public.purchase_bills
  WHERE purchase_order_id = p_po_id
    AND raw_material_id IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload the supplier bill before updating stock';
  END IF;

  IF v_bill.branch_id IS DISTINCT FROM v_po.branch_id
     OR v_bill.supplier_id IS DISTINCT FROM v_po.supplier_id THEN
    RAISE EXCEPTION 'Supplier bill does not match this purchase order';
  END IF;

  IF btrim(COALESCE(v_bill.supplier_invoice_number, '')) = ''
     OR v_bill.supplier_invoice_date IS NULL
     OR COALESCE(v_bill.invoice_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Supplier bill is missing required bill details';
  END IF;

  IF btrim(COALESCE(v_bill.invoice_document_url, '')) = '' THEN
    RAISE EXCEPTION 'Supplier bill document is required before updating stock';
  END IF;

  -- Lock all rows in deterministic material order and update each raw material
  -- exactly once.
  FOR v_item IN
    SELECT
      i.id,
      i.raw_material_id,
      i.quantity,
      COALESCE(NULLIF(btrim(i.unit), ''), NULLIF(btrim(rm.unit), ''), 'pcs') AS unit,
      rm.name AS material_name
    FROM public.purchase_order_items i
    JOIN public.raw_materials rm ON rm.id = i.raw_material_id
    WHERE i.purchase_order_id = p_po_id
    ORDER BY i.raw_material_id
    FOR UPDATE OF i
  LOOP
    IF EXISTS (
      SELECT 1
      FROM public.inventory_logs
      WHERE purchase_order_item_id = v_item.id
        AND change_type = 'PURCHASE_RECEIPT'
    ) THEN
      RAISE EXCEPTION 'Stock ledger entry already exists for material %; refusing duplicate stock update',
        v_item.material_name;
    END IF;

    INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
    VALUES (v_item.raw_material_id, v_po.branch_id, v_item.quantity)
    ON CONFLICT (raw_material_id, branch_id)
    DO UPDATE SET
      quantity = public.raw_material_stock.quantity + EXCLUDED.quantity,
      updated_at = NOW()
    RETURNING quantity INTO v_stock_after;

    v_stock_before := v_stock_after - v_item.quantity;

    -- Keep legacy raw_inventory in sync.
    INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
    VALUES (v_po.branch_id, v_item.raw_material_id, v_item.quantity)
    ON CONFLICT (branch_id, raw_material_id)
    DO UPDATE SET
      quantity = public.raw_inventory.quantity + EXCLUDED.quantity,
      updated_at = NOW();

    INSERT INTO public.inventory_logs (
      raw_material_id,
      branch_id,
      change_type,
      quantity_change,
      previous_stock,
      new_stock,
      reference_id,
      reference_type,
      notes,
      created_by,
      purchase_order_id,
      purchase_bill_id,
      purchase_order_item_id
    ) VALUES (
      v_item.raw_material_id,
      v_po.branch_id,
      'PURCHASE_RECEIPT',
      v_item.quantity,
      v_stock_before::INTEGER,
      v_stock_after::INTEGER,
      v_po.id::TEXT,
      'PURCHASE_ORDER',
      'PO ' || v_po.po_number
        || ' | Bill ' || v_bill.supplier_invoice_number
        || ' | ' || v_item.material_name,
      auth.uid(),
      v_po.id,
      v_bill.id,
      v_item.id
    )
    RETURNING id INTO v_ledger_id;

    UPDATE public.purchase_order_items
    SET stock_posted_at = NOW(),
        stock_posted_by = auth.uid()
    WHERE id = v_item.id;

    v_results := v_results || jsonb_build_array(
      jsonb_build_object(
        'item_id', v_item.id,
        'raw_material_id', v_item.raw_material_id,
        'raw_material_name', v_item.material_name,
        'quantity', v_item.quantity,
        'unit', v_item.unit,
        'stock_before', v_stock_before,
        'stock_after', v_stock_after,
        'ledger_id', v_ledger_id
      )
    );
  END LOOP;

  UPDATE public.purchase_orders
  SET status = 'fully_received',
      stock_posted_at = NOW(),
      stock_posted_by = auth.uid(),
      updated_at = NOW()
  WHERE id = v_po.id;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id,
    action,
    description,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_po.branch_id,
    'PURCHASE_STOCK_UPDATED',
    'Stock updated for PO ' || v_po.po_number || ' (' || v_item_count || ' material(s))',
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'po_id', v_po.id,
      'po_number', v_po.po_number,
      'bill_id', v_bill.id,
      'supplier_bill_number', v_bill.supplier_invoice_number,
      'item_count', v_item_count,
      'items', v_results
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_posted', false,
    'po_id', v_po.id,
    'po_number', v_po.po_number,
    'bill_id', v_bill.id,
    'supplier_bill_number', v_bill.supplier_invoice_number,
    'item_count', v_item_count,
    'items', v_results,
    'message', 'Stock updated for ' || v_item_count || ' material(s)'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_multi_item_purchase_order_stock(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_multi_item_purchase_order_stock(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. RPC: Cancel a multi-item purchase order before stock is updated
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cancel_multi_item_purchase_order(UUID);

CREATE OR REPLACE FUNCTION public.cancel_multi_item_purchase_order(
  p_po_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_po RECORD;
  v_user_name TEXT;
BEGIN
  v_role := public.get_current_user_role();
  IF v_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase or manager role can cancel purchase orders';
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

  IF v_po.raw_material_id IS NOT NULL THEN
    RAISE EXCEPTION 'This purchase order uses the legacy single-material workflow';
  END IF;

  IF v_po.status = 'cancelled' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_cancelled', true,
      'po_id', v_po.id,
      'status', 'cancelled'
    );
  END IF;

  IF v_po.stock_posted_at IS NOT NULL OR v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'Stock has already been updated for this purchase order and it cannot be cancelled';
  END IF;

  UPDATE public.purchase_orders
  SET status = 'cancelled',
      updated_at = NOW()
  WHERE id = v_po.id;

  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  INSERT INTO public.activity_logs (
    branch_id,
    action,
    description,
    user_id,
    user_name,
    metadata
  ) VALUES (
    v_po.branch_id,
    'PURCHASE_ORDER_CANCELLED',
    'Purchase Order ' || v_po.po_number || ' cancelled',
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'po_id', v_po.id,
      'po_number', v_po.po_number
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_cancelled', false,
    'po_id', v_po.id,
    'po_number', v_po.po_number,
    'status', 'cancelled'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_multi_item_purchase_order(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_multi_item_purchase_order(UUID) TO authenticated, service_role;
