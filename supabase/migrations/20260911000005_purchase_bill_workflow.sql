-- Process 5: Purchase Bill Workflow
-- Accounts manually records the supplier's actual invoice AFTER goods receipt.
-- Purchase Bill MUST NOT increase raw material stock.
-- Stock was already increased by Goods Receipt.

-- ══════════════════════════════════════════════════════════════
-- 1. Storage bucket for supplier invoice documents (private)
-- ══════════════════════════════════════════════════════════════
INSERT INTO storage.buckets (id, name, public)
VALUES ('supplier-invoices', 'supplier-invoices', false)
ON CONFLICT (id) DO NOTHING;

-- RLS policies for supplier-invoices bucket
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Accounts can upload supplier invoices'
      AND tablename = 'objects' AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Accounts can upload supplier invoices"
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'supplier-invoices');
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Accounts can update supplier invoices'
      AND tablename = 'objects' AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Accounts can update supplier invoices"
      ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id = 'supplier-invoices');
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Accounts can delete supplier invoices'
      AND tablename = 'objects' AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Accounts can delete supplier invoices"
      ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'supplier-invoices');
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Authenticated can read supplier invoices'
      AND tablename = 'objects' AND schemaname = 'storage'
  ) THEN
    CREATE POLICY "Authenticated can read supplier invoices"
      ON storage.objects FOR SELECT TO authenticated
      USING (bucket_id = 'supplier-invoices');
  END IF;
END $$;

-- ══════════════════════════════════════════════════════════════
-- 2. Purchase Bills table
-- ══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.purchase_bills (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number     TEXT NOT NULL,
  branch_id       UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
  supplier_id     UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
  goods_receipt_id UUID REFERENCES public.raw_material_receipts(id) ON DELETE SET NULL,

  -- Supplier's actual invoice details
  supplier_invoice_number TEXT NOT NULL,
  supplier_invoice_date   DATE NOT NULL,
  invoice_amount          NUMERIC(14,2) NOT NULL CHECK (invoice_amount >= 0),
  tax_percent             NUMERIC(5,2) DEFAULT 0 CHECK (tax_percent >= 0 AND tax_percent <= 100),
  total_amount            NUMERIC(14,2) NOT NULL CHECK (total_amount >= 0),
  due_date                DATE,

  -- Payment reference (link to existing payment if any)
  payment_reference       TEXT,
  payment_notes           TEXT,

  -- Document
  invoice_document_url    TEXT,

  -- Status
  status                  TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'finalized', 'paid')),

  notes                   TEXT,

  -- Quantity tracking
  invoiced_qty            INT CHECK (invoiced_qty > 0),
  quantity_mismatch       BOOLEAN DEFAULT false,

  -- Audit
  created_by              UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  finalized_by            UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  finalized_at            TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unique bill number
CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_bills_number
  ON public.purchase_bills(bill_number);

-- Duplicate prevention: same supplier + same invoice number
CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_bills_supplier_invoice
  ON public.purchase_bills(supplier_id, supplier_invoice_number);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_purchase_bills_po
  ON public.purchase_bills(purchase_order_id);
CREATE INDEX IF NOT EXISTS idx_purchase_bills_supplier
  ON public.purchase_bills(supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_bills_branch
  ON public.purchase_bills(branch_id);
CREATE INDEX IF NOT EXISTS idx_purchase_bills_status
  ON public.purchase_bills(status);

-- ══════════════════════════════════════════════════════════════
-- 3. RLS policies for purchase_bills
-- ══════════════════════════════════════════════════════════════
ALTER TABLE public.purchase_bills ENABLE ROW LEVEL SECURITY;

-- Accounts: full access
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Accounts full access on purchase_bills'
      AND tablename = 'purchase_bills' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on purchase_bills"
      ON public.purchase_bills FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts'
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts'
        )
      );
  END IF;
END $$;

-- Manager: read-only
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Manager read access on purchase_bills'
      AND tablename = 'purchase_bills' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on purchase_bills"
      ON public.purchase_bills FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager'
        )
      );
  END IF;
END $$;

-- Purchase: read-only
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE policyname = 'Purchase read access on purchase_bills'
      AND tablename = 'purchase_bills' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Purchase read access on purchase_bills"
      ON public.purchase_bills FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'purchase'
        )
      );
  END IF;
END $$;

-- ══════════════════════════════════════════════════════════════
-- 4. RPC: Generate bill number (PB-YYYYMMDD-XXXX)
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.generate_bill_number()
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
    (regexp_replace(bill_number, '^PB-' || v_date || '-', ''))::INT
  ), 0) + 1
  INTO v_next
  FROM public.purchase_bills
  WHERE bill_number LIKE 'PB-' || v_date || '-%';

  v_number := 'PB-' || v_date || '-' || LPAD(v_next::TEXT, 4, '0');
  RETURN v_number;
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 5. RPC: Create Purchase Bill (accounts only)
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.create_purchase_bill(
  p_purchase_order_id  UUID,
  p_supplier_invoice_number TEXT,
  p_supplier_invoice_date   DATE,
  p_invoice_amount     NUMERIC,
  p_total_amount       NUMERIC,
  p_goods_receipt_id   UUID DEFAULT NULL,
  p_tax_percent        NUMERIC DEFAULT 0,
  p_due_date           DATE DEFAULT NULL,
  p_invoiced_qty       INT DEFAULT NULL,
  p_payment_reference  TEXT DEFAULT NULL,
  p_payment_notes      TEXT DEFAULT NULL,
  p_invoice_document_url TEXT DEFAULT NULL,
  p_notes              TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_gr RECORD;
  v_bill_id UUID;
  v_bill_number TEXT;
  v_user_role TEXT;
  v_user_name TEXT;
  v_quantity_mismatch BOOLEAN := false;
BEGIN
  -- Authorization check
  SELECT role INTO v_user_role FROM public.users WHERE id = auth.uid();
  IF v_user_role != 'accounts' THEN
    RAISE EXCEPTION 'Only accounts team can create purchase bills';
  END IF;

  -- Get user name
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  -- Validate PO exists and is not cancelled
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_purchase_order_id
    AND status != 'cancelled'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found or is cancelled (id: %)', p_purchase_order_id;
  END IF;

  -- Validate Goods Receipt if provided
  IF p_goods_receipt_id IS NOT NULL THEN
    SELECT * INTO v_gr
    FROM public.raw_material_receipts
    WHERE id = p_goods_receipt_id
      AND purchase_order_id = p_purchase_order_id
      AND status = 'confirmed';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Goods receipt not found, not confirmed, or not linked to this PO (id: %)', p_goods_receipt_id;
    END IF;
  END IF;

  -- Validate inputs
  IF p_supplier_invoice_number IS NULL OR trim(p_supplier_invoice_number) = '' THEN
    RAISE EXCEPTION 'Supplier invoice number is required';
  END IF;

  IF p_supplier_invoice_date IS NULL THEN
    RAISE EXCEPTION 'Supplier invoice date is required';
  END IF;

  IF p_invoice_amount IS NULL OR p_invoice_amount < 0 THEN
    RAISE EXCEPTION 'Invoice amount must be a valid positive number';
  END IF;

  IF p_total_amount IS NULL OR p_total_amount < 0 THEN
    RAISE EXCEPTION 'Total amount must be a valid positive number';
  END IF;

  -- Check quantity mismatch if invoiced_qty provided
  IF p_invoiced_qty IS NOT NULL AND v_gr IS NOT NULL THEN
    IF p_invoiced_qty != v_gr.quantity_received THEN
      v_quantity_mismatch := true;
    END IF;
  END IF;

  -- Generate bill number
  v_bill_number := public.generate_bill_number();

  -- Create the bill
  INSERT INTO public.purchase_bills (
    bill_number, branch_id, purchase_order_id, supplier_id,
    raw_material_id, goods_receipt_id,
    supplier_invoice_number, supplier_invoice_date,
    invoice_amount, tax_percent, total_amount, due_date,
    invoiced_qty, quantity_mismatch,
    payment_reference, payment_notes,
    invoice_document_url, notes,
    status, created_by
  ) VALUES (
    v_bill_number, v_po.branch_id, p_purchase_order_id, v_po.supplier_id,
    v_po.raw_material_id, p_goods_receipt_id,
    trim(p_supplier_invoice_number), p_supplier_invoice_date,
    p_invoice_amount, p_tax_percent, p_total_amount, p_due_date,
    p_invoiced_qty, v_quantity_mismatch,
    p_payment_reference, p_payment_notes,
    p_invoice_document_url, p_notes,
    'draft', auth.uid()
  ) RETURNING id INTO v_bill_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_po.branch_id,
    'purchase_bill_created',
    'Purchase Bill ' || v_bill_number || ' created for ' || v_po.po_number,
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'bill_id', v_bill_id,
      'bill_number', v_bill_number,
      'po_id', p_purchase_order_id,
      'po_number', v_po.po_number,
      'supplier_id', v_po.supplier_id,
      'supplier_invoice_number', trim(p_supplier_invoice_number),
      'total_amount', p_total_amount,
      'quantity_mismatch', v_quantity_mismatch
    )
  );

  -- Notify manager + purchase
  INSERT INTO public.notifications (user_id, type, title, message, branch_id, metadata, target_role)
  VALUES (
    NULL,
    'purchase_bill',
    'Purchase Bill Created',
    COALESCE(v_user_name, 'Accounts') || ' created Purchase Bill ' || v_bill_number ||
      ' for ' || v_po.po_number || '. Total: ₹' || p_total_amount,
    v_po.branch_id,
    jsonb_build_object(
      'bill_id', v_bill_id,
      'bill_number', v_bill_number,
      'po_id', p_purchase_order_id,
      'po_number', v_po.po_number,
      'total_amount', p_total_amount
    ),
    'manager'
  );

  INSERT INTO public.notifications (user_id, type, title, message, branch_id, metadata, target_role)
  VALUES (
    NULL,
    'purchase_bill',
    'Purchase Bill Created',
    COALESCE(v_user_name, 'Accounts') || ' created Purchase Bill ' || v_bill_number ||
      ' for ' || v_po.po_number || '. Total: ₹' || p_total_amount,
    v_po.branch_id,
    jsonb_build_object(
      'bill_id', v_bill_id,
      'bill_number', v_bill_number,
      'po_id', p_purchase_order_id,
      'po_number', v_po.po_number,
      'total_amount', p_total_amount
    ),
    'purchase'
  );

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', v_bill_id,
    'bill_number', v_bill_number,
    'status', 'draft',
    'quantity_mismatch', v_quantity_mismatch,
    'message', 'Purchase Bill created as draft. Finalize when ready.'
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 6. RPC: Update Purchase Bill (accounts only, draft status only)
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.update_purchase_bill(
  p_bill_id              UUID,
  p_supplier_invoice_number TEXT DEFAULT NULL,
  p_supplier_invoice_date   DATE DEFAULT NULL,
  p_invoice_amount       NUMERIC DEFAULT NULL,
  p_tax_percent          NUMERIC DEFAULT NULL,
  p_total_amount         NUMERIC DEFAULT NULL,
  p_due_date             DATE DEFAULT NULL,
  p_invoiced_qty         INT DEFAULT NULL,
  p_payment_reference    TEXT DEFAULT NULL,
  p_payment_notes        TEXT DEFAULT NULL,
  p_invoice_document_url TEXT DEFAULT NULL,
  p_notes                TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bill RECORD;
  v_user_role TEXT;
  v_user_name TEXT;
  v_quantity_mismatch BOOLEAN;
  v_gr RECORD;
BEGIN
  -- Authorization check
  SELECT role INTO v_user_role FROM public.users WHERE id = auth.uid();
  IF v_user_role != 'accounts' THEN
    RAISE EXCEPTION 'Only accounts team can edit purchase bills';
  END IF;

  -- Fetch bill (must be draft)
  SELECT * INTO v_bill
  FROM public.purchase_bills
  WHERE id = p_bill_id AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase bill not found or not in draft status (id: %)', p_bill_id;
  END IF;

  -- Get user name
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  -- Check quantity mismatch if invoiced_qty provided
  v_quantity_mismatch := v_bill.quantity_mismatch;
  IF p_invoiced_qty IS NOT NULL AND v_bill.goods_receipt_id IS NOT NULL THEN
    SELECT * INTO v_gr
    FROM public.raw_material_receipts
    WHERE id = v_bill.goods_receipt_id;

    IF FOUND AND p_invoiced_qty != v_gr.quantity_received THEN
      v_quantity_mismatch := true;
    ELSIF FOUND AND p_invoiced_qty = v_gr.quantity_received THEN
      v_quantity_mismatch := false;
    END IF;
  END IF;

  -- Update bill
  UPDATE public.purchase_bills
  SET
    supplier_invoice_number = COALESCE(p_supplier_invoice_number, supplier_invoice_number),
    supplier_invoice_date   = COALESCE(p_supplier_invoice_date, supplier_invoice_date),
    invoice_amount          = COALESCE(p_invoice_amount, invoice_amount),
    tax_percent             = COALESCE(p_tax_percent, tax_percent),
    total_amount            = COALESCE(p_total_amount, total_amount),
    due_date                = COALESCE(p_due_date, due_date),
    invoiced_qty            = COALESCE(p_invoiced_qty, invoiced_qty),
    quantity_mismatch       = v_quantity_mismatch,
    payment_reference       = COALESCE(p_payment_reference, payment_reference),
    payment_notes           = COALESCE(p_payment_notes, payment_notes),
    invoice_document_url    = COALESCE(p_invoice_document_url, invoice_document_url),
    notes                   = COALESCE(p_notes, notes),
    updated_at              = NOW()
  WHERE id = p_bill_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_bill.branch_id,
    'purchase_bill_edited',
    'Purchase Bill ' || v_bill.bill_number || ' edited',
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'bill_id', p_bill_id,
      'bill_number', v_bill.bill_number
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', p_bill_id,
    'bill_number', v_bill.bill_number,
    'quantity_mismatch', v_quantity_mismatch
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 7. RPC: Finalize Purchase Bill (accounts only, draft → finalized)
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.finalize_purchase_bill(
  p_bill_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bill RECORD;
  v_user_role TEXT;
  v_user_name TEXT;
BEGIN
  -- Authorization check
  SELECT role INTO v_user_role FROM public.users WHERE id = auth.uid();
  IF v_user_role != 'accounts' THEN
    RAISE EXCEPTION 'Only accounts team can finalize purchase bills';
  END IF;

  -- Fetch bill (must be draft)
  SELECT * INTO v_bill
  FROM public.purchase_bills
  WHERE id = p_bill_id AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase bill not found or not in draft status (id: %)', p_bill_id;
  END IF;

  -- Get user name
  SELECT COALESCE(u.name, au.email, 'Unknown')
  INTO v_user_name
  FROM auth.users au
  LEFT JOIN public.users u ON u.id = au.id
  WHERE au.id = auth.uid();

  -- Finalize
  UPDATE public.purchase_bills
  SET status = 'finalized',
      finalized_by = auth.uid(),
      finalized_at = NOW(),
      updated_at = NOW()
  WHERE id = p_bill_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_bill.branch_id,
    'purchase_bill_finalized',
    'Purchase Bill ' || v_bill.bill_number || ' finalized for ' || v_bill.total_amount,
    auth.uid(),
    v_user_name,
    jsonb_build_object(
      'bill_id', p_bill_id,
      'bill_number', v_bill.bill_number,
      'po_id', v_bill.purchase_order_id,
      'total_amount', v_bill.total_amount
    )
  );

  -- Notify manager + purchase
  INSERT INTO public.notifications (user_id, type, title, message, branch_id, metadata, target_role)
  VALUES (
    NULL,
    'purchase_bill_finalized',
    'Purchase Bill Finalized',
    'Purchase Bill ' || v_bill.bill_number || ' has been finalized. Amount: ₹' || v_bill.total_amount,
    v_bill.branch_id,
    jsonb_build_object(
      'bill_id', p_bill_id,
      'bill_number', v_bill.bill_number,
      'total_amount', v_bill.total_amount
    ),
    'manager'
  );

  INSERT INTO public.notifications (user_id, type, title, message, branch_id, metadata, target_role)
  VALUES (
    NULL,
    'purchase_bill_finalized',
    'Purchase Bill Finalized',
    'Purchase Bill ' || v_bill.bill_number || ' has been finalized. Amount: ₹' || v_bill.total_amount,
    v_bill.branch_id,
    jsonb_build_object(
      'bill_id', p_bill_id,
      'bill_number', v_bill.bill_number,
      'total_amount', v_bill.total_amount
    ),
    'purchase'
  );

  RETURN jsonb_build_object(
    'success', true,
    'bill_id', p_bill_id,
    'bill_number', v_bill.bill_number,
    'status', 'finalized'
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 8. Trigger: Auto-update updated_at on purchase_bills
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.update_purchase_bills_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_purchase_bills_timestamp ON public.purchase_bills;
CREATE TRIGGER trg_update_purchase_bills_timestamp
  BEFORE UPDATE ON public.purchase_bills
  FOR EACH ROW
  EXECUTE FUNCTION public.update_purchase_bills_timestamp();

-- ══════════════════════════════════════════════════════════════
-- 9. VIEW: Purchase bills summary
-- ══════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.purchase_bills_view AS
SELECT
  pb.*,
  po.po_number,
  po.status AS po_status,
  po.quantity AS po_quantity,
  po.received_qty AS po_received_qty,
  s.name AS supplier_name,
  s.contact_person AS supplier_contact,
  rm.name AS material_name,
  rm.unit AS material_unit,
  gr.receipt_number,
  gr.quantity_received AS receipt_qty,
  gr.created_at AS receipt_date
FROM public.purchase_bills pb
JOIN public.purchase_orders po ON po.id = pb.purchase_order_id
JOIN public.suppliers s ON s.id = pb.supplier_id
JOIN public.raw_materials rm ON rm.id = pb.raw_material_id
LEFT JOIN public.raw_material_receipts gr ON gr.id = pb.goods_receipt_id;
