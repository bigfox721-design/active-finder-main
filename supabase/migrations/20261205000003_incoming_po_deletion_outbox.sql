-- ============================================================================
-- Phase M2.1 - Incoming Customer Production Order: complete safe deletion
-- ============================================================================
-- Module : Incoming Production Order (customer PO PDF lifecycle)
-- Phase  : M2.1 - deletion lifecycle correction (transactional outbox)
--
-- Purpose:
--   * delete_incoming_production_order now runs as one atomic database
--     transaction: actor/role/branch validation + deletion tombstone audit +
--     cleanup job registration + dependent row deletion all commit together.
--   * The exact storage bucket and object paths requiring physical cleanup are
--     recorded in the incoming_po_deletion_jobs outbox table before the order
--     rows are deleted. The outbox row intentionally has no FK to the order, so
--     it survives the order deletion.
--   * The function no longer deletes storage objects through direct SQL
--     (DELETE FROM storage.objects); physical cleanup is delegated to the
--     trusted server-side cleanup worker through the Supabase Storage API.
--   * claim_incoming_po_deletion_jobs provides an atomic, SKIP LOCKED claim for
--     the worker; failed jobs are retried with a bounded attempt count.
--
-- Out of scope for M2.1 (later phases): generated types regeneration (M8).
--
-- Safety: local migration file only. NOT executed. No BEGIN/COMMIT.

CREATE TABLE IF NOT EXISTS public.incoming_po_deletion_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Deliberately no FK to incoming_production_orders: the outbox row MUST
  -- survive the order deletion so the worker can still remove Storage objects.
  order_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  bucket TEXT NOT NULL,
  paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'succeeded', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  -- Bounded retry ceiling. The claim RPC refuses to claim at/over this value.
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  last_error TEXT,
  -- Earliest time the next attempt may run. NULL for terminal jobs.
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Set only when the job reaches a terminal state (succeeded or exhausted).
  processed_at TIMESTAMPTZ
);

-- Idempotent upgrade path if an earlier draft of this migration was applied
-- without the retry columns.
ALTER TABLE public.incoming_po_deletion_jobs
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ALTER COLUMN paths SET DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS incoming_po_deletion_jobs_status_created_at_idx
  ON public.incoming_po_deletion_jobs (status, created_at);

CREATE INDEX IF NOT EXISTS incoming_po_deletion_jobs_claim_idx
  ON public.incoming_po_deletion_jobs (status, next_attempt_at, created_at);

ALTER TABLE public.incoming_po_deletion_jobs ENABLE ROW LEVEL SECURITY;

-- Worker-only table. No RLS policies are defined on purpose: anon and
-- authenticated are denied even if Supabase default grants exist. The trusted
-- server-side worker uses the service-role client (server-only module), which
-- bypasses RLS. The browser never receives a service-role key.
REVOKE ALL ON TABLE public.incoming_po_deletion_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.incoming_po_deletion_jobs TO service_role;

CREATE OR REPLACE FUNCTION public.delete_incoming_production_order(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role   TEXT := public.get_current_user_role();
  v_order  public.incoming_production_orders%ROWTYPE;
  v_job_id UUID;
  v_paths JSONB;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can delete incoming production orders';
  END IF;

  SELECT * INTO v_order
  FROM public.incoming_production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Incoming production order % not found', p_order_id;
  END IF;

  IF NOT public.user_can_access_incoming_po_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this order';
  END IF;

  -- revision_of and revision_source_id are both ON DELETE RESTRICT. Refuse with
  -- an actionable message instead of surfacing a raw FK violation. Revisions
  -- must be deleted newest-first so the chain is never orphaned.
  IF EXISTS (
    SELECT 1
    FROM public.incoming_production_orders o
    WHERE o.revision_of = p_order_id
       OR o.revision_source_id = p_order_id
  ) THEN
    RAISE EXCEPTION 'This order is referenced by a later revision and cannot be deleted; delete the newest revision first';
  END IF;

  -- Retain ALL previously recorded audit events and append a deletion
  -- tombstone. Prior audit rows are never removed; the audit link to the order
  -- is ON DELETE SET NULL, so those events survive the order deletion itself.
  PERFORM public.record_incoming_po_audit(
    p_order_id,
    'incoming_po_deleted',
    'order',
    p_order_id,
    jsonb_build_object(
      'status', v_order.status,
      'po_number', v_order.po_number,
      'revision_no', v_order.revision_no
    ),
    jsonb_build_object(
      'deleted', true,
      'po_number', v_order.po_number,
      'customer_name_raw', v_order.customer_name_raw
    ),
    NULL,
    jsonb_build_object(
      'deleted', true,
      'reason', 'manual_delete',
      'branch_id', v_order.branch_id
    )
  );

  -- Register the exact storage cleanup target in the transactional outbox
  -- before deleting dependent rows. order_id has no FK, so this row survives.
  v_paths := COALESCE(
    (
      SELECT jsonb_agg(to_jsonb(d.storage_path))
        FROM public.incoming_production_order_documents d
       WHERE d.order_id = v_order.id
         AND d.storage_path IS NOT NULL
    ),
    '[]'::jsonb
  );

  INSERT INTO public.incoming_po_deletion_jobs (order_id, branch_id, bucket, paths, status)
  VALUES (v_order.id, v_order.branch_id, 'incoming-production-orders', v_paths, 'pending')
  RETURNING id INTO v_job_id;

  -- Child rows are deleted before the parent. Both child FKs are ON DELETE
  -- CASCADE, but deleting explicitly keeps the ordering obvious and avoids
  -- depending on cascade timing. Audit rows are intentionally NOT deleted:
  -- their order_id is set to NULL by the FK so the history is preserved.
  DELETE FROM public.incoming_production_order_documents
   WHERE order_id = p_order_id;

  DELETE FROM public.incoming_production_order_items
   WHERE order_id = p_order_id;

  DELETE FROM public.incoming_production_orders
   WHERE id = p_order_id;

  PERFORM public.log_incoming_po_activity(
    v_order.branch_id,
    'incoming_po_deleted',
    'Incoming customer production order deleted',
    jsonb_build_object('order_id', p_order_id, 'deleted', true)
  );

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'deleted', true,
    'cleanup_job_id', v_job_id,
    'cleanup_status', 'pending',
    'cleanup_bucket', 'incoming-production-orders',
    'cleanup_paths', v_paths
  );
END;
$$;


-- ----------------------------------------------------------------------------
-- Atomic worker claim.
--
-- Locks candidate rows with FOR UPDATE SKIP LOCKED, moves them to `processing`
-- and increments attempt_count in one statement. Concurrent workers therefore
-- receive disjoint job sets. Jobs abandoned in `processing` by a crashed worker
-- are reclaimable after 15 minutes; a crashed job that has already used all of
-- its attempts is finalised as terminal `failed` first.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_incoming_po_deletion_jobs(p_limit INTEGER DEFAULT 10)
RETURNS SETOF public.incoming_po_deletion_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit INTEGER := greatest(1, least(coalesce(p_limit, 10), 50));
BEGIN
  -- Finalise exhausted jobs abandoned by a crashed worker.
  UPDATE public.incoming_po_deletion_jobs
     SET status = 'failed',
         processed_at = now(),
         updated_at = now(),
         next_attempt_at = NULL,
         last_error = COALESCE(last_error, 'Worker abandoned the job after the maximum attempt count')
   WHERE status = 'processing'
     AND attempt_count >= max_attempts
     AND updated_at < now() - interval '15 minutes';

  RETURN QUERY
  WITH claimed AS (
    SELECT id
    FROM public.incoming_po_deletion_jobs
    WHERE attempt_count < max_attempts
      AND (
        (status = 'pending' AND next_attempt_at <= now())
        OR (status = 'failed' AND next_attempt_at IS NOT NULL AND next_attempt_at <= now())
        OR (status = 'processing' AND updated_at < now() - interval '15 minutes')
      )
    ORDER BY created_at
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.incoming_po_deletion_jobs j
       SET status = 'processing',
           attempt_count = j.attempt_count + 1,
           updated_at = now()
      FROM claimed
     WHERE j.id = claimed.id
    RETURNING j.*
  )
  SELECT * FROM updated;
END;
$$;


-- The delete RPC is called by the authenticated, user-scoped client. The RPC
-- re-checks role and branch internally.
REVOKE ALL ON FUNCTION public.delete_incoming_production_order(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_incoming_production_order(UUID) TO authenticated;

-- The claim RPC is worker-only (service role / trusted server functions).
REVOKE ALL ON FUNCTION public.claim_incoming_po_deletion_jobs(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_incoming_po_deletion_jobs(INTEGER) TO service_role;
