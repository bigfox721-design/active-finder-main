-- Process 21: Manager Exception and Final Approval Workflow
-- Centralized exception queue for QA, Production, Purchase, and Accounts.
-- Manager reviews exceptions with required reason. Backend enforces role.

-- ════════════════════════════════════════════════════════════════
-- 1. Manager Exceptions table
-- ════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.manager_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  exception_type TEXT NOT NULL,
  module TEXT NOT NULL,
  related_record_id UUID,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT,
  quantity INT,
  reason TEXT NOT NULL,
  requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_by_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_by_name TEXT,
  review_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  metadata JSONB
);

CREATE INDEX IF NOT EXISTS idx_manager_exceptions_branch ON public.manager_exceptions(branch_id);
CREATE INDEX IF NOT EXISTS idx_manager_exceptions_status ON public.manager_exceptions(status);
CREATE INDEX IF NOT EXISTS idx_manager_exceptions_module ON public.manager_exceptions(module);
CREATE INDEX IF NOT EXISTS idx_manager_exceptions_type ON public.manager_exceptions(exception_type);

ALTER TABLE public.manager_exceptions ENABLE ROW LEVEL SECURITY;

-- Managers can do everything
DROP POLICY IF EXISTS "manager_all_exceptions" ON public.manager_exceptions;
CREATE POLICY "manager_all_exceptions"
  ON public.manager_exceptions FOR ALL
  USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'manager')
  );

-- All authenticated can read (for dashboard display)
DROP POLICY IF EXISTS "auth_read_exceptions" ON public.manager_exceptions;
CREATE POLICY "auth_read_exceptions"
  ON public.manager_exceptions FOR SELECT
  USING (auth.role() = 'authenticated');

-- All authenticated can insert (to create exceptions from any module)
DROP POLICY IF EXISTS "auth_insert_exceptions" ON public.manager_exceptions;
CREATE POLICY "auth_insert_exceptions"
  ON public.manager_exceptions FOR INSERT
  WITH CHECK (auth.role() = 'authenticated');

-- ════════════════════════════════════════════════════════════════
-- 2. RPC: Create manager exception (with duplicate prevention)
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.create_manager_exception(
  p_branch_id UUID,
  p_exception_type TEXT,
  p_module TEXT,
  p_related_record_id UUID DEFAULT NULL,
  p_product_id UUID DEFAULT NULL,
  p_product_name TEXT DEFAULT NULL,
  p_quantity INT DEFAULT NULL,
  p_reason TEXT DEFAULT NULL,
  p_metadata JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user RECORD;
  v_exception_id UUID;
  v_existing UUID;
BEGIN
  -- Get user info
  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not authenticated';
  END IF;

  -- Prevent duplicate: check for pending exception on same record
  IF p_related_record_id IS NOT NULL THEN
    SELECT id INTO v_existing
    FROM public.manager_exceptions
    WHERE related_record_id = p_related_record_id
      AND exception_type = p_exception_type
      AND status = 'pending'
    LIMIT 1;

    IF v_existing IS NOT NULL THEN
      RAISE EXCEPTION 'A pending exception already exists for this record';
    END IF;
  END IF;

  -- Insert exception
  INSERT INTO public.manager_exceptions (
    branch_id, exception_type, module, related_record_id,
    product_id, product_name, quantity, reason,
    requested_by, requested_by_name, metadata
  ) VALUES (
    p_branch_id, p_exception_type, p_module, p_related_record_id,
    p_product_id, p_product_name, p_quantity, p_reason,
    auth.uid(),
    COALESCE(v_user.raw_user_meta_data ->> 'name', v_user.email, 'Unknown'),
    p_metadata
  ) RETURNING id INTO v_exception_id;

  -- Activity log: EXCEPTION_CREATED
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    p_branch_id, p_product_id, 'EXCEPTION_CREATED',
    'Manager exception created: ' || p_exception_type || ' (' || p_module || ')'
      || COALESCE(' — ' || p_product_name, '')
      || COALESCE(' — Qty: ' || p_quantity, ''),
    auth.uid(),
    COALESCE(v_user.raw_user_meta_data ->> 'name', v_user.email, 'Unknown'),
    COALESCE(v_user.raw_user_meta_data ->> 'role', 'unknown'),
    jsonb_build_object(
      'exception_id', v_exception_id,
      'exception_type', p_exception_type,
      'module', p_module,
      'related_record_id', p_related_record_id,
      'product_name', p_product_name,
      'quantity', p_quantity
    )
  );

  -- Notification to manager
  INSERT INTO public.notifications (
    branch_id, type, title, message, reference_id, target_role
  ) VALUES (
    p_branch_id,
    'manager_exception',
    'Exception: ' || p_exception_type || ' — ' || COALESCE(p_product_name, p_module),
    p_reason
      || COALESCE(E'\nModule: ' || p_module, '')
      || COALESCE(E'\nQty: ' || p_quantity, '')
      || E'\nRequested by: ' || COALESCE(v_user.raw_user_meta_data ->> 'name', v_user.email, 'Unknown'),
    v_exception_id,
    'manager'
  );

  RETURN jsonb_build_object(
    'success', true,
    'exception_id', v_exception_id,
    'exception_type', p_exception_type,
    'status', 'pending'
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 3. RPC: Review exception (manager only, requires reason)
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.review_manager_exception(
  p_exception_id UUID,
  p_status TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ex RECORD;
  v_user RECORD;
BEGIN
  -- Manager role check (backend enforcement)
  IF NOT EXISTS (
    SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'manager'
  ) THEN
    RAISE EXCEPTION 'Only managers can review exceptions';
  END IF;

  IF p_status NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Status must be approved or rejected';
  END IF;

  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'A reason is required when approving or rejecting an exception';
  END IF;

  SELECT * INTO v_ex
  FROM public.manager_exceptions
  WHERE id = p_exception_id AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exception not found or not in pending status';
  END IF;

  -- Get user info
  SELECT id, email, raw_user_meta_data INTO v_user
  FROM auth.users WHERE id = auth.uid();

  -- Update exception
  UPDATE public.manager_exceptions
  SET status = p_status,
      reviewed_by = auth.uid(),
      reviewed_by_name = COALESCE(v_user.raw_user_meta_data ->> 'name', v_user.email, 'Unknown'),
      review_reason = p_reason,
      reviewed_at = NOW()
  WHERE id = p_exception_id;

  -- Activity log
  INSERT INTO public.activity_logs (
    branch_id, product_id, action, description, user_id, user_name, user_role, metadata
  ) VALUES (
    v_ex.branch_id, v_ex.product_id,
    CASE WHEN p_status = 'approved' THEN 'EXCEPTION_APPROVED' ELSE 'EXCEPTION_REJECTED' END,
    'Exception ' || p_status || ': ' || v_ex.exception_type || ' (' || v_ex.module || ')'
      || COALESCE(' — ' || v_ex.product_name, '')
      || '. Reason: ' || p_reason,
    auth.uid(),
    COALESCE(v_user.raw_user_meta_data ->> 'name', v_user.email, 'Unknown'),
    'manager',
    jsonb_build_object(
      'exception_id', p_exception_id,
      'exception_type', v_ex.exception_type,
      'module', v_ex.module,
      'decision', p_status,
      'review_reason', p_reason,
      'related_record_id', v_ex.related_record_id
    )
  );

  -- Notify requester
  IF v_ex.requested_by IS NOT NULL THEN
    INSERT INTO public.notifications (
      branch_id, type, title, message, reference_id, target_role
    ) VALUES (
      v_ex.branch_id,
      CASE WHEN p_status = 'approved' THEN 'manager_exception_approved' ELSE 'manager_exception_rejected' END,
      'Exception ' || p_status || ' — ' || COALESCE(v_ex.product_name, v_ex.exception_type),
      'Your exception request has been ' || p_status || '.' || E'\nType: ' || v_ex.exception_type
        || E'\nReason: ' || p_reason,
      p_exception_id,
      NULL
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'exception_id', p_exception_id,
    'status', p_status,
    'reviewed_by', auth.uid(),
    'reviewed_at', NOW()
  );
END;
$$;

-- ════════════════════════════════════════════════════════════════
-- 4. View: Manager exceptions with product info
-- ════════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.manager_exceptions_view AS
SELECT
  me.*,
  p.name AS product_display_name,
  reviewer.email AS reviewer_email
FROM public.manager_exceptions me
LEFT JOIN public.products p ON p.id = me.product_id
LEFT JOIN auth.users reviewer ON reviewer.id = me.reviewed_by;
