-- Payment Recording Workflow
-- Adds payment recording columns and record_payment RPC to Purchase Orders.

-- ══════════════════════════════════════════════════════════════
-- 1. ADD PAYMENT RECORDING COLUMNS TO purchase_orders
-- ══════════════════════════════════════════════════════════════

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS payment_amount NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS payment_date DATE,
  ADD COLUMN IF NOT EXISTS payment_method TEXT
    CHECK (payment_method IN ('bank_transfer', 'cheque', 'cash', 'upi', 'rtgs', 'neft', 'other')),
  ADD COLUMN IF NOT EXISTS payment_reference TEXT,
  ADD COLUMN IF NOT EXISTS payment_recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_recorded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_notes TEXT;

-- ══════════════════════════════════════════════════════════════
-- 2. UPDATE payment_status CHECK to include 'completed'
-- ══════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'purchase_orders_payment_status_check'
      AND conrelid = 'public.purchase_orders'::regclass
  ) THEN
    ALTER TABLE public.purchase_orders
      DROP CONSTRAINT purchase_orders_payment_status_check;
  END IF;
END $$;

ALTER TABLE public.purchase_orders
  ADD CONSTRAINT purchase_orders_payment_status_check
    CHECK (payment_status IN ('pending', 'submitted', 'approved', 'rejected', 'completed'));

-- ══════════════════════════════════════════════════════════════
-- 3. RPC: Record Payment (Accounts, after Manager approval)
-- ══════════════════════════════════════════════════════════════

DROP FUNCTION IF EXISTS public.record_payment(UUID, NUMERIC, DATE, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.record_payment(
  p_po_id UUID,
  p_payment_amount NUMERIC,
  p_payment_date DATE,
  p_payment_method TEXT,
  p_payment_reference TEXT DEFAULT NULL,
  p_payment_notes TEXT DEFAULT NULL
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

  -- Get user role
  SELECT role INTO v_user_role
  FROM public.users WHERE id = v_user_id;

  IF v_user_role IS NULL THEN
    RAISE EXCEPTION 'User profile not found';
  END IF;

  -- Only accounts can record payment
  IF v_user_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts team can record payments';
  END IF;

  -- Fetch PO
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order not found';
  END IF;

  -- Payment must be approved
  IF v_po.payment_status != 'approved' THEN
    RAISE EXCEPTION 'Payment must be approved before recording (current status: %)', v_po.payment_status;
  END IF;

  -- Validate payment amount
  IF p_payment_amount IS NULL OR p_payment_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than 0';
  END IF;

  -- Validate payment date
  IF p_payment_date IS NULL THEN
    RAISE EXCEPTION 'Payment date is required';
  END IF;

  -- Validate payment method
  IF p_payment_method IS NULL OR p_payment_method NOT IN ('bank_transfer', 'cheque', 'cash', 'upi', 'rtgs', 'neft', 'other') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  -- Prevent duplicate payment (idempotency check)
  IF v_po.payment_status = 'completed' THEN
    RAISE EXCEPTION 'Payment has already been recorded for this PO';
  END IF;

  -- Update PO with payment details
  UPDATE public.purchase_orders SET
    payment_status = 'completed',
    payment_amount = p_payment_amount,
    payment_date = p_payment_date,
    payment_method = p_payment_method,
    payment_reference = p_payment_reference,
    payment_recorded_by = v_user_id,
    payment_recorded_at = NOW(),
    payment_notes = p_payment_notes
  WHERE id = p_po_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, metadata
  ) VALUES (
    v_po.branch_id,
    'PAYMENT_RECORDED',
    'Payment recorded for ' || v_po.po_number || ' — ₹' || p_payment_amount::TEXT || ' via ' || p_payment_method,
    v_user_id,
    (SELECT name FROM public.users WHERE id = v_user_id),
    jsonb_build_object(
      'po_id', p_po_id,
      'po_number', v_po.po_number,
      'payment_amount', p_payment_amount,
      'payment_date', p_payment_date,
      'payment_method', p_payment_method,
      'payment_reference', p_payment_reference,
      'approved_by', v_po.payment_approved_by
    )
  );

  -- Notify purchase team
  PERFORM public.create_notification(
    v_po.branch_id,
    'payment_completed',
    'Payment Completed',
    'Payment completed for PO ' || v_po.po_number || ' — ₹' || p_payment_amount::TEXT || ' via ' || p_payment_method,
    p_po_id,
    'purchase',
    'SUCCESS',
    'purchase'
  );

  -- Notify manager
  PERFORM public.create_notification(
    v_po.branch_id,
    'payment_completed',
    'Payment Completed',
    'Payment completed for PO ' || v_po.po_number || ' — ₹' || p_payment_amount::TEXT || ' via ' || p_payment_method,
    p_po_id,
    'manager',
    'SUCCESS',
    'purchase'
  );

  RETURN jsonb_build_object(
    'success', true,
    'po_id', p_po_id,
    'payment_status', 'completed',
    'payment_amount', p_payment_amount
  );
END;
$$;

-- ══════════════════════════════════════════════════════════════
-- 4. INDEXES
-- ══════════════════════════════════════════════════════════════

CREATE INDEX IF NOT EXISTS idx_purchase_orders_payment_method
  ON public.purchase_orders(payment_method);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_payment_date
  ON public.purchase_orders(payment_date);
