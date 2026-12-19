-- =============================================================================
-- Phase 1: Multiple Finished-Goods Batch Selection for Sales Orders
-- =============================================================================
-- Promoted from: supabase/drafts/20261208000001_bigfox_sales_order_batch_allocation.DRAFT.sql
--
-- This migration MUST run AFTER 20261209000002_bigfox_sales_orders.sql. It
-- replaces create_bigfox_sales_order() (same nine-parameter signature) with the
-- accounts-only, batch-validated body and creates bigfox_sales_order_line_batches.
--
-- This migration adds infrastructure for selecting and allocating
-- multiple finished-goods batches per Sales Order line.
--
-- BEHAVIOR:
-- - Accounts can select one or more finished-goods batches per Sales Order line
-- - Each batch has an allocated quantity
-- - The sum of all allocated quantities must equal the line's ordered_qty
-- - Batches must exist, belong to the line's branch/product, be QA-passed and
--   billable, and fit within the currently approved_stock quantity
-- - Duplicate batch entries for the same line are prevented
-- - No stock is reserved or deducted when the Sales Order is created
-- - Allocation rules are enforced both in UI and at the database level
-- =============================================================================

-- =============================================================================
-- 1. New table: bigfox_sales_order_line_batches
--    Tracks finished-goods batch allocations per Sales Order line.
--    A line may have multiple batch rows; uniqueness is per (line, batch).
--    ON DELETE RESTRICT on finished_goods_id prevents erasing allocation history
--    when a finished-goods record is deleted — allocations are preserved as historical record.
--    ON DELETE RESTRICT on branch_id (changed from CASCADE) prevents erasing allocation
--    history when a branch is deleted — allocations are preserved for audit purposes.
--    sales_order_line_id ON DELETE CASCADE: deleting a line removes its batch allocations
--    because batches are meaningless without the parent line.
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_line_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_line_id UUID NOT NULL REFERENCES public.bigfox_sales_order_lines(id) ON DELETE CASCADE,
  finished_goods_id UUID NOT NULL REFERENCES public.finished_goods(id) ON DELETE RESTRICT,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,

  allocated_qty INT NOT NULL CHECK (allocated_qty > 0),

  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'allocated', 'confirmed', 'cancelled')),

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- One batch per (line, finished_goods_id) — prevents duplicate selections.
  CONSTRAINT bigfox_solb_unique_line_batch
    UNIQUE (sales_order_line_id, finished_goods_id)
);

-- Indexes for batch lookup by line and by finished goods.
CREATE INDEX IF NOT EXISTS idx_bfso_linebatches_line
  ON public.bigfox_sales_order_line_batches (sales_order_line_id);
CREATE INDEX IF NOT EXISTS idx_bfso_linebatches_fg
  ON public.bigfox_sales_order_line_batches (finished_goods_id);
CREATE INDEX IF NOT EXISTS idx_bfso_linebatches_status
  ON public.bigfox_sales_order_line_batches (status);

-- Enable RLS (follows existing conventions).
ALTER TABLE public.bigfox_sales_order_line_batches ENABLE ROW LEVEL SECURITY;

-- RPC-only writes, matching the Nov 27 BIGFOX security design: client roles
-- are read-only and every write goes through the validated SECURITY DEFINER
-- functions below.
--
-- Remove the earlier draft's accounts write policy if it was ever applied, so
-- direct PostgREST writes cannot bypass the allocation validation.
DROP POLICY IF EXISTS "Accounts full access on line_batches" ON public.bigfox_sales_order_line_batches;

-- RLS: Accounts — read access, branch-scoped.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts read access on line_batches'
      AND tablename = 'bigfox_sales_order_line_batches' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts read access on line_batches"
      ON public.bigfox_sales_order_line_batches FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = bigfox_sales_order_line_batches.branch_id
        )
      );
  END IF;
END; $$;

-- RLS: Manager — read access, branch-scoped.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on line_batches'
      AND tablename = 'bigfox_sales_order_line_batches' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on line_batches"
      ON public.bigfox_sales_order_line_batches FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = bigfox_sales_order_line_batches.branch_id
        )
      );
  END IF;
END; $$;

-- Table privileges: read-only for client roles; all writes go through the
-- SECURITY DEFINER RPCs, consistent with the Nov 27 BIGFOX tables.
REVOKE ALL ON TABLE public.bigfox_sales_order_line_batches FROM anon, authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_line_batches TO authenticated;

-- =============================================================================
-- 2. Updated: create_bigfox_sales_order() — batch allocation validation
--    and persistence.
--    Batches are passed in p_lines JSONB with an additional 'batches' array.
--    Each batch entry: { finished_goods_id, allocated_qty }.
--    The function validates:
--      • finished_goods_id exists and belongs to the order's branch/product
--      • finished_goods is QA-passed and billable
--      • allocated_qty is > 0 and does not exceed approved_stock availability
--      • No duplicate finished_goods_id per line (table unique constraint)
--      • Sum of allocated_qty across all batches == ordered_qty (from the line)
--    and persists the batch allocations to bigfox_sales_order_line_batches.
--    Draft creation NEVER reserves or deducts stock; approved_stock is only
--    read and row-locked for validation. Deduction stays in confirm_invoice().
-- =============================================================================
CREATE OR REPLACE FUNCTION public.create_bigfox_sales_order(
  p_branch_id UUID,
  p_customer_id UUID,
  p_customer_name TEXT,
  p_customer_gstin TEXT,
  p_so_number TEXT,
  p_order_date DATE,
  p_notes TEXT,
  p_extracted_payload JSONB,
  p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order_id UUID;
  v_line RECORD;
  v_product_id UUID;
  v_sub_product_id UUID;
  v_batch JSONB;
  v_finished_goods_id UUID;
  v_fg RECORD;
  v_allocated_qty INT;
  v_total_allocated INT;
  v_available_qty BIGINT;
  v_prev_allocated BIGINT;
  v_fg_allocations JSONB := '{}'::jsonb;
  v_line_no INT;
  v_inserted_line_id UUID;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role IS DISTINCT FROM 'accounts' THEN
    RAISE EXCEPTION 'Only Accounts can create Sales Orders';
  END IF;
  IF NOT public.bigfox_so_user_can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF p_so_number IS NULL OR btrim(p_so_number) = '' THEN
    RAISE EXCEPTION 'Sales order number is required';
  END IF;
  IF p_customer_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = p_customer_id AND c.branch_id = p_branch_id AND c.status = 'active'
    ) THEN
      RAISE EXCEPTION 'Customer % is not an active customer in this branch', p_customer_id;
    END IF;
  END IF;

  INSERT INTO public.bigfox_sales_orders (
    branch_id, customer_id, customer_name, customer_gstin, so_number, order_date, notes, extracted_payload, created_by
  ) VALUES (
    p_branch_id, p_customer_id, p_customer_name, p_customer_gstin, btrim(p_so_number),
    COALESCE(p_order_date, CURRENT_DATE), p_notes, p_extracted_payload, auth.uid()
  ) RETURNING id INTO v_order_id;

  -- root_order_id is filled by trg_bfso_orders_root.

  IF p_lines IS NOT NULL THEN
    FOR v_line IN
      SELECT t.line, t.ord
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(line, ord)
    LOOP
      v_product_id := NULLIF(v_line.line->>'product_id','')::UUID;
      v_sub_product_id := NULLIF(v_line.line->>'sub_product_id','')::UUID;
      v_line_no := COALESCE((v_line.line->>'line_no')::INT, v_line.ord::INT);

      PERFORM public.bigfox_so_validate_line_mapping(p_branch_id, v_product_id, v_sub_product_id);

      INSERT INTO public.bigfox_sales_order_lines (
        sales_order_id, branch_id, line_no, product_id, sub_product_id, unmatched_code, unmatched_name,
        original_requested_qty, ordered_qty, unit_price, tax_rate, line_subtotal, line_total
      ) VALUES (
        v_order_id, p_branch_id,
        v_line_no,
        v_product_id,
        v_sub_product_id,
        v_line.line->>'unmatched_code',
        v_line.line->>'unmatched_name',
        COALESCE((v_line.line->>'original_requested_qty')::INT, 0),
        (v_line.line->>'ordered_qty')::INT,
        COALESCE((v_line.line->>'unit_price')::NUMERIC, 0),
        COALESCE((v_line.line->>'tax_rate')::NUMERIC, 0),
        COALESCE((v_line.line->>'line_subtotal')::NUMERIC, 0),
        COALESCE((v_line.line->>'line_total')::NUMERIC, 0)
      )
      RETURNING id INTO v_inserted_line_id;

      -- --- BATCH ALLOCATION PHASE ---
      -- Extract batch selections from the line payload.
      -- Expected format per line: { batches: [ { finished_goods_id, allocated_qty }, ... ] }
      --
      -- Phase 1 uses jsonb_array_elements() for explicit JSONB iteration.
      -- Each element must be a JSON object with 'finished_goods_id' and 'allocated_qty'.
      --
      v_total_allocated := 0;

      -- Check batches key existence and type.
      -- Distinguish between: key truly missing, key exists but is null, key exists and is array.
      IF NOT (v_line.line ? 'batches') THEN
        -- Key is truly missing → legacy fallback (allocated_qty = ordered_qty, no batch rows inserted).
        v_total_allocated := (v_line.line->>'ordered_qty')::INT;
      ELSIF jsonb_typeof(v_line.line->'batches') IS NULL THEN
        -- Key exists but is explicitly null → reject it.
        RAISE EXCEPTION 'Line % batches is null', v_line.ord;
      ELSIF jsonb_typeof(v_line.line->'batches') != 'array' THEN
        -- Key exists but is not a JSON array (e.g. string, number, object) → reject.
        RAISE EXCEPTION 'Line % batches field is not a JSON array', v_line.ord;
      ELSIF jsonb_array_length(v_line.line->'batches') = 0 THEN
        -- Key exists and is array but empty → reject.
        RAISE EXCEPTION 'Line % batches array is empty', v_line.ord;
      ELSE
        -- Key exists and is a non-empty JSON array → validate and persist all allocations.
        FOR v_batch IN SELECT * FROM jsonb_array_elements(v_line.line->'batches') LOOP
          -- Each batch must have finished_goods_id and allocated_qty.
          -- Empty strings are explicitly rejected here to avoid PostgreSQL error when casting
          -- ''::UUID (empty string is not NULL but cannot be cast to UUID in PostgreSQL).
          IF v_batch IS NULL OR (v_batch->>'finished_goods_id') IS NULL
            OR (v_batch->>'finished_goods_id') = ''
            OR (v_batch->>'allocated_qty') IS NULL
            OR (v_batch->>'allocated_qty') = '' THEN
            RAISE EXCEPTION 'Batch entry % for line % is missing finished_goods_id or allocated_qty', 
              COALESCE(v_batch::text, 'null'), v_line.ord;
          END IF;

          -- Parse identifiers and quantity from the batch entry.
          v_finished_goods_id := (v_batch->>'finished_goods_id')::UUID;
          v_allocated_qty := (v_batch->>'allocated_qty')::INT;

          IF v_allocated_qty IS NULL OR v_allocated_qty <= 0 THEN
            RAISE EXCEPTION 'Batch % for line % has invalid allocated_qty % (must be > 0)',
              v_finished_goods_id, v_line.ord, v_allocated_qty;
          END IF;

          -- A batch can only be allocated to a line that resolves to a real product.
          IF v_product_id IS NULL THEN
            RAISE EXCEPTION 'Line % has no product; cannot allocate finished goods batch %',
              v_line.ord, v_finished_goods_id;
          END IF;

          -- If the client supplied branch_id/product_id hints, they must agree
          -- with the Sales Order line before we read the authoritative batch row.
          IF (v_batch->>'branch_id') IS NOT NULL AND (v_batch->>'branch_id') != '' THEN
            IF (v_batch->>'branch_id')::UUID <> p_branch_id THEN
              RAISE EXCEPTION 'Batch % for line % has branch_id %, expected %',
                v_finished_goods_id, v_line.ord, v_batch->>'branch_id', p_branch_id;
            END IF;
          END IF;

          IF (v_batch->>'product_id') IS NOT NULL AND (v_batch->>'product_id') != '' THEN
            IF (v_batch->>'product_id')::UUID <> v_product_id THEN
              RAISE EXCEPTION 'Batch % for line % has product_id %, expected %',
                v_finished_goods_id, v_line.ord, v_batch->>'product_id', v_product_id;
            END IF;
          END IF;

          -- Authoritative validation against the finished-goods record.
          SELECT fg.branch_id, fg.product_id, fg.qa_status, fg.billable
          INTO v_fg
          FROM public.finished_goods fg
          WHERE fg.id = v_finished_goods_id;

          IF NOT FOUND THEN
            RAISE EXCEPTION 'Finished goods batch % for line % does not exist',
              v_finished_goods_id, v_line.ord;
          END IF;

          IF v_fg.branch_id <> p_branch_id THEN
            RAISE EXCEPTION 'Finished goods batch % for line % belongs to branch %, expected %',
              v_finished_goods_id, v_line.ord, v_fg.branch_id, p_branch_id;
          END IF;

          IF v_fg.product_id <> v_product_id THEN
            RAISE EXCEPTION 'Finished goods batch % for line % belongs to product %, expected %',
              v_finished_goods_id, v_line.ord, v_fg.product_id, v_product_id;
          END IF;

          -- Only QA-passed, billable finished goods may be allocated.
          IF v_fg.qa_status IS DISTINCT FROM 'passed' THEN
            RAISE EXCEPTION 'Finished goods batch % for line % is not QA-approved (qa_status = %)',
              v_finished_goods_id, v_line.ord, COALESCE(v_fg.qa_status, 'NULL');
          END IF;

          IF v_fg.billable IS DISTINCT FROM TRUE THEN
            RAISE EXCEPTION 'Finished goods batch % for line % is not marked billable',
              v_finished_goods_id, v_line.ord;
          END IF;

          -- Lock the approved-stock rows for this batch and read the currently
          -- available (unconsumed) approved quantity. Fractional rows for the
          -- same finished_goods_id are summed, matching the invoicing gate.
          PERFORM 1
          FROM public.approved_stock asd
          WHERE asd.finished_goods_id = v_finished_goods_id
          ORDER BY asd.id
          FOR UPDATE;

          SELECT COALESCE(SUM(asd.quantity), 0)
          INTO v_available_qty
          FROM public.approved_stock asd
          WHERE asd.finished_goods_id = v_finished_goods_id;

          -- Enforce availability cumulatively across multiple lines of the same
          -- Sales Order, in addition to the per-batch comparison below.
          v_prev_allocated := COALESCE((v_fg_allocations ->> (v_finished_goods_id::TEXT))::BIGINT, 0);

          IF v_prev_allocated + v_allocated_qty > v_available_qty THEN
            RAISE EXCEPTION 'Allocation for finished goods batch % on line % exceeds available approved quantity: already allocated %, requested %, available %',
              v_finished_goods_id, v_line.ord, v_prev_allocated, v_allocated_qty, v_available_qty;
          END IF;

          v_fg_allocations := jsonb_set(
            v_fg_allocations,
            ARRAY[v_finished_goods_id::TEXT],
            to_jsonb(v_prev_allocated + v_allocated_qty),
            true
          );

          v_total_allocated := v_total_allocated + v_allocated_qty;

          -- Persist the batch allocation.
          -- Use CASE instead of COALESCE for UUID casting, because COALESCE((text)::UUID, fallback)
          -- does not safely handle empty strings: ''::UUID raises a PostgreSQL error even though
          -- ''::IS NOT NULL is true. The CASE explicitly checks for NULL and empty string before casting.
          INSERT INTO public.bigfox_sales_order_line_batches (
            sales_order_line_id, finished_goods_id, branch_id, allocated_qty, status
          ) VALUES (
            v_inserted_line_id,
            v_finished_goods_id,
            CASE
              WHEN (v_batch->>'branch_id') IS NULL OR (v_batch->>'branch_id') = '' THEN p_branch_id
              ELSE (v_batch->>'branch_id')::UUID
            END,
            v_allocated_qty,
            'pending'
          );
        END LOOP;
      END IF;

      -- Validate that total allocated equals the line's ordered quantity.
      IF v_total_allocated <> (v_line.line->>'ordered_qty')::INT THEN
        RAISE EXCEPTION 'Line % total allocated quantity % does not match ordered_qty %', 
          v_line.ord, v_total_allocated, (v_line.line->>'ordered_qty')::INT;
      END IF;
    END LOOP;
  END IF;

  INSERT INTO public.bigfox_sales_order_audit_events (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, after_json)
  VALUES (v_order_id, p_branch_id, 'order', v_order_id, 'created', auth.uid(), jsonb_build_object('status','draft'));

  RETURN jsonb_build_object('success', true, 'sales_order_id', v_order_id);
END;
$$;

-- =============================================================================
-- 3. bigfox_so_validate_line_mapping() — Nov 27 semantics restored
--    Product-less / unmatched lines remain valid: the product mapping check is
--    skipped when p_product_id is NULL. Finished-goods batch validation is
--    handled inside create_bigfox_sales_order() above.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.bigfox_so_validate_line_mapping(
  p_branch_id UUID,
  p_product_id UUID,
  p_sub_product_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Restored Nov 27 behaviour: product-less / unmatched lines are allowed and
  -- the product mapping check is skipped when p_product_id is NULL.
  IF p_product_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.id = p_product_id AND p.branch_id = p_branch_id
    ) THEN
      RAISE EXCEPTION 'Product % does not belong to this branch', p_product_id;
    END IF;
  END IF;

  IF p_sub_product_id IS NOT NULL THEN
    IF p_product_id IS NULL THEN
      RAISE EXCEPTION 'A sub-product cannot be set without a product';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.sub_products sp
      JOIN public.products p ON p.id = sp.product_id
      WHERE sp.id = p_sub_product_id
        AND sp.product_id = p_product_id
        AND p.branch_id = p_branch_id
    ) THEN
      RAISE EXCEPTION 'Sub-product % does not belong to product % in this branch', p_sub_product_id, p_product_id;
    END IF;
  END IF;
END;
$$;

-- =============================================================================
-- Function execution privileges
-- =============================================================================
-- create_bigfox_sales_order(p_branch_id UUID, p_customer_id UUID, p_customer_name TEXT, p_customer_gstin TEXT, p_so_number TEXT, p_order_date DATE, p_notes TEXT, p_extracted_payload JSONB, p_lines JSONB)
REVOKE EXECUTE ON FUNCTION public.create_bigfox_sales_order(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT, JSONB, JSONB) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.create_bigfox_sales_order(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT, JSONB, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_bigfox_sales_order(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT, JSONB, JSONB) TO authenticated;

-- bigfox_so_validate_line_mapping(p_branch_id UUID, UUID, UUID)
REVOKE EXECUTE ON FUNCTION public.bigfox_so_validate_line_mapping(UUID, UUID, UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.bigfox_so_validate_line_mapping(UUID, UUID, UUID) FROM anon;

-- =============================================================================
-- 4. No DDL change required for bigfox_sales_order_lines.
--    The existing ordered_qty field serves as the target sum for batch allocations.
-- =============================================================================

-- =============================================================================
-- 5. Rollback / clear-all data script adjustments (if needed)
-- =============================================================================
-- The clear_all_data DRAFT files should include a DROP for the new table.
-- Example snippet (to be added to the appropriate clear_all_data DRAFT):
-- DROP TABLE IF EXISTS public.bigfox_sales_order_line_batches CASCADE;
-- =============================================================================
