-- Process 15: Connect Purchase Request to Supplier and Purchase Orders
-- Adds suppliers, purchase_orders, PO lifecycle RPCs, and PO-based goods receipt.

-- ════════════════════════════════════════════════════════════════
-- 1. SUPPLIERS TABLE
-- ════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  gst_number TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_suppliers_status ON public.suppliers(status);
CREATE INDEX IF NOT EXISTS idx_suppliers_name ON public.suppliers(name);

DROP TRIGGER IF EXISTS trg_suppliers_updated_at ON public.suppliers;
CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all suppliers" ON public.suppliers;
CREATE POLICY "auth all suppliers" ON public.suppliers
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ════════════════════════════════════════════════════════════════
-- 2. PURCHASE ORDERS TABLE
-- ════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number TEXT NOT NULL UNIQUE,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  purchase_request_id UUID NOT NULL REFERENCES public.purchase_requests(id) ON DELETE RESTRICT,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
  quantity INT NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL DEFAULT 'kg',
  unit_price NUMERIC(12,2) DEFAULT 0,
  tax_percent NUMERIC(5,2) DEFAULT 0,
  total_amount NUMERIC(14,2) DEFAULT 0,
  expected_delivery_date DATE,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'confirmed', 'partially_received', 'fully_received', 'cancelled')),
  received_qty INT NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON public.purchase_orders(status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_branch ON public.purchase_orders(branch_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier ON public.purchase_orders(supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_pr ON public.purchase_orders(purchase_request_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_material ON public.purchase_orders(raw_material_id);

DROP TRIGGER IF EXISTS trg_purchase_orders_updated_at ON public.purchase_orders;
CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all purchase_orders" ON public.purchase_orders;
CREATE POLICY "auth all purchase_orders" ON public.purchase_orders
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ════════════════════════════════════════════════════════════════
-- 3. ADD purchase_order_id TO raw_material_receipts (nullable for backward compat)
-- ════════════════════════════════════════════════════════════════
ALTER TABLE public.raw_material_receipts
  ADD COLUMN IF NOT EXISTS purchase_order_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_raw_material_receipts_po ON public.raw_material_receipts(purchase_order_id);

-- ════════════════════════════════════════════════════════════════
-- 4. RPC: Generate next PO number
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.generate_po_number()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_year TEXT;
  v_next INT;
  v_po_number TEXT;
BEGIN
  v_year := TO_CHAR(NOW(), 'YYYY');

  SELECT COALESCE(MAX(
    (regexp_replace(po_number, '^PO-' || v_year || '-', ''))::INT
  ), 0) + 1
  INTO v_next
  FROM public.purchase_orders
  WHERE po_number LIKE 'PO-' || v_year || '-%';

  v_po_number := 'PO-' || v_year || '-' || LPAD(v_next::TEXT, 4, '0');
  RETURN v_po_number;
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 5. RPC: Create Purchase Order from approved Purchase Request
-- ════════════════════════════════════════════════════════════════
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
  v_po_number TEXT;
  v_total NUMERIC;
  v_po_id UUID;
BEGIN
  -- Fetch the purchase request (must be approved)
  SELECT * INTO v_pr
  FROM public.purchase_requests
  WHERE id = p_purchase_request_id
    AND status = 'approved'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase request not found or not approved (id: %)', p_purchase_request_id;
  END IF;

  -- Validate supplier exists and is active
  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers WHERE id = p_supplier_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Supplier not found or inactive (id: %)', p_supplier_id;
  END IF;

  -- Validate quantity
  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Order quantity must be greater than 0';
  END IF;

  -- Check quantity doesn't exceed PR remaining
  IF p_quantity > (v_pr.quantity - COALESCE(v_pr.received_qty, 0)) THEN
    RAISE EXCEPTION 'Order quantity (%) exceeds remaining quantity (%)', p_quantity, v_pr.quantity - COALESCE(v_pr.received_qty, 0);
  END IF;

  -- Generate PO number
  v_po_number := public.generate_po_number();

  -- Calculate total
  v_total := p_quantity * p_unit_price * (1 + p_tax_percent / 100);

  -- Create the PO
  INSERT INTO public.purchase_orders (
    po_number, branch_id, supplier_id, purchase_request_id,
    raw_material_id, quantity, unit, unit_price, tax_percent,
    total_amount, expected_delivery_date, notes, created_by
  ) VALUES (
    v_po_number, v_pr.branch_id, p_supplier_id, p_purchase_request_id,
    v_pr.raw_material_id, p_quantity, v_pr.unit, p_unit_price, p_tax_percent,
    v_total, p_expected_delivery_date, p_notes, auth.uid()
  ) RETURNING id INTO v_po_id;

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

-- ════════════════════════════════════════════════════════════════
-- 6. RPC: Update PO status (draft → sent → confirmed → cancelled)
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.update_po_status(
  p_po_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_allowed_transitions JSONB;
BEGIN
  -- Valid transitions
  v_allowed_transitions := '{
    "draft": ["sent", "cancelled"],
    "sent": ["confirmed", "cancelled"],
    "confirmed": ["partially_received", "fully_received", "cancelled"],
    "partially_received": ["fully_received", "cancelled"]
  }'::jsonb;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found (id: %)', p_po_id;
  END IF;

  -- Check allowed transition
  IF NOT (v_allowed_transitions ->> v_po.status) ? p_status THEN
    RAISE EXCEPTION 'Cannot transition from "%" to "%"', v_po.status, p_status;
  END IF;

  UPDATE public.purchase_orders
  SET status = p_status, updated_at = NOW()
  WHERE id = p_po_id;

  -- If PO is confirmed, update the purchase_request status to 'purchased'
  IF p_status = 'confirmed' THEN
    UPDATE public.purchase_requests
    SET status = 'purchased', purchased_at = NOW(), updated_at = NOW()
    WHERE id = v_po.purchase_request_id
      AND status = 'approved';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'old_status', v_po.status,
    'new_status', p_status
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 7. RPC: Receive goods against a PO (supports partial receipt)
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
  v_new_received INT;
BEGIN
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
    AND status IN ('confirmed', 'partially_received')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found, not confirmed, or already fully received (id: %)', p_po_id;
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

  v_new_received := v_po.received_qty + p_quantity;

  -- Update raw_material_stock
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (v_po.raw_material_id, v_po.branch_id, p_quantity)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET quantity = public.raw_material_stock.quantity + p_quantity;

  -- Update raw_inventory (legacy)
  INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
  VALUES (v_po.branch_id, v_po.raw_material_id, p_quantity)
  ON CONFLICT (branch_id, raw_material_id)
  DO UPDATE SET quantity = public.raw_inventory.quantity + p_quantity;

  -- Record receipt
  INSERT INTO public.raw_material_receipts (
    branch_id, purchase_request_id, raw_material_id, quantity_received, received_by, notes, purchase_order_id
  ) VALUES (
    v_po.branch_id, v_po.purchase_request_id, v_po.raw_material_id, p_quantity, auth.uid(), p_notes, p_po_id
  );

  -- Update PO received_qty and status
  UPDATE public.purchase_orders
  SET received_qty = v_new_received,
      status = CASE
        WHEN v_new_received >= v_po.quantity THEN 'fully_received'
        ELSE 'partially_received'
      END,
      updated_at = NOW()
  WHERE id = p_po_id;

  -- Also update the parent purchase_request received_qty
  UPDATE public.purchase_requests
  SET received_qty = (
    SELECT COALESCE(SUM(received_qty), 0) FROM public.purchase_orders WHERE purchase_request_id = v_po.purchase_request_id
  ),
  status = CASE
    WHEN (
      SELECT COALESCE(SUM(received_qty), 0) FROM public.purchase_orders WHERE purchase_request_id = v_po.purchase_request_id
    ) >= (SELECT quantity FROM public.purchase_requests WHERE id = v_po.purchase_request_id) THEN 'received'
    ELSE 'purchased'
  END,
  received_at = CASE
    WHEN (
      SELECT COALESCE(SUM(received_qty), 0) FROM public.purchase_orders WHERE purchase_request_id = v_po.purchase_request_id
    ) >= (SELECT quantity FROM public.purchase_requests WHERE id = v_po.purchase_request_id) THEN NOW()
    ELSE received_at
  END,
  updated_at = NOW()
  WHERE id = v_po.purchase_request_id;

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'quantity_received', p_quantity,
    'total_received', v_new_received,
    'remaining', v_po.quantity - v_new_received
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 8. VIEW: Purchase order summary with supplier + material info
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.purchase_order_summary AS
SELECT
  po.id,
  po.po_number,
  po.branch_id,
  po.supplier_id,
  po.purchase_request_id,
  po.raw_material_id,
  po.quantity AS ordered_qty,
  po.unit,
  po.unit_price,
  po.tax_percent,
  po.total_amount,
  po.expected_delivery_date,
  po.notes,
  po.status,
  po.received_qty,
  (po.quantity - po.received_qty) AS remaining_qty,
  po.created_by,
  po.created_at,
  po.updated_at,
  s.name AS supplier_name,
  s.contact_person AS supplier_contact,
  s.phone AS supplier_phone,
  rm.name AS raw_material_name,
  pr.status AS request_status
FROM public.purchase_orders po
JOIN public.suppliers s ON po.supplier_id = s.id
JOIN public.raw_materials rm ON po.raw_material_id = rm.id
JOIN public.purchase_requests pr ON po.purchase_request_id = pr.id
ORDER BY po.created_at DESC;
