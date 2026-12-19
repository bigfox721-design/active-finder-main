-- =============================================================================
-- Phase 1: Sales Orders Cancellation Workflow
-- Promoted from: supabase/drafts/20261209000004_sales_order_cancellation_workflow.DRAFT.sql
--
-- This migration MUST run AFTER 20261209000002_bigforks_sales_orders.sql.
-- It adds the cancellation requester metadata, audit event enhancements,
-- new cancellation functions, and modifies existing function behavior.
--
-- BEHAVIOR:
-- - Accounts can directly cancel draft Sales Orders.
-- - Accounts can request cancellation of confirmed Sales Orders (already exists).
-- - Confirmed orders remain confirmed while cancellation is pending.
-- - Only Managers can approve or reject pending cancellation requests.
-- - Managers cannot directly cancel confirmed orders without a pending request.
-- - Approval finalizes cancellation and records the approving Manager.
-- - Rejection preserves the original requester ID, request timestamp and reason
--   before clearing pending request metadata.
-- - No stock restoration, allocation release or deduction reversal.
-- - Invoice cancellation remains separate.
-- - Documents and existing audit history preserved.
-- =============================================================================

-- =============================================================================
-- 1. Add cancellation_requester_id to bigforks_sales_orders
--    Stores the account ID that requested cancellation, for use by
--    approve_bigfox_sales_order_cancellation and reject_bigfox_sales_order_cancellation.
-- =============================================================================
ALTER TABLE public.bigforks_sales_orders ADD COLUMN cancellation_requester_id UUID NULL REFERENCES auth.users(id);

-- =============================================================================
-- 2. Add five new columns to bigforks_sales_order_audit_events
--    These preserve complete request context through approval/rejection cycles.
-- =============================================================================
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN requester_id UUID NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN request_timestamp TIMESTAMPTZ NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN preserved_reason TEXT NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN approver_manager_id UUID NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN rejector_manager_id UUID NULL;

-- =============================================================================
-- 3. Update the audit action CHECK constraint
--    Add 'draft_cancel' action type for draft cancellation events.
-- =============================================================================
-- Drop existing constraint if it exists (idempotent)
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT constraint_name INTO constraint_name
  FROM information_schema.table_constraints
  WHERE table_name = 'bigforks_sales_order_audit_events'
    AND constraint_type = 'CHECK'
    AND constraint_name LIKE 'action%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.bigforks_sales_order_audit_events DROP CONSTRAINT ' || constraint_name;
  END IF;
END$$;

-- Add updated constraint with 'draft_cancel' action type
ALTER TABLE public.bigforks_sales_order_audit_events
  ADD CONSTRAINT action_check
  CHECK (action IN ('create','update','cancel','invoice_cancel',
                    'cancellation_request','cancellation_approved',
                    'cancellation_rejected','draft_cancel'));

-- =============================================================================
-- 4. Modify cancel_bigfox_sales_order function
--    Add pending cancellation request check (Rule 5).
--    Managers can only finalize cancellation when a pending request exists.
--    If no pending request, raise a clear error directing to the request path.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order_status TEXT;
  v_cancellation_requested_at TIMESTAMPTZ;
BEGIN
  PERFORM public.assert_not_maintenance();

  -- Role check: only managers
  IF v_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only Managers can cancel confirmed Sales Orders';
  END IF;

  -- Rule 5: Pending cancellation request required before finalizing
  SELECT status, cancellation_requested_at INTO v_order_status, v_cancellation_requested_at
  FROM public.bigforks_sales_orders WHERE id = p_order_id;

  IF v_cancellation_requested_at IS NULL THEN
    RAISE EXCEPTION 'A cancellation request must be pending before finalizing cancellation. Submit a cancellation request first. Use "Request Cancellation" to submit a request.';
  END IF;

  -- Proceed with cancellation
  UPDATE public.bigforks_sales_orders
    SET status = 'cancelled',
        cancelled_by = auth.uid(),
        cancelled_at = NOW(),
        cancel_reason = p_reason
    WHERE id = p_order_id;

  -- Insert audit event
  INSERT INTO public.bigforks_sales_order_audit_events (
    sales_order_id, action, user_id, action_at
  ) VALUES (
    p_order_id, 'cancel', auth.uid(), NOW()
  );

  RETURN jsonb_build_object('status', 'cancelled', 'order_id', p_order_id);
END;
$$;

-- =============================================================================
-- 5. Create cancel_bigfox_sales_order_draft function
--    Accounts-only draft cancellation.
--    Accounts can directly cancel draft Sales Orders.
--    Managers cannot directly cancel draft orders.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.cancel_bigfox_sales_order_draft(p_order_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order_status TEXT;
BEGIN
  PERFORM public.assert_not_maintenance();

  -- Rule: Accounts-only draft cancellation
  IF v_role IS DISTINCT FROM 'accounts' THEN
    RAISE EXCEPTION 'Only Accounts can cancel draft Sales Orders. Managers must use the request cancellation path.';
  END IF;

  -- Verify order exists and is in draft status
  SELECT status INTO v_order_status
  FROM public.bigforks_sales_orders WHERE id = p_order_id;

  IF v_order_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Sales Order is not in draft status; only draft orders can be cancelled directly.';
  END IF;

  -- Update order to cancelled
  UPDATE public.bigforks_sales_orders
    SET status = 'cancelled',
        cancelled_by = auth.uid(),
        cancelled_at = NOW(),
        cancel_reason = p_reason,
        cancellation_requester_id = auth.uid()
    WHERE id = p_order_id;

  -- Insert audit event
  INSERT INTO public.bigforks_sales_order_audit_events (
    sales_order_id, action, user_id, cancel_reason, requester_id, details
  ) VALUES (
    p_order_id, 'draft_cancel', auth.uid(), p_reason, auth.uid(),
    jsonb_build_object('original_status', 'draft', 'order_id', p_order_id)
  );

  RETURN jsonb_build_object('status', 'cancelled', 'order_id', p_order_id, 'was_draft', TRUE);
END;
$$;

-- =============================================================================
-- 6. Create approve_bigfox_sales_order_cancellation function
--    Manager-only approval of pending cancellation requests.
--    Approval finalizes cancellation and records the approving Manager.
--    Preserves original requester, request timestamp, and reason in audit event.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.approve_bigfox_sales_order_cancellation(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order_status TEXT;
  v_cancellation_requested_at TIMESTAMPTZ;
  v_requester_id UUID;
  v_original_reason TEXT;
  v_request_timestamp TIMESTAMPTZ;
BEGIN
  PERFORM public.assert_not_maintenance();

  -- Rule: Only Managers can approve
  IF v_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only Managers can approve cancellation requests';
  END IF;

  -- Acquire row lock and recheck pending status (concurrency safeguard)
  SELECT status, cancellation_requested_at INTO v_order_status, v_cancellation_requested_at
  FROM public.bigforks_sales_orders WHERE id = p_order_id FOR UPDATE;

  -- Post-lock recheck: if another transaction already processed this request
  IF v_cancellation_requested_at IS NULL THEN
    RAISE EXCEPTION 'This cancellation request has already been processed. The order is now %', 
      CASE WHEN v_order_status = 'cancelled' THEN 'cancelled' ELSE 'confirmed' END;
  END IF;

  -- Read original request metadata from order columns (using SELECT ... INTO)
  SELECT cancellation_requester_id, cancellation_request_reason, cancellation_requested_at
    INTO v_requester_id, v_original_reason, v_request_timestamp
    FROM public.bigforks_sales_orders WHERE id = p_order_id;

  -- Update order: finalize cancellation
  UPDATE public.bigforks_sales_orders
    SET status = 'cancelled',
        cancelled_by = auth.uid(),
        cancelled_at = NOW(),
        cancel_reason = v_original_reason
    WHERE id = p_order_id;

  -- Insert audit event with full preservation
  INSERT INTO public.bigforks_sales_order_audit_events (
    sales_order_id, action, user_id, requester_id, request_timestamp,
    approver_manager_id, preserved_reason, details
  ) VALUES (
    p_order_id, 'cancellation_approved', auth.uid(), v_requester_id,
    v_request_timestamp, auth.uid(), v_original_reason,
    jsonb_build_object('order_id', p_order_id, 'was_pending', TRUE,
                       'original_reason', v_original_reason)
  );

  -- Clear pending request metadata
  UPDATE public.bigforks_sales_orders
    SET cancellation_requested_at = NULL,
        cancellation_request_reason = NULL,
        cancellation_requester_id = NULL
    WHERE id = p_order_id;

  RETURN jsonb_build_object('status', 'cancelled', 'order_id', p_order_id,
                            'approved_by', auth.uid(), 'approved_at', NOW());
END;
$$;

-- =============================================================================
-- 7. Create reject_bigfox_sales_order_cancellation function
--    Manager-only rejection of pending cancellation requests.
--    Rejection keeps the order confirmed and preserves the original request
--    details in the audit event before clearing pending request metadata.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.reject_bigfox_sales_order_cancellation(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order_status TEXT;
  v_cancellation_requested_at TIMESTAMPTZ;
  v_requester_id UUID;
  v_original_reason TEXT;
  v_request_timestamp TIMESTAMPTZ;
BEGIN
  PERFORM public.assert_not_maintenance();

  -- Rule: Only Managers can reject
  IF v_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only Managers can reject cancellation requests';
  END IF;

  -- Acquire row lock and recheck pending status (concurrency safeguard)
  SELECT status, cancellation_requested_at INTO v_order_status, v_cancellation_requested_at
  FROM public.bigforks_sales_orders WHERE id = p_order_id FOR UPDATE;

  -- Post-lock recheck: if another transaction already processed this request
  IF v_cancellation_requested_at IS NULL THEN
    RAISE EXCEPTION 'This cancellation request has already been processed. The order is now %', 
      CASE WHEN v_order_status = 'cancelled' THEN 'cancelled' ELSE 'confirmed' END;
  END IF;

  -- Read original request metadata BEFORE clearing (using SELECT ... INTO)
  SELECT cancellation_requester_id, cancellation_request_reason, cancellation_requested_at
    INTO v_requester_id, v_original_reason, v_request_timestamp
    FROM public.bigforks_sales_orders WHERE id = p_order_id;

  -- Insert audit event with preserved metadata
  INSERT INTO public.bigforks_sales_order_audit_events (
    sales_order_id, action, user_id, requester_id, request_timestamp,
    rejector_manager_id, preserved_reason, details
  ) VALUES (
    p_order_id, 'cancellation_rejected', auth.uid(), v_requester_id,
    v_request_timestamp, auth.uid(), v_original_reason,
    jsonb_build_object('order_id', p_order_id, 'was_pending', TRUE,
                       'original_reason', v_original_reason)
  );

  -- Keep the order confirmed (no status change)
  -- Clear pending request metadata
  UPDATE public.bigforks_sales_orders
    SET cancellation_requested_at = NULL,
        cancellation_request_reason = NULL,
        cancellation_requester_id = NULL
    WHERE id = p_order_id;

  RETURN jsonb_build_object('status', 'confirmed', 'order_id', p_order_id,
                            'rejected_by', auth.uid(), 'rejected_at', NOW(),
                            'was_pending', TRUE);
END;
$$;

-- =============================================================================
-- 8. Set EXECUTE permissions and revoke unauthorized access
-- =============================================================================
-- New functions: grant to authenticated users only
GRANT EXECUTE ON FUNCTION public.cancel_bigfox_sales_order_draft(UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.cancel_bigfox_sales_order_draft(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;

-- Modified existing function: permissions unchanged (already set from Migration 2)
-- These were already set in 20261209000002 and remain valid.

-- Existing functions: permissions unchanged
GRANT EXECUTE ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) FROM PUBLIC, anon;

-- =============================================================================
-- End of Sales Orders Cancellation Workflow Migration
-- =============================================================================