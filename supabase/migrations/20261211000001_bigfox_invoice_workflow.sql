-- =============================================================================
-- BIGFOX Sales Order -> Partial Invoice -> Documents -> Customer-Sealed
-- Triplicate Receipt -> Delivery Confirmation -> Automatic Stock Deduction
-- =============================================================================
-- Depends on:
--   20261209000002_bigfox_sales_orders.sql
--   20261209000003_bigfox_sales_order_batch_allocation.sql
--   20260601000000_add_review_features.sql          (public.inventory)
--   20260715000000_add_inventory_logs.sql           (inventory_logs + trigger)
--
-- DESIGN NOTES
--   * A partial invoice is created as a row in the existing
--     bigfox_sales_order_invoice_links table (so the existing remaining-quantity
--     arithmetic keeps working) PLUS a header row in the new
--     bigfox_sales_order_invoices table.
--   * The four PDF types are separate rows in
--     bigfox_sales_order_invoice_documents. Re-uploading a type appends a new
--     version and flips is_current; rows are never deleted or overwritten.
--   * The initial triplicate ("triplicate") and the customer-sealed returned
--     triplicate ("triplicate_sealed") are distinct document types, so the
--     original upload can never be lost.
--   * Stock is deducted ONLY in confirm_bigfox_invoice_triplicate_receipt().
--     That function locks the order, invoice and inventory row, writes the
--     receipt and the movement, and updates public.inventory in ONE
--     transaction. The unique receipt per invoice makes retries idempotent.
--   * Existing stock accounting is reused: public.inventory is updated and the
--     existing trg_inventory_log_changes trigger writes inventory_logs. The
--     app.inventory_change_type setting uses the already-permitted 'sale'
--     value, so no inventory_logs CHECK change is required.
--   * Invoice cancellation NEVER reverses a confirmed stock movement; it is
--     blocked after triplicate confirmation. A reversal must go through the
--     existing separately-authorized stock adjustment workflow.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Extend the existing audit vocabulary (non-destructive)
-- ---------------------------------------------------------------------------
ALTER TABLE public.bigfox_sales_order_audit_events
  DROP CONSTRAINT IF EXISTS bigfox_sales_order_audit_events_entity_type_check;
ALTER TABLE public.bigfox_sales_order_audit_events
  ADD CONSTRAINT bigfox_sales_order_audit_events_entity_type_check
  CHECK (entity_type IN ('order', 'line', 'document', 'invoice_link', 'invoice', 'stock_movement'));

ALTER TABLE public.bigfox_sales_order_audit_events
  DROP CONSTRAINT IF EXISTS bigfox_sales_order_audit_events_action_check;
ALTER TABLE public.bigfox_sales_order_audit_events
  ADD CONSTRAINT bigfox_sales_order_audit_events_action_check
  CHECK (action IN (
    'created', 'updated', 'confirmed', 'cancelled', 'cancellation_requested',
    'revision_created', 'revision_superseded', 'invoice_recorded',
    'invoice_cancelled', 'invoice_links_migrated', 'document_registered',
    'invoice_created', 'invoice_updated', 'document_uploaded',
    'document_replaced', 'eway_bill_uploaded', 'triplicate_uploaded',
    'triplicate_receipt_confirmed', 'stock_deducted'
  ));

-- ---------------------------------------------------------------------------
-- 2. Configurable workflow settings (E-Way Bill threshold)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bigfox_workflow_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value NUMERIC NOT NULL,
  description TEXT,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.bigfox_workflow_settings (setting_key, setting_value, description)
VALUES (
  'eway_bill_threshold',
  50000,
  'Invoices with a total amount greater than this value require an E-Way Bill PDF before dispatch.'
)
ON CONFLICT (setting_key) DO NOTHING;

ALTER TABLE public.bigfox_workflow_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bfso_settings_read ON public.bigfox_workflow_settings;
CREATE POLICY bfso_settings_read ON public.bigfox_workflow_settings
  FOR SELECT TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.bigfox_workflow_settings FROM anon, authenticated;
GRANT SELECT ON TABLE public.bigfox_workflow_settings TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Invoice header
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_id UUID NOT NULL,
  sales_order_line_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  invoice_link_id UUID NOT NULL REFERENCES public.bigfox_sales_order_invoice_links(id) ON DELETE RESTRICT,

  invoice_number TEXT NOT NULL,
  invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,

  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,

  invoiced_qty INT NOT NULL CHECK (invoiced_qty > 0),
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  tax_rate NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0),
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,

  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancel_reason TEXT,
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE (branch_id, invoice_number),
  UNIQUE (invoice_link_id),
  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_order_line_id, branch_id)
    REFERENCES public.bigfox_sales_order_lines(id, branch_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_bfso_invoices_order
  ON public.bigfox_sales_order_invoices(sales_order_id);
CREATE INDEX IF NOT EXISTS idx_bfso_invoices_line
  ON public.bigfox_sales_order_invoices(sales_order_line_id);
CREATE INDEX IF NOT EXISTS idx_bfso_invoices_status
  ON public.bigfox_sales_order_invoices(status);

-- ---------------------------------------------------------------------------
-- 4. Invoice documents (four types + versioning)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_invoice_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.bigfox_sales_order_invoices(id) ON DELETE CASCADE,
  sales_order_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,

  document_type TEXT NOT NULL
    CHECK (document_type IN ('original', 'duplicate', 'triplicate', 'triplicate_sealed', 'eway_bill')),

  storage_bucket TEXT NOT NULL DEFAULT 'bigfox-sales-orders',
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes BIGINT,
  sha256 TEXT,

  version INT NOT NULL DEFAULT 1 CHECK (version > 0),
  is_current BOOLEAN NOT NULL DEFAULT true,

  uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  UNIQUE (storage_bucket, storage_path),
  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_bfso_invoice_docs_invoice
  ON public.bigfox_sales_order_invoice_documents(invoice_id);
CREATE INDEX IF NOT EXISTS idx_bfso_invoice_docs_order
  ON public.bigfox_sales_order_invoice_documents(sales_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bfso_invoice_docs_current
  ON public.bigfox_sales_order_invoice_documents(invoice_id, document_type)
  WHERE is_current;

-- ---------------------------------------------------------------------------
-- 5. Triplicate receipt (customer-sealed) + stock movement ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_invoice_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_reference TEXT NOT NULL UNIQUE,
  invoice_id UUID NOT NULL UNIQUE REFERENCES public.bigfox_sales_order_invoices(id) ON DELETE RESTRICT,
  sales_order_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  document_id UUID NOT NULL REFERENCES public.bigfox_sales_order_invoice_documents(id) ON DELETE RESTRICT,

  received_date DATE NOT NULL,
  received_by_name TEXT,
  confirmed_qty INT NOT NULL CHECK (confirmed_qty > 0),
  confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  idempotency_key UUID NOT NULL UNIQUE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT
);

-- Idempotent for installs that created the receipt table before the
-- "Received By" capture was added.
ALTER TABLE public.bigfox_sales_order_invoice_receipts
  ADD COLUMN IF NOT EXISTS received_by_name TEXT;

CREATE INDEX IF NOT EXISTS idx_bfso_receipts_order
  ON public.bigfox_sales_order_invoice_receipts(sales_order_id);

CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_id TEXT NOT NULL UNIQUE,
  receipt_id UUID NOT NULL REFERENCES public.bigfox_sales_order_invoice_receipts(id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES public.bigfox_sales_order_invoices(id) ON DELETE RESTRICT,
  sales_order_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,

  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name TEXT,
  inventory_id UUID REFERENCES public.inventory(id) ON DELETE SET NULL,

  so_number TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  previous_stock INT NOT NULL,
  deducted_qty INT NOT NULL CHECK (deducted_qty > 0),
  new_stock INT NOT NULL,
  transaction_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  triplicate_receipt_reference TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_bfso_stock_moves_order
  ON public.bigfox_sales_order_stock_movements(sales_order_id);
CREATE INDEX IF NOT EXISTS idx_bfso_stock_moves_invoice
  ON public.bigfox_sales_order_stock_movements(invoice_id);
CREATE INDEX IF NOT EXISTS idx_bfso_stock_moves_receipt
  ON public.bigfox_sales_order_stock_movements(receipt_id);

-- ---------------------------------------------------------------------------
-- 6. RLS + table privileges (read-only for clients; writes via RPC only)
-- ---------------------------------------------------------------------------
ALTER TABLE public.bigfox_sales_order_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_invoice_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_invoice_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_stock_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bfso_invoices_read ON public.bigfox_sales_order_invoices;
CREATE POLICY bfso_invoices_read ON public.bigfox_sales_order_invoices
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_access_branch(branch_id));

DROP POLICY IF EXISTS bfso_invoice_docs_read ON public.bigfox_sales_order_invoice_documents;
CREATE POLICY bfso_invoice_docs_read ON public.bigfox_sales_order_invoice_documents
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_view_documents(branch_id));

DROP POLICY IF EXISTS bfso_receipts_read ON public.bigfox_sales_order_invoice_receipts;
CREATE POLICY bfso_receipts_read ON public.bigfox_sales_order_invoice_receipts
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_access_branch(branch_id));

DROP POLICY IF EXISTS bfso_stock_moves_read ON public.bigfox_sales_order_stock_movements;
CREATE POLICY bfso_stock_moves_read ON public.bigfox_sales_order_stock_movements
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_access_branch(branch_id));

REVOKE ALL ON TABLE public.bigfox_sales_order_invoices FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_invoice_documents FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_invoice_receipts FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_stock_movements FROM anon, authenticated;

GRANT SELECT ON TABLE public.bigfox_sales_order_invoices TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_invoice_documents TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_invoice_receipts TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_stock_movements TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Create partial invoice
-- ---------------------------------------------------------------------------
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
  IF v_order.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Invoices can only be created against a confirmed sales order';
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

-- ---------------------------------------------------------------------------
-- 8. Update an invoice (before triplicate confirmation only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_bigfox_so_invoice(
  p_invoice_id UUID,
  p_invoice_number TEXT,
  p_invoice_date DATE,
  p_qty INT,
  p_unit_price NUMERIC,
  p_tax_rate NUMERIC,
  p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_line public.bigfox_sales_order_lines%ROWTYPE;
  v_other_invoiced BIGINT;
  v_remaining BIGINT;
  v_subtotal NUMERIC(14,2);
  v_tax NUMERIC(14,2);
  v_total NUMERIC(14,2);
BEGIN
  PERFORM public.assert_not_maintenance();

  IF v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can update invoices';
  END IF;
  IF p_invoice_number IS NULL OR btrim(p_invoice_number) = '' THEN
    RAISE EXCEPTION 'Invoice number is required';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Invoice quantity must be positive';
  END IF;

  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = v_invoice.sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF v_invoice.status <> 'active' THEN
    RAISE EXCEPTION 'Cancelled invoices cannot be edited';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_receipts r WHERE r.invoice_id = p_invoice_id) THEN
    RAISE EXCEPTION 'This invoice already has a confirmed triplicate receipt; stock was deducted and the invoice is locked';
  END IF;

  SELECT * INTO v_line FROM public.bigfox_sales_order_lines WHERE id = v_invoice.sales_order_line_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order line not found'; END IF;

  SELECT COALESCE(SUM(i.invoiced_qty), 0)
    INTO v_other_invoiced
  FROM public.bigfox_sales_order_invoice_links i
  WHERE i.sales_order_line_id = v_line.id
    AND i.status = 'active'
    AND i.id <> v_invoice.invoice_link_id;

  v_remaining := v_line.ordered_qty - v_other_invoiced;
  IF p_qty > v_remaining THEN
    RAISE EXCEPTION 'Invoice quantity (%) exceeds the remaining ordered quantity (%)', p_qty, v_remaining;
  END IF;

  v_subtotal := round(p_qty * COALESCE(p_unit_price, v_invoice.unit_price), 2);
  v_tax := round(v_subtotal * (COALESCE(p_tax_rate, v_invoice.tax_rate) / 100.0), 2);
  v_total := v_subtotal + v_tax;

  UPDATE public.bigfox_sales_order_invoice_links
  SET invoice_number = btrim(p_invoice_number),
      invoiced_qty = p_qty
  WHERE id = v_invoice.invoice_link_id;

  UPDATE public.bigfox_sales_order_invoices
  SET invoice_number = btrim(p_invoice_number),
      invoice_date = COALESCE(p_invoice_date, v_invoice.invoice_date),
      invoiced_qty = p_qty,
      unit_price = COALESCE(p_unit_price, v_invoice.unit_price),
      tax_rate = COALESCE(p_tax_rate, v_invoice.tax_rate),
      subtotal = v_subtotal,
      tax_amount = v_tax,
      total_amount = v_total,
      notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
      updated_at = NOW()
  WHERE id = p_invoice_id;

  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata
  ) VALUES (
    v_order.id, v_order.branch_id, 'invoice', p_invoice_id, 'invoice_updated', auth.uid(),
    jsonb_build_object(
      'invoice_number', btrim(p_invoice_number),
      'previous_qty', v_invoice.invoiced_qty,
      'qty', p_qty,
      'total_amount', v_total
    )
  );

  RETURN jsonb_build_object('success', true, 'invoice_id', p_invoice_id, 'total_amount', v_total);
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. Cancel an invoice (never reverses stock)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_bigfox_so_invoice_v2(
  p_invoice_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_order public.bigfox_sales_orders%ROWTYPE;
BEGIN
  PERFORM public.assert_not_maintenance();

  IF v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can cancel invoices';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A cancellation reason is required';
  END IF;

  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = v_invoice.sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  IF v_invoice.status = 'cancelled' THEN
    RETURN jsonb_build_object('success', true, 'idempotent', true, 'invoice_id', p_invoice_id);
  END IF;

  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_receipts r WHERE r.invoice_id = p_invoice_id) THEN
    RAISE EXCEPTION 'Triplicate receipt is confirmed and stock has been deducted. Invoice cancellation cannot reverse stock; use the authorized stock adjustment workflow instead';
  END IF;

  UPDATE public.bigfox_sales_order_invoices
  SET status = 'cancelled',
      cancel_reason = btrim(p_reason),
      cancelled_at = NOW(),
      cancelled_by = auth.uid(),
      updated_at = NOW()
  WHERE id = p_invoice_id;

  UPDATE public.bigfox_sales_order_invoice_links
  SET status = 'cancelled',
      cancel_reason = btrim(p_reason),
      cancelled_at = NOW(),
      cancelled_by = auth.uid()
  WHERE id = v_invoice.invoice_link_id;

  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id, branch_id, entity_type, entity_id, action, actor_id, reason, metadata
  ) VALUES (
    v_order.id, v_order.branch_id, 'invoice', p_invoice_id, 'invoice_cancelled', auth.uid(), btrim(p_reason),
    jsonb_build_object('invoice_number', v_invoice.invoice_number, 'released_qty', v_invoice.invoiced_qty)
  );

  RETURN jsonb_build_object('success', true, 'invoice_id', p_invoice_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- 10. Register an invoice document (versioned, append-only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_bigfox_invoice_document(
  p_invoice_id UUID,
  p_document_type TEXT,
  p_storage_path TEXT,
  p_file_name TEXT,
  p_sha256 TEXT,
  p_size_bytes BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_next_version INT;
  v_doc_id UUID;
  v_action TEXT;
  v_had_previous BOOLEAN;
  v_object_found BOOLEAN;
  v_object_size BIGINT;
  v_object_mime TEXT;
BEGIN
  PERFORM public.assert_not_maintenance();

  IF v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can attach invoice documents';
  END IF;
  IF p_document_type NOT IN ('original', 'duplicate', 'triplicate', 'triplicate_sealed', 'eway_bill') THEN
    RAISE EXCEPTION 'Unsupported document type %', p_document_type;
  END IF;
  IF p_storage_path IS NULL OR p_file_name IS NULL OR btrim(p_file_name) = '' THEN
    RAISE EXCEPTION 'Storage path and file name are required';
  END IF;
  IF p_size_bytes IS NULL OR p_size_bytes <= 0 OR p_size_bytes > 26214400 THEN
    RAISE EXCEPTION 'File size is outside the allowed range';
  END IF;

  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = v_invoice.sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Documents cannot be attached to a cancelled sales order';
  END IF;

  IF p_storage_path NOT LIKE (v_order.branch_id::TEXT || '/' || v_order.id::TEXT || '/%') THEN
    RAISE EXCEPTION 'Storage path does not match the order branch/order folder';
  END IF;
  IF array_length(storage.foldername(p_storage_path), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Storage path must have exactly two folder segments: {branch}/{order}/{file}.pdf';
  END IF;
  IF lower(right(p_storage_path, 4)) <> '.pdf' THEN
    RAISE EXCEPTION 'Only PDF documents are allowed';
  END IF;

  SELECT TRUE,
         CASE WHEN (o.metadata->>'size') ~ '^[0-9]{1,15}([.][0-9]{1,6})?$'
              THEN round((o.metadata->>'size')::NUMERIC)::BIGINT
              ELSE NULL END,
         lower(NULLIF(btrim(split_part(COALESCE(o.metadata->>'mimetype', ''), ';', 1)), ''))
    INTO v_object_found, v_object_size, v_object_mime
  FROM storage.objects o
  WHERE o.bucket_id = 'bigfox-sales-orders'
    AND o.name = p_storage_path;

  IF NOT COALESCE(v_object_found, FALSE) THEN
    RAISE EXCEPTION 'Uploaded object not found in storage bucket bigfox-sales-orders for path %', p_storage_path;
  END IF;
  IF v_object_size IS NULL THEN
    RAISE EXCEPTION 'Uploaded object metadata does not expose a valid size; refusing registration';
  END IF;
  IF v_object_size <> p_size_bytes THEN
    RAISE EXCEPTION 'Uploaded object size % bytes does not match declared size % bytes', v_object_size, p_size_bytes;
  END IF;
  IF v_object_mime IS NOT NULL AND v_object_mime <> 'application/pdf' THEN
    RAISE EXCEPTION 'Uploaded object MIME type % is not application/pdf', v_object_mime;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_invoice_documents d
    WHERE d.storage_bucket = 'bigfox-sales-orders' AND d.storage_path = p_storage_path
  ) THEN
    RAISE EXCEPTION 'This document is already registered';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_invoice_documents d
    WHERE d.invoice_id = p_invoice_id AND d.document_type = p_document_type
  ) INTO v_had_previous;

  SELECT COALESCE(MAX(d.version), 0) + 1
    INTO v_next_version
  FROM public.bigfox_sales_order_invoice_documents d
  WHERE d.invoice_id = p_invoice_id AND d.document_type = p_document_type;

  UPDATE public.bigfox_sales_order_invoice_documents
  SET is_current = false
  WHERE invoice_id = p_invoice_id
    AND document_type = p_document_type
    AND is_current;

  INSERT INTO public.bigfox_sales_order_invoice_documents (
    invoice_id, sales_order_id, branch_id, document_type,
    storage_bucket, storage_path, file_name, mime_type,
    size_bytes, sha256, version, is_current, uploaded_by
  ) VALUES (
    p_invoice_id, v_order.id, v_order.branch_id, p_document_type,
    'bigfox-sales-orders', p_storage_path, p_file_name, 'application/pdf',
    p_size_bytes, p_sha256, v_next_version, true, auth.uid()
  )
  RETURNING id INTO v_doc_id;

  v_action := CASE
    WHEN p_document_type = 'eway_bill' THEN 'eway_bill_uploaded'
    WHEN p_document_type = 'triplicate' THEN 'triplicate_uploaded'
    WHEN v_had_previous THEN 'document_replaced'
    ELSE 'document_uploaded'
  END;

  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata
  ) VALUES (
    v_order.id, v_order.branch_id, 'invoice', p_invoice_id, v_action, auth.uid(),
    jsonb_build_object(
      'document_type', p_document_type,
      'document_id', v_doc_id,
      'version', v_next_version,
      'file_name', p_file_name
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'document_id', v_doc_id,
    'version', v_next_version,
    'document_type', p_document_type
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 11. Confirm customer-sealed triplicate receipt + atomic stock deduction
-- ---------------------------------------------------------------------------
-- Drop the previous shape so adding p_received_by does not create an overload.
DROP FUNCTION IF EXISTS public.confirm_bigfox_invoice_triplicate_receipt(UUID, UUID, DATE, INT, UUID, TEXT);

CREATE OR REPLACE FUNCTION public.confirm_bigfox_invoice_triplicate_receipt(
  p_invoice_id UUID,
  p_document_id UUID,
  p_received_date DATE,
  p_confirmed_qty INT,
  p_idempotency_key UUID,
  p_received_by TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_document public.bigfox_sales_order_invoice_documents%ROWTYPE;
  v_receipt public.bigfox_sales_order_invoice_receipts%ROWTYPE;
  v_inventory RECORD;
  v_previous INT;
  v_new INT;
  v_reference TEXT;
  v_movement_id TEXT;
  v_receipt_id UUID;
BEGIN
  PERFORM public.assert_not_maintenance();

  IF v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can confirm triplicate receipt';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required';
  END IF;
  IF p_confirmed_qty IS NULL OR p_confirmed_qty <= 0 THEN
    RAISE EXCEPTION 'Confirmed quantity must be positive';
  END IF;

  -- Lock hierarchy: order -> invoice -> inventory.
  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = v_invoice.sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  IF v_invoice.status <> 'active' THEN
    RAISE EXCEPTION 'Cancelled invoices cannot be receipted';
  END IF;

  -- Idempotency: one receipt per invoice, enforced by UNIQUE(invoice_id).
  SELECT * INTO v_receipt
  FROM public.bigfox_sales_order_invoice_receipts
  WHERE invoice_id = p_invoice_id;
  IF FOUND THEN
    SELECT * INTO v_document FROM public.bigfox_sales_order_invoice_documents WHERE id = v_receipt.document_id;
    RETURN jsonb_build_object(
      'success', true,
      'idempotent', true,
      'receipt_id', v_receipt.id,
      'receipt_reference', v_receipt.receipt_reference,
      'confirmed_qty', v_receipt.confirmed_qty,
      'document_id', v_receipt.document_id,
      'received_date', v_receipt.received_date,
      'received_by_name', v_receipt.received_by_name
    );
  END IF;

  IF p_received_by IS NULL OR btrim(p_received_by) = '' THEN
    RAISE EXCEPTION 'Received By is required when confirming a triplicate receipt';
  END IF;

  IF p_confirmed_qty > v_invoice.invoiced_qty THEN
    RAISE EXCEPTION 'Confirmed quantity (%) exceeds the invoiced quantity (%)', p_confirmed_qty, v_invoice.invoiced_qty;
  END IF;

  SELECT * INTO v_document
  FROM public.bigfox_sales_order_invoice_documents
  WHERE id = p_document_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Returned triplicate document not found'; END IF;
  IF v_document.invoice_id IS DISTINCT FROM p_invoice_id THEN
    RAISE EXCEPTION 'Returned triplicate document does not belong to this invoice';
  END IF;
  IF v_document.document_type <> 'triplicate_sealed' THEN
    RAISE EXCEPTION 'The returned document must be the customer-sealed triplicate PDF';
  END IF;
  IF NOT v_document.is_current THEN
    RAISE EXCEPTION 'This returned triplicate version is superseded; upload or select the current version';
  END IF;

  IF v_invoice.product_id IS NULL THEN
    RAISE EXCEPTION 'Invoice is not linked to a product; stock cannot be deducted';
  END IF;

  -- Lock the actual inventory row. Missing row = hard failure, never a silent
  -- "displayed only" deduction.
  SELECT id, quantity, product_name
    INTO v_inventory
  FROM public.inventory
  WHERE branch_id = v_order.branch_id
    AND product_id = v_invoice.product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No inventory record exists for product % in this branch', v_invoice.product_id;
  END IF;

  IF v_inventory.quantity < p_confirmed_qty THEN
    RAISE EXCEPTION 'Insufficient stock for "%": available %, required %',
      COALESCE(v_inventory.product_name, v_invoice.product_id::TEXT),
      v_inventory.quantity,
      p_confirmed_qty;
  END IF;

  v_previous := v_inventory.quantity;
  v_new := v_inventory.quantity - p_confirmed_qty;
  v_reference := 'TR-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 12));
  v_movement_id := 'BFSM-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 16));

  -- Let the existing inventory_logs trigger record this as a sale movement.
  PERFORM set_config('app.inventory_change_type', 'sale', true);
  PERFORM set_config(
    'app.inventory_reference_id',
    'BFSO ' || v_order.so_number || ' / ' || v_invoice.invoice_number || ' / ' || v_reference,
    true
  );

  UPDATE public.inventory
  SET quantity = v_new,
      updated_by = auth.uid(),
      updated_at = NOW()
  WHERE id = v_inventory.id;

  INSERT INTO public.bigfox_sales_order_invoice_receipts (
    receipt_reference, invoice_id, sales_order_id, branch_id, document_id,
    received_date, received_by_name, confirmed_qty, confirmed_by, idempotency_key, notes
  ) VALUES (
    v_reference, p_invoice_id, v_order.id, v_order.branch_id, p_document_id,
    COALESCE(p_received_date, CURRENT_DATE), btrim(p_received_by), p_confirmed_qty,
    auth.uid(), p_idempotency_key,
    NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_receipt_id;

  INSERT INTO public.bigfox_sales_order_stock_movements (
    movement_id, receipt_id, invoice_id, sales_order_id, branch_id,
    product_id, product_name, inventory_id,
    so_number, invoice_number, previous_stock, deducted_qty, new_stock,
    confirmed_by, triplicate_receipt_reference
  ) VALUES (
    v_movement_id, v_receipt_id, p_invoice_id, v_order.id, v_order.branch_id,
    v_invoice.product_id, v_inventory.product_name, v_inventory.id,
    v_order.so_number, v_invoice.invoice_number, v_previous, p_confirmed_qty, v_new,
    auth.uid(), v_reference
  );

  INSERT INTO public.bigfox_sales_order_audit_events (
    sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata
  ) VALUES
    (v_order.id, v_order.branch_id, 'invoice', p_invoice_id, 'triplicate_receipt_confirmed', auth.uid(),
     jsonb_build_object(
       'receipt_reference', v_reference,
       'invoice_number', v_invoice.invoice_number,
       'confirmed_qty', p_confirmed_qty,
       'received_date', COALESCE(p_received_date, CURRENT_DATE),
       'received_by', btrim(p_received_by),
       'document_id', p_document_id
     )),
    (v_order.id, v_order.branch_id, 'stock_movement', v_receipt_id, 'stock_deducted', auth.uid(),
     jsonb_build_object(
       'movement_id', v_movement_id,
       'product_id', v_invoice.product_id,
       'previous_stock', v_previous,
       'deducted_qty', p_confirmed_qty,
       'new_stock', v_new,
       'invoice_number', v_invoice.invoice_number,
       'receipt_reference', v_reference
     ));

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_reference', v_reference,
    'movement_id', v_movement_id,
    'previous_stock', v_previous,
    'deducted_qty', p_confirmed_qty,
    'new_stock', v_new,
    'confirmed_qty', p_confirmed_qty,
    'received_date', COALESCE(p_received_date, CURRENT_DATE),
    'received_by_name', btrim(p_received_by)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 12. E-Way threshold configuration + dispatch readiness
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_bigfox_eway_threshold(p_value NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_not_maintenance();

  IF public.get_current_user_role() <> 'manager' THEN
    RAISE EXCEPTION 'Only a manager can change the E-Way Bill threshold';
  END IF;
  IF p_value IS NULL OR p_value < 0 THEN
    RAISE EXCEPTION 'E-Way Bill threshold cannot be negative';
  END IF;

  INSERT INTO public.bigfox_workflow_settings (setting_key, setting_value, updated_by, updated_at)
  VALUES ('eway_bill_threshold', p_value, auth.uid(), NOW())
  ON CONFLICT (setting_key)
  DO UPDATE SET setting_value = EXCLUDED.setting_value,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW();

  RETURN jsonb_build_object('success', true, 'eway_bill_threshold', p_value);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_bigfox_eway_threshold()
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT s.setting_value FROM public.bigfox_workflow_settings s WHERE s.setting_key = 'eway_bill_threshold'),
    50000
  );
$$;

-- A dispatch action must call this before confirming dispatch. It returns
-- false when the invoice total crosses the threshold and no current E-Way
-- Bill PDF has been registered.
CREATE OR REPLACE FUNCTION public.bigfox_invoice_dispatch_ready(p_invoice_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invoice public.bigfox_sales_order_invoices%ROWTYPE;
  v_threshold NUMERIC;
BEGIN
  SELECT * INTO v_invoice FROM public.bigfox_sales_order_invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  v_threshold := public.get_bigfox_eway_threshold();
  IF v_invoice.total_amount <= v_threshold THEN
    RETURN TRUE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_invoice_documents d
    WHERE d.invoice_id = p_invoice_id
      AND d.document_type = 'eway_bill'
      AND d.is_current
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 13. Function privileges
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_bigfox_so_invoice(UUID, UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bigfox_so_invoice(UUID, UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.update_bigfox_so_invoice(UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_bigfox_so_invoice(UUID, TEXT, DATE, INT, NUMERIC, NUMERIC, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_bigfox_so_invoice_v2(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_bigfox_so_invoice_v2(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.register_bigfox_invoice_document(UUID, TEXT, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_bigfox_invoice_document(UUID, TEXT, TEXT, TEXT, TEXT, BIGINT) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_bigfox_invoice_triplicate_receipt(UUID, UUID, DATE, INT, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_bigfox_invoice_triplicate_receipt(UUID, UUID, DATE, INT, UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.set_bigfox_eway_threshold(NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_bigfox_eway_threshold(NUMERIC) TO authenticated;

REVOKE ALL ON FUNCTION public.get_bigfox_eway_threshold() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_bigfox_eway_threshold() TO authenticated;

REVOKE ALL ON FUNCTION public.bigfox_invoice_dispatch_ready(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bigfox_invoice_dispatch_ready(UUID) TO authenticated;
