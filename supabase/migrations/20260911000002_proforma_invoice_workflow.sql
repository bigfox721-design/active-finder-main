-- Proforma Invoice Workflow
-- Adds proforma invoice upload, payment request, and manager approval to Purchase Orders.

-- ══════════════════════════════════════════════════════════════
-- 1. ADD COLUMNS TO purchase_orders
-- ══════════════════════════════════════════════════════════════

-- Proforma Invoice fields
ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS proforma_invoice_number TEXT,
  ADD COLUMN IF NOT EXISTS proforma_invoice_date DATE,
  ADD COLUMN IF NOT EXISTS proforma_invoice_url TEXT,
  ADD COLUMN IF NOT EXISTS proforma_uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS proforma_uploaded_at TIMESTAMPTZ;

-- Payment tracking fields
ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'submitted', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS payment_submitted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_rejection_reason TEXT;

-- ══════════════════════════════════════════════════════════════
-- 2. UPDATE STATUS CHECK CONSTRAINT to include proforma_uploaded
-- ══════════════════════════════════════════════════════════════

-- Drop the existing CHECK constraint
DO $$
BEGIN
  -- Find and drop the existing status check constraint
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'purchase_orders_status_check'
      AND conrelid = 'public.purchase_orders'::regclass
  ) THEN
    ALTER TABLE public.purchase_orders
      DROP CONSTRAINT purchase_orders_status_check;
  END IF;
END $$;

-- Re-add with proforma_uploaded included
ALTER TABLE public.purchase_orders
  ADD CONSTRAINT purchase_orders_status_check
    CHECK (status IN (
      'draft', 'sent', 'proforma_uploaded', 'confirmed',
      'partially_received', 'fully_received', 'cancelled'
    ));

-- ══════════════════════════════════════════════════════════════
-- 3. STORAGE BUCKET for Proforma Invoices (private)
-- ══════════════════════════════════════════════════════════════

INSERT INTO storage.buckets (id, name, public)
VALUES ('proforma-invoices', 'proforma-invoices', false)
ON CONFLICT (id) DO NOTHING;

-- Allow authenticated users to upload to their own PO folder
DROP POLICY IF EXISTS "Authenticated upload proforma" ON storage.objects;
CREATE POLICY "Authenticated upload proforma"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'proforma-invoices');

-- Allow authenticated users to read proforma files (permission checked at app level)
DROP POLICY IF EXISTS "Authenticated read proforma" ON storage.objects;
CREATE POLICY "Authenticated read proforma"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'proforma-invoices');

-- Allow authenticated users to update (replace) proforma files
DROP POLICY IF EXISTS "Authenticated update proforma" ON storage.objects;
CREATE POLICY "Authenticated update proforma"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'proforma-invoices');

-- Allow authenticated users to delete proforma files
DROP POLICY IF EXISTS "Authenticated delete proforma" ON storage.objects;
CREATE POLICY "Authenticated delete proforma"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'proforma-invoices');

-- ══════════════════════════════════════════════════════════════
-- 4. RPC: Upload / Replace Proforma Invoice
-- ══════════════════════════════════════════════════════════════

DROP FUNCTION IF EXISTS public.upload_proforma_invoice(UUID, TEXT, DATE, NUMERIC, NUMERIC, DATE, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.upload_proforma_invoice(
  p_po_id UUID,
  p_proforma_number TEXT,
  p_proforma_date DATE,
  p_unit_price NUMERIC,
  p_tax_percent NUMERIC,
  p_expected_delivery_date DATE,
  p_proforma_url TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_user_id UUID;
  v_user_role TEXT;
  v_total NUMERIC;
  v_is_replacement BOOLEAN := false;
BEGIN
  v_user_id := auth.uid();

  -- Get user role
  SELECT role INTO v_user_role
  FROM public.users WHERE id = v_user_id;

  IF v_user_role IS NULL THEN
    RAISE EXCEPTION 'User profile not found';
  END IF;

  -- Only purchase and manager can upload PI
  IF v_user_role NOT IN ('purchase', 'manager') THEN
    RAISE EXCEPTION 'Only purchase team can upload Proforma Invoices';
  END IF;

  -- Fetch PO
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order not found';
  END IF;

  -- Cannot upload to cancelled PO
  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot upload Proforma Invoice to a cancelled PO';
  END IF;

  -- Check if PI already exists (replacement)
  IF v_po.proforma_invoice_url IS NOT NULL THEN
    v_is_replacement := true;
  END IF;

  -- Calculate total
  v_total := p_unit_price * (1 + p_tax_percent / 100) * v_po.quantity;

  -- Update PO with PI details
  UPDATE public.purchase_orders SET
    proforma_invoice_number = p_proforma_number,
    proforma_invoice_date = p_proforma_date,
    unit_price = p_unit_price,
    tax_percent = p_tax_percent,
    total_amount = v_total,
    expected_delivery_date = p_expected_delivery_date,
    proforma_invoice_url = p_proforma_url,
    proforma_uploaded_by = v_user_id,
    proforma_uploaded_at = NOW(),
    status = 'proforma_uploaded',
    payment_status = 'pending',
    notes = COALESCE(p_notes, notes)
  WHERE id = p_po_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_po.branch_id,
    CASE WHEN v_is_replacement THEN 'PROFORMA_REPLACED' ELSE 'PROFORMA_UPLOADED' END,
    CASE WHEN v_is_replacement
      THEN 'Proforma Invoice replaced for ' || v_po.po_number
      ELSE 'Proforma Invoice uploaded for ' || v_po.po_number
    END,
    v_user_id,
    (SELECT name FROM public.users WHERE id = v_user_id),
    jsonb_build_object(
      'po_id', p_po_id,
      'po_number', v_po.po_number,
      'proforma_number', p_proforma_number,
      'unit_price', p_unit_price,
      'tax_percent', p_tax_percent,
      'total_amount', v_total,
      'is_replacement', v_is_replacement
    )
  );

  -- Notify accounts team
  IF v_is_replacement THEN
    PERFORM public.create_notification(
      v_po.branch_id,
      'proforma_invoice',
      'Proforma Invoice Updated',
      'Proforma Invoice updated for PO ' || v_po.po_number || ' — PI#' || p_proforma_number || '. Payment processing required.',
      p_po_id,
      'accounts',
      'INFO',
      'purchase'
    );
  ELSE
    PERFORM public.create_notification(
      v_po.branch_id,
      'proforma_invoice',
      'Proforma Invoice Received',
      'Proforma Invoice received for PO ' || v_po.po_number || ' — PI#' || p_proforma_number || '. Payment processing required.',
      p_po_id,
      'accounts',
      'INFO',
      'purchase'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'is_replacement', v_is_replacement,
    'total_amount', v_total
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 5. RPC: Submit Payment Request (Accounts → Manager)
-- ══════════════════════════════════════════════════════════════

DROP FUNCTION IF EXISTS public.submit_payment_request(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.submit_payment_request(
  p_po_id UUID,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_user_id UUID;
  v_user_role TEXT;
BEGIN
  v_user_id := auth.uid();

  SELECT role INTO v_user_role
  FROM public.users WHERE id = v_user_id;

  IF v_user_role IS NULL THEN
    RAISE EXCEPTION 'User profile not found';
  END IF;

  -- Only accounts can submit payment
  IF v_user_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts team can submit payment requests';
  END IF;

  -- Fetch PO
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order not found';
  END IF;

  -- PI must be uploaded
  IF v_po.proforma_invoice_url IS NULL THEN
    RAISE EXCEPTION 'Proforma Invoice not uploaded yet';
  END IF;

  -- Payment must be pending or rejected (allow resubmit after rejection)
  IF v_po.payment_status NOT IN ('pending', 'rejected') THEN
    RAISE EXCEPTION 'Payment request already submitted or approved (status: %)', v_po.payment_status;
  END IF;

  -- Update payment status
  UPDATE public.purchase_orders SET
    payment_status = 'submitted',
    payment_submitted_by = v_user_id,
    payment_submitted_at = NOW(),
    payment_rejection_reason = NULL
  WHERE id = p_po_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_po.branch_id,
    'PAYMENT_REQUEST_SUBMITTED',
    'Payment request submitted for ' || v_po.po_number,
    v_user_id,
    (SELECT name FROM public.users WHERE id = v_user_id),
    jsonb_build_object(
      'po_id', p_po_id,
      'po_number', v_po.po_number,
      'total_amount', v_po.total_amount,
      'proforma_number', v_po.proforma_invoice_number
    )
  );

  -- Notify manager
  PERFORM public.create_notification(
    v_po.branch_id,
    'payment_approval',
    'Payment Approval Required',
    'Payment approval required for PO ' || v_po.po_number || ' — Amount: ₹' || v_po.total_amount::TEXT || ' — PI#' || COALESCE(v_po.proforma_invoice_number, 'N/A'),
    p_po_id,
    'manager',
    'URGENT',
    'purchase'
  );

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'payment_status', 'submitted'
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 6. RPC: Approve / Reject Payment (Manager)
-- ══════════════════════════════════════════════════════════════

DROP FUNCTION IF EXISTS public.approve_payment(UUID, BOOLEAN, TEXT);

CREATE OR REPLACE FUNCTION public.approve_payment(
  p_po_id UUID,
  p_approve BOOLEAN,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po RECORD;
  v_user_id UUID;
  v_user_role TEXT;
  v_new_status TEXT;
BEGIN
  v_user_id := auth.uid();

  SELECT role INTO v_user_role
  FROM public.users WHERE id = v_user_id;

  IF v_user_role IS NULL THEN
    RAISE EXCEPTION 'User profile not found';
  END IF;

  -- Only manager can approve/reject
  IF v_user_role != 'manager' THEN
    RAISE EXCEPTION 'Only managers can approve or reject payments';
  END IF;

  -- Fetch PO
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order not found';
  END IF;

  -- Payment must be submitted
  IF v_po.payment_status != 'submitted' THEN
    RAISE EXCEPTION 'Payment request not in submitted state (status: %)', v_po.payment_status;
  END IF;

  IF p_approve THEN
    v_new_status := 'approved';
  ELSE
    v_new_status := 'rejected';
  END IF;

  -- Update payment status
  UPDATE public.purchase_orders SET
    payment_status = v_new_status,
    payment_approved_by = v_user_id,
    payment_approved_at = NOW(),
    payment_rejection_reason = CASE WHEN NOT p_approve THEN p_notes ELSE NULL END
  WHERE id = p_po_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_po.branch_id,
    CASE WHEN p_approve THEN 'PAYMENT_APPROVED' ELSE 'PAYMENT_REJECTED' END,
    CASE WHEN p_approve
      THEN 'Payment approved for ' || v_po.po_number
      ELSE 'Payment rejected for ' || v_po.po_number || ' — Reason: ' || COALESCE(p_notes, 'N/A')
    END,
    v_user_id,
    (SELECT name FROM public.users WHERE id = v_user_id),
    jsonb_build_object(
      'po_id', p_po_id,
      'po_number', v_po.po_number,
      'total_amount', v_po.total_amount,
      'approved', p_approve,
      'reason', p_notes
    )
  );

  -- Notify accounts
  IF p_approve THEN
    PERFORM public.create_notification(
      v_po.branch_id,
      'payment_approved',
      'Payment Approved',
      'Payment approved for PO ' || v_po.po_number || ' — Amount: ₹' || v_po.total_amount::TEXT,
      p_po_id,
      'accounts',
      'SUCCESS',
      'purchase'
    );
  ELSE
    PERFORM public.create_notification(
      v_po.branch_id,
      'payment_rejected',
      'Payment Rejected',
      'Payment rejected for PO ' || v_po.po_number || ' — Reason: ' || COALESCE(p_notes, 'N/A'),
      p_po_id,
      'accounts',
      'WARNING',
      'purchase'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'payment_status', v_new_status
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 7. INDEXES
-- ══════════════════════════════════════════════════════════════

CREATE INDEX IF NOT EXISTS idx_purchase_orders_payment_status
  ON public.purchase_orders(payment_status);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_proforma_number
  ON public.purchase_orders(proforma_invoice_number);

-- ══════════════════════════════════════════════════════════════
-- 8. NOTIFICATION type CHECK (extend whatsapp_queue if needed)
-- ══════════════════════════════════════════════════════════════

-- Note: notifications table has no CHECK on 'type' column, so no change needed.
-- whatsapp_queue has a CHECK on message_type. Add 'proforma_invoice' if we want WhatsApp notifications for PI.
-- For now, we use the in-app notification system only for PI workflow.
