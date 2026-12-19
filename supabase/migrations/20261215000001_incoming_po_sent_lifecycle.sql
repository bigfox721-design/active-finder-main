-- ============================================================================
-- INCOMING PO  <->  SALES ORDER  LINK  +  AUTOMATIC "SENT" LIFECYCLE
--
-- Product rules (approved):
--   1. `so_number` stays the company's internal sales-order number.
--      The customer's PO number is stored separately in
--      `bigfox_sales_orders.customer_po_number` and is the key that links a
--      sales order to an incoming production order.
--   2. One incoming PO can produce exactly ONE sales order (unique index on
--      `bigfox_sales_orders.incoming_order_id`).
--   3. The incoming PO becomes `sent` automatically only when ALL active,
--      non-cancelled invoices of its sales order have a confirmed,
--      customer-sealed triplicate receipt. If any triplicate is pending the
--      PO stays `draft`. The dates/actors come from the existing
--      `bigfox_sales_order_invoice_receipts` rows (no parallel workflow).
--   4. Cancelling or reopening the sales order reverts the PO to `draft` and
--      records the transition (reason, actor, timestamp) in the audit tables.
--
-- The status of an incoming PO is DERIVED. It is never edited by hand.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. PO-number normalizer
--    "PO/2026-014", "po 2026 014" and "PO2026014" must produce the same key.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_po_number(p_value TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT NULLIF(upper(regexp_replace(coalesce(p_value, ''), '[^a-zA-Z0-9]', '', 'g')), '');
$$;

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.bigfox_sales_orders
  ADD COLUMN IF NOT EXISTS customer_po_number TEXT,
  ADD COLUMN IF NOT EXISTS po_number_key TEXT,
  ADD COLUMN IF NOT EXISTS incoming_order_id UUID
    REFERENCES public.incoming_production_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sent_reopened_at TIMESTAMPTZ;

-- One incoming PO -> at most one sales order.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bfso_incoming_order
  ON public.bigfox_sales_orders(incoming_order_id)
  WHERE incoming_order_id IS NOT NULL;

-- Incoming PO reference uniqueness within branch:
-- An Incoming PO reference number must be unique across Sales Orders within the same branch.
-- One Incoming PO reference can be assigned to a maximum of one Sales Order.
-- A second Sales Order attempting to use the same Incoming PO reference in that branch
-- must be rejected with a clear validation message.
-- Sales Orders without an Incoming PO reference (po_number_key IS NULL)
-- must remain supported where permitted by the existing workflow.
-- The uniqueness check uses the canonical po_number_key (normalized per 
-- normalize_po_number rules: uppercase, remove non-alphanumeric characters), 
-- ensuring logically identical references (e.g., "PO 123" vs "PO123") are rejected.
CREATE UNIQUE INDEX IF NOT EXISTS uq_so_branch_po_ref
  ON public.bigfox_sales_orders(branch_id, po_number_key)
  WHERE po_number_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bfso_po_key
  ON public.bigfox_sales_orders(branch_id, po_number_key);

ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Denormalized pointer + number so every role that may read a PO (including
  -- 'user') can show the linked sales order without needing sales-order RLS.
  ADD COLUMN IF NOT EXISTS sales_order_id UUID
    REFERENCES public.bigfox_sales_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sales_order_number TEXT;

CREATE INDEX IF NOT EXISTS idx_incoming_po_sales_order
  ON public.incoming_production_orders(sales_order_id);

-- Helpful expression index for the resolver.
CREATE INDEX IF NOT EXISTS idx_incoming_po_number_key
  ON public.incoming_production_orders(
    branch_id, public.normalize_po_number(po_number)
  );

-- ---------------------------------------------------------------------------
-- 2. Status domains
-- ---------------------------------------------------------------------------
ALTER TABLE public.bigfox_sales_orders
  DROP CONSTRAINT IF EXISTS bigfox_sales_orders_status_check;
ALTER TABLE public.bigfox_sales_orders
  ADD CONSTRAINT bigfox_sales_orders_status_check
  CHECK (status IN ('draft', 'confirmed', 'sent', 'cancelled'));

-- The incoming-PO table predates this repository's migrations, so its status
-- CHECK constraints are dropped by DEFINITION match rather than by guessed
-- names. This must happen BEFORE the data update below, because the deployed
-- schema also carries paired constraints such as
--   CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL AND ...))
--   CHECK (status <> 'draft' OR (confirmed_at IS NULL AND rejected_at IS NULL))
-- which would reject the migration of existing `confirmed` rows to `draft`.
-- `\mstatus\M` matches the standalone column name and deliberately ignores
-- `extraction_status` (underscore is a word character).
DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  FOR v_constraint IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.incoming_production_orders'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ~* '\mstatus\M'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.incoming_production_orders DROP CONSTRAINT %I',
      v_constraint.conname
    );
  END LOOP;
END $$;

-- `confirmed` had no workflow behind it (there is no confirm action anywhere),
-- so existing rows become the neutral `draft`. Any leftover confirmation
-- timestamps are harmless once the paired constraints above are gone.
UPDATE public.incoming_production_orders
   SET status = 'draft'
 WHERE status NOT IN ('draft', 'sent', 'rejected');

ALTER TABLE public.incoming_production_orders
  ADD CONSTRAINT incoming_production_orders_status_check
  CHECK (status IN ('draft', 'sent', 'rejected'));

-- ---------------------------------------------------------------------------
-- 3. Audit vocabulary
-- ---------------------------------------------------------------------------
-- The action vocabulary must be a SUPERSET of everything the existing BigFox
-- workflow already writes (invoice/document/triplicate actions live in
-- 20261211000001), plus the new lifecycle values. Replacing the CHECK with a
-- narrower list would break invoice creation and triplicate confirmation.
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
    'triplicate_receipt_confirmed', 'stock_deducted',
    'sent', 'reopened', 'po_reference_set'
  ));

-- Same situation as the status check: the incoming-PO audit table is created
-- outside this repository. Its action vocabulary must accept the new lifecycle
-- values, so the constraint is dropped (writes stay restricted to the
-- SECURITY DEFINER functions below).
DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  FOR v_constraint IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.incoming_production_order_audit'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ~* '\maction\M'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.incoming_production_order_audit DROP CONSTRAINT %I',
      v_constraint.conname
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Link resolution (runs before every sales-order write)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bfso_resolve_incoming_po()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key           TEXT;
  v_linked_key    TEXT;
  v_linked_branch UUID;
  v_match_count   INT;
  v_match_id      UUID;
BEGIN
  NEW.po_number_key := public.normalize_po_number(NEW.customer_po_number);
  v_key := NEW.po_number_key;

  -- Reject non-empty customer_po_number that normalizes to NULL
  -- This catches punctuation-only or whitespace-only references that would
  -- otherwise be treated as NULL/optional when they should be invalid
  IF NEW.customer_po_number IS NOT NULL AND NEW.customer_po_number != '' AND public.normalize_po_number(NEW.customer_po_number) IS NULL THEN
    RAISE EXCEPTION 'Invalid customer PO reference: reference normalizes to NULL';
  END IF;

  -- No customer PO number: leave any manual/linked value untouched.
  IF v_key IS NULL THEN
    RETURN NEW;
  END IF;

  -- Ensure the Incoming PO reference is not already assigned to another
  -- Sales Order in the same branch using the canonical po_number_key.
  -- The unique index uq_so_branch_po_ref enforces this at the database level,
  -- but we provide a clear error message prior to the INSERT/UPDATE.
  SELECT count(*)
    INTO v_po_count
    FROM public.bigfox_sales_orders s
    WHERE s.branch_id = NEW.branch_id
      AND s.po_number_key = NEW.po_number_key
      AND s.id <> NEW.id;

  IF v_po_count > 0 THEN
    RAISE EXCEPTION 'Incoming PO reference "%" is already assigned to another Sales Order in branch %.', 
      public.normalize_po_number(NEW.customer_po_number), NEW.branch_id;
  END IF;

  -- Keep an existing link that still points at the matching PO.
  IF NEW.incoming_order_id IS NOT NULL THEN
    SELECT public.normalize_po_number(o.po_number), o.branch_id
      INTO v_linked_key, v_linked_branch
      FROM public.incoming_production_orders o
     WHERE o.id = NEW.incoming_order_id;

    IF FOUND AND v_linked_key = v_key AND v_linked_branch = NEW.branch_id THEN
      RETURN NEW;
    END IF;

    -- The reference changed and the old link no longer applies.
    NEW.incoming_order_id := NULL;
  END IF;

  -- Auto-link only when exactly ONE free incoming PO matches.
  SELECT count(*), (array_agg(o.id))[1]
    INTO v_match_count, v_match_id
    FROM public.incoming_production_orders o
    LEFT JOIN public.bigfox_sales_orders s
           ON s.incoming_order_id = o.id
          AND s.id <> NEW.id
   WHERE o.branch_id = NEW.branch_id
     AND o.status <> 'rejected'
     AND public.normalize_po_number(o.po_number) = v_key
     AND s.id IS NULL
     AND (
       NEW.customer_id IS NULL
       OR o.customer_id IS NULL
       OR o.customer_id = NEW.customer_id
     );

  IF v_match_count = 1 THEN
    NEW.incoming_order_id := v_match_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS bfso_resolve_incoming_po_trg ON public.bigfox_sales_orders;
CREATE TRIGGER bfso_resolve_incoming_po_trg
  BEFORE INSERT OR UPDATE ON public.bigfox_sales_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.bfso_resolve_incoming_po();

-- ---------------------------------------------------------------------------
-- 5. Readiness: every ACTIVE invoice of the order has a confirmed triplicate
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bfso_triplicates_complete(p_order_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    EXISTS (
      SELECT 1
        FROM public.bigfox_sales_order_invoices i
       WHERE i.sales_order_id = p_order_id
         AND i.status = 'active'
    )
    AND NOT EXISTS (
      SELECT 1
        FROM public.bigfox_sales_order_invoices i
        LEFT JOIN public.bigfox_sales_order_invoice_receipts r
               ON r.invoice_id = i.id
       WHERE i.sales_order_id = p_order_id
         AND i.status = 'active'
         AND r.id IS NULL
    );
$$;

CREATE OR REPLACE FUNCTION public.bfso_triplicate_progress(p_order_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'invoices',     count(*) FILTER (WHERE i.status = 'active'),
    'received',     count(*) FILTER (WHERE i.status = 'active' AND r.id IS NOT NULL),
    'pending',      count(*) FILTER (WHERE i.status = 'active' AND r.id IS NULL),
    'complete',     public.bfso_triplicates_complete(p_order_id)
  )
    FROM public.bigfox_sales_order_invoices i
    LEFT JOIN public.bigfox_sales_order_invoice_receipts r
           ON r.invoice_id = i.id
   WHERE i.sales_order_id = p_order_id;
$$;

-- ---------------------------------------------------------------------------
-- 6. Derivation: refresh the incoming PO (and keep the sales order in step)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_incoming_po_status(
  p_incoming_order_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po            public.incoming_production_orders%ROWTYPE;
  v_so            public.bigfox_sales_orders%ROWTYPE;
  v_ready         BOOLEAN := FALSE;
  v_latest_at     TIMESTAMPTZ;
  v_latest_by     UUID;
  v_auto_send     BOOLEAN := FALSE;
  v_new_status    TEXT;
  v_actor         UUID := auth.uid();
  v_reason        TEXT;
  v_reason_inner  TEXT;
  v_so_previous   TEXT;
BEGIN
  IF p_incoming_order_id IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_po
    FROM public.incoming_production_orders
   WHERE id = p_incoming_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Rejection is a terminal manual decision. Never resurrect a rejected PO
  -- through the derived lifecycle.
  IF v_po.status = 'rejected' THEN
    RETURN;
  END IF;

  -- The unique link index guarantees at most one row, but a superseded
  -- revision must still count: do not filter on `is_current` here.
  SELECT * INTO v_so
    FROM public.bigfox_sales_orders
   WHERE incoming_order_id = p_incoming_order_id
   ORDER BY is_current DESC, created_at DESC
   LIMIT 1;

  -- Business rule: If the Sales Order was reopened, the Incoming PO must
  -- revert to Draft. Previously confirmed triplicate receipts must not
  -- automatically restore Sent status after reopening.
  --
  -- New: check that every active invoice's receipt confirmation occurred
  -- after the Sales Order's sent_reopened_at timestamp. If any active
  -- invoice has a receipt confirmed on or before reopening, the PO cannot
  -- become Sent until all receipts are freshly confirmed.
  IF v_so.id IS NOT NULL AND v_so.sent_reopened_at IS NOT NULL THEN
    -- Block if any active invoice has a receipt confirmed on or before reopening.
    -- This ensures old confirmations cannot satisfy the post-reopening workflow.
    IF EXISTS (
      SELECT 1 FROM public.bigfox_sales_order_invoice_receipts r
      JOIN public.bigfox_sales_order_invoices i
        ON r.invoice_id = i.id
      WHERE i.sales_order_id = v_so.id
        AND i.status = 'active'
        AND r.confirmed_at IS NOT NULL
        AND r.confirmed_at <= v_so.sent_reopened_at
    ) THEN
      -- Old receipts block Sent; force Draft and skip auto-send.
      v_new_status := 'draft';
      v_reason := coalesce(p_reason, 'Sales Order was reopened');
      v_reason_inner := 'Sales Order was reopened';
      v_ready := FALSE;
      v_auto_send := FALSE;
    ELSE
      -- All active invoices' receipts are fresh (confirmed after reopening).
      -- Fall through to the normal triplicates check below.
      v_new_status := NULL;
      v_reason := NULL;
      v_ready := public.bfso_triplicates_complete(v_so.id);

      SELECT r.confirmed_at, r.confirmed_by
        INTO v_latest_at, v_latest_by
        FROM public.bigfox_sales_order_invoice_receipts r
       WHERE r.sales_order_id = v_so.id
       ORDER BY r.confirmed_at DESC
       LIMIT 1;

      v_auto_send :=
        v_ready
        AND v_so.status <> 'cancelled'
        AND (
          v_so.sent_reopened_at IS NULL
          OR (v_latest_at IS NOT NULL AND v_latest_at > v_so.sent_reopened_at)
        );
    END IF;
  ELSE
    IF v_so.id IS NULL THEN
      v_new_status := 'draft';
      v_reason := coalesce(p_reason, 'No linked sales order');
    ELSE
      v_ready := public.bfso_triplicates_complete(v_so.id);

      SELECT r.confirmed_at, r.confirmed_by
        INTO v_latest_at, v_latest_by
        FROM public.bigfox_sales_order_invoice_receipts r
       WHERE r.sales_order_id = v_so.id
       ORDER BY r.confirmed_at DESC
       LIMIT 1;

      v_auto_send :=
        v_ready
        AND v_so.status <> 'cancelled'
        AND (
          v_so.sent_reopened_at IS NULL
          OR (v_latest_at IS NOT NULL AND v_latest_at > v_so.sent_reopened_at)
        );
    END IF;
  END IF;

    IF v_auto_send THEN
      v_new_status := 'sent';
      v_reason := 'All triplicate receipts confirmed';
    ELSE
      v_new_status := 'draft';
      -- Determine the audit reason with proper precedence:
      -- 1. Sales Order cancellation reason (strongest priority)
      -- 2. Sales Order reopening reason (takes priority over trigger reasons)
      -- 3. Triplicate receipts pending
      -- 4. Receipt confirmation reason (only for INSERT, not overriding stronger reasons)
      -- 5. Trigger-provided p_reason as last resort
      CASE
        WHEN v_so.status = 'cancelled' THEN
          'Linked sales order cancelled'
        WHEN v_so.sent_reopened_at IS NOT NULL AND v_reason_inner = 'Sales Order was reopened' AND v_new_status = 'draft' THEN
          'Linked sales order reopened'
        WHEN NOT v_ready THEN
          'Triplicate receipts pending'
        WHEN TG_OP = 'INSERT' THEN
          'Triplicate receipt confirmed'
        ELSE
          p_reason
      END;
    END IF;

    -- Keep the sales order in step with the derivation.
    IF v_auto_send AND v_so.status <> 'sent' THEN
      v_so_previous := v_so.status;
      UPDATE public.bigfox_sales_orders
         SET status = 'sent',
             sent_at = coalesce(v_latest_at, now()),
             sent_by = coalesce(v_latest_by, v_actor),
             updated_at = now()
       WHERE id = v_so.id;

      INSERT INTO public.bigfox_sales_order_audit_events
        (sales_order_id, branch_id, entity_type, entity_id, action, actor_id,
         before_json, after_json, reason)
      VALUES
        (v_so.id, v_so.branch_id, 'order', v_so.id, 'sent',
         coalesce(v_latest_by, v_actor),
         jsonb_build_object('status', v_so_previous),
         jsonb_build_object('status', 'sent', 'triplicates', public.bfso_triplicate_progress(v_so.id)),
         'All active invoices have confirmed triplicate receipts');
    ELSIF NOT v_auto_send AND v_so.status = 'sent' THEN
      UPDATE public.bigfox_sales_orders
         SET status = 'confirmed',
             sent_at = NULL,
             sent_by = NULL,
             updated_at = now()
       WHERE id = v_so.id;

      INSERT INTO public.bigfox_sales_order_audit_events
        (sales_order_id, branch_id, entity_type, entity_id, action, actor_id,
         before_json, after_json, reason)
      VALUES
        (v_so.id, v_so.branch_id, 'order', v_so.id, 'reopened', v_actor,
         jsonb_build_object('status', 'sent'),
         jsonb_build_object('status', 'confirmed', 'triplicates', public.bfso_triplicate_progress(v_so.id)),
         v_reason);
    END IF;
  END IF;

  -- Compute the expected new lifecycle metadata values after the update.
  -- This is used by the idempotency guard to determine whether the PO's
  -- sent_at/sent_by would change, even if the status remains the same.
  -- The authoritative source is the latest receipt confirmation timestamp/user;
  -- existing potentially incorrect values are not preserved.
  IF v_new_status = 'sent' THEN
    new_sent_at := coalesce(v_latest_at, now());
    new_sent_by := coalesce(v_latest_by, v_actor);
  ELSE
    new_sent_at := NULL;
    new_sent_by := NULL;
  END IF;

  -- Idempotency guard: only update the incoming PO and create audit entry
  -- if the PO's actual state would change. This includes not just the status
  -- but all derived lifecycle metadata (sent_at, sent_by). This allows the
  -- function to be safely called multiple times (e.g. via triggers after
  -- invoice/receipt changes) without creating duplicate audit entries or
  -- modifying data that is already correct.
  IF v_po.status IS DISTINCT FROM v_new_status
      OR v_po.sales_order_id IS DISTINCT FROM v_so.id
      OR v_po.sales_order_number IS DISTINCT FROM v_so.so_number
      OR v_po.sent_at IS DISTINCT FROM new_sent_at
      OR v_po.sent_by IS DISTINCT FROM new_sent_by THEN
    UPDATE public.incoming_production_orders
       SET status = v_new_status,
           sent_at = CASE WHEN v_new_status = 'sent'
                          THEN coalesce(sent_at, v_latest_at, now()) ELSE NULL END,
           sent_by = CASE WHEN v_new_status = 'sent'
                          THEN coalesce(sent_by, v_latest_by, v_actor) ELSE NULL END,
           sales_order_id = v_so.id,
           sales_order_number = v_so.so_number,
           updated_at = now()
     WHERE id = p_incoming_order_id;

    IF v_po.status IS DISTINCT FROM v_new_status THEN
      INSERT INTO public.incoming_production_order_audit
        (branch_id, order_id, entity_type, entity_id, action, actor_id,
         before, after, reason)
      VALUES
        (v_po.branch_id, v_po.id, 'order', v_po.id, 'status_changed',
         coalesce(v_latest_by, v_actor),
         jsonb_build_object(
           'status', v_po.status,
           'sales_order_id', v_po.sales_order_id,
           'sales_order_number', v_po.sales_order_number
         ),
         jsonb_build_object(
           'status', v_new_status,
           'sales_order_id', v_so.id,
           'sales_order_number', v_so.so_number,
           'sent_at', v_latest_at
         ),
         v_reason);
    END IF;
  ELSE
    -- Nothing changed; function is now idempotent; return early.
    RETURN;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Trigger wiring
-- ---------------------------------------------------------------------------
-- Triplicate receipt confirmed / removed
CREATE OR REPLACE FUNCTION public.bfso_receipts_sync_incoming_po()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_po_id    UUID;
BEGIN
  v_order_id := coalesce(NEW.sales_order_id, OLD.sales_order_id);

  SELECT incoming_order_id INTO v_po_id
    FROM public.bigfox_sales_orders
   WHERE id = v_order_id;

  -- Handle receipt re-confirmation (UPDATE case)
  -- When confirmed_at is being set/updated, record the confirmation timestamp and user
  IF TG_OP = 'UPDATE' AND NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at THEN
    -- Update the receipt's confirmed_at and confirmed_by timestamps
    -- This allows re-confirmation without creating duplicate records
    PERFORM public.refresh_incoming_po_status(
      v_po_id,
      'Triplicate receipt confirmed'
    );
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.refresh_incoming_po_status(
      v_po_id,
      'Triplicate receipt removed'
    );
  ELSE
    -- INSERT or UPDATE without confirmed_at change
    PERFORM public.refresh_incoming_po_status(
      v_po_id,
      CASE
        WHEN TG_OP = 'INSERT' THEN 'Triplicate receipt confirmed'
        ELSE 'Triplicate receipt confirmed'
      END
    );
  END IF;

  RETURN coalesce(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS bfso_receipts_sync_incoming_po_trg
  ON public.bigfox_sales_order_invoice_receipts;
CREATE TRIGGER bfso_receipts_sync_incoming_po_trg
  AFTER INSERT OR UPDATE OR DELETE ON public.bigfox_sales_order_invoice_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.bfso_receipts_sync_incoming_po();

-- Invoice created / cancelled / removed
CREATE OR REPLACE FUNCTION public.bfso_invoices_sync_incoming_po()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_po_id    UUID;
BEGIN
  v_order_id := coalesce(NEW.sales_order_id, OLD.sales_order_id);

  SELECT incoming_order_id INTO v_po_id
    FROM public.bigfox_sales_orders
   WHERE id = v_order_id;

  PERFORM public.refresh_incoming_po_status(
    v_po_id, 'Invoice set changed for the linked sales order'
  );

  RETURN coalesce(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS bfso_invoices_sync_incoming_po_trg
  ON public.bigfox_sales_order_invoices;
CREATE TRIGGER bfso_invoices_sync_incoming_po_trg
  AFTER INSERT OR DELETE OR UPDATE OF status ON public.bigfox_sales_order_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.bfso_invoices_sync_incoming_po();

-- Sales order linked / unlinked / cancelled / reopened
CREATE OR REPLACE FUNCTION public.bfso_order_sync_incoming_po()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.incoming_order_id IS DISTINCT FROM NEW.incoming_order_id THEN
    PERFORM public.refresh_incoming_po_status(OLD.incoming_order_id, 'Sales order unlinked');
  END IF;

  PERFORM public.refresh_incoming_po_status(
    NEW.incoming_order_id,
    CASE
      WHEN NEW.status = 'cancelled' THEN 'Linked sales order cancelled'
      ELSE NULL
    END
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS bfso_order_sync_incoming_po_trg ON public.bigfox_sales_orders;
CREATE TRIGGER bfso_order_sync_incoming_po_trg
  AFTER INSERT OR UPDATE OF status, incoming_order_id
  ON public.bigfox_sales_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.bfso_order_sync_incoming_po();

-- ---------------------------------------------------------------------------
-- 8. RPC: set / change the customer PO reference (accounts + manager)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_bigfox_sales_order_po_reference(
  p_order_id UUID,
  p_reference TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order              public.bigfox_sales_orders%ROWTYPE;
  v_role               TEXT := public.get_current_user_role();
  v_previous_po        UUID;
  v_previous_reference TEXT;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_order
    FROM public.bigfox_sales_orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sales order not found';
  END IF;

  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_role NOT IN ('accounts', 'manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can set the customer PO reference';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'A cancelled sales order cannot be re-referenced';
  END IF;

  v_previous_po := v_order.incoming_order_id;
  v_previous_reference := v_order.customer_po_number;

  UPDATE public.bigfox_sales_orders
     SET customer_po_number = NULLIF(btrim(coalesce(p_reference, '')), ''),
         -- Clearing the reference also drops the link. The BEFORE trigger
         -- deliberately leaves an existing link alone when the reference is
         -- empty, so this has to be explicit.
         incoming_order_id = CASE
           WHEN NULLIF(btrim(coalesce(p_reference, '')), '') IS NULL THEN NULL
           ELSE incoming_order_id
         END,
         updated_at = now()
   WHERE id = p_order_id;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id,
     before_json, after_json, reason)
  VALUES
    (v_order.id, v_order.branch_id, 'order', v_order.id, 'po_reference_set',
     auth.uid(),
     jsonb_build_object('customer_po_number', v_previous_reference,
                        'incoming_order_id', v_previous_po),
     jsonb_build_object('customer_po_number', v_order.customer_po_number,
                        'incoming_order_id', v_order.incoming_order_id),
     'Customer PO reference updated');

  IF v_previous_po IS DISTINCT FROM v_order.incoming_order_id THEN
    PERFORM public.refresh_incoming_po_status(v_previous_po, 'Sales order unlinked');
    PERFORM public.refresh_incoming_po_status(
      v_order.incoming_order_id, 'Sales order linked by customer PO reference'
    );
  END IF;

  RETURN jsonb_build_object(
    'sales_order_id', v_order.id,
    'customer_po_number', v_order.customer_po_number,
    'incoming_order_id', v_order.incoming_order_id,
    'linked', v_order.incoming_order_id IS NOT NULL
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. RPC: reopen a sent sales order (manager only) -> PO returns to draft
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reopen_bigfox_sales_order(
  p_order_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_role  TEXT := public.get_current_user_role();
BEGIN
  PERFORM public.assert_not_maintenance();
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_order
    FROM public.bigfox_sales_orders
   WHERE id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sales order not found';
  END IF;

  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to this branch';
  END IF;

  IF v_role <> 'manager' THEN
    RAISE EXCEPTION 'Only a manager can reopen a sent sales order';
  END IF;

  IF v_order.status <> 'sent' THEN
    RAISE EXCEPTION 'Only a sent sales order can be reopened';
  END IF;

  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'A reopening reason is required';
  END IF;

  UPDATE public.bigfox_sales_orders
     SET status = 'confirmed',
         sent_at = NULL,
         sent_by = NULL,
         sent_reopened_at = now(),
         updated_at = now()
   WHERE id = p_order_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id,
     before_json, after_json, reason)
  VALUES
    (v_order.id, v_order.branch_id, 'order', v_order.id, 'reopened', auth.uid(),
     jsonb_build_object('status', 'sent', 'sent_at', v_order.sent_at),
     jsonb_build_object('status', 'confirmed', 'sent_at', NULL),
     p_reason);

  PERFORM public.refresh_incoming_po_status(v_order.incoming_order_id, p_reason);

  RETURN jsonb_build_object(
    'sales_order_id', v_order.id,
    'status', 'confirmed',
    'incoming_order_id', v_order.incoming_order_id
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 10. Grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.normalize_po_number(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bfso_resolve_incoming_po() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bfso_triplicates_complete(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bfso_triplicate_progress(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.refresh_incoming_po_status(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bfso_receipts_sync_incoming_po() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bfso_invoices_sync_incoming_po() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bfso_order_sync_incoming_po() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_bigfox_sales_order_po_reference(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reopen_bigfox_sales_order(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.bfso_triplicate_progress(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_bigfox_sales_order_po_reference(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_bigfox_sales_order(UUID, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 11. Backfill: link existing orders that already carry a PO number in their
--     extracted payload. Only unambiguous, unlinked matches are adopted.
-- ---------------------------------------------------------------------------
UPDATE public.bigfox_sales_orders o
   SET customer_po_number = coalesce(
         o.customer_po_number,
         nullif(btrim(o.extracted_payload #>> '{parsed,po_number}'), ''),
         nullif(btrim(o.extracted_payload #>> '{parsed,po_reference}'), '')
       ),
       updated_at = now()
 WHERE o.customer_po_number IS NULL
   AND o.extracted_payload IS NOT NULL
   AND coalesce(
         nullif(btrim(o.extracted_payload #>> '{parsed,po_number}'), ''),
         nullif(btrim(o.extracted_payload #>> '{parsed,po_reference}'), '')
       ) IS NOT NULL;

-- Re-derive every PO once so the new lifecycle starts from a truthful state.
DO $$
DECLARE
  v_po RECORD;
BEGIN
  FOR v_po IN SELECT id FROM public.incoming_production_orders LOOP
    PERFORM public.refresh_incoming_po_status(v_po.id, 'Initial derivation after lifecycle migration');
  END LOOP;
END $$;
