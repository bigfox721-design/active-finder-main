-- ============================================================================
-- Phase M1 - Incoming Customer Production Order: document-versioning and retention schema foundation
-- ============================================================================
-- Module : Incoming Production Order (customer PO PDF lifecycle)
-- Phase  : M1 - additive schema foundation ONLY (no data backfill, no RPC changes)
--
-- Approved requirements covered by this migration:
--   1. Document version history support:
--        - explicit document status ('active' | 'superseded')
--        - supersession timestamp (superseded_at)
--        - superseded-document reference (superseded_by_document_id)
--      while preserving existing document identity/metadata columns (is_primary,
--      storage_bucket, storage_path, file_name, mime_type, size_bytes, sha256, ...)
--      and the original extraction payload (stored on the order, untouched here).
--   2. Revision baseline provenance support:
--        - revision_source_id (immediately previous confirmed revision; RESTRICT)
--        - immutable baseline snapshot columns (baseline_revision_no, baseline_document_id,
--          baseline_storage_path, baseline_file_name, baseline_size_bytes, baseline_sha256,
--          baseline_verified_sha256, baseline_captured_at)
--      while preserving root-order ancestry (revision_of remains the root link).
--   3. Audit-history retention correction:
--        - incoming_production_order_audit.order_id becomes NULLABLE with
--          ON DELETE SET NULL so deletion tombstones survive order deletion.
--   4. Index / constraint review:
--        - one-active-document-per-order enforcement reviewed; the existing partial
--          unique index (order_id WHERE is_primary) remains the enforcement point and
--          no duplicate status-based unique index was added.
--
-- Out of scope for M1 (later phases): replace/supersede RPC behaviour, latest
--   confirmed-revision enforcement at creation, server-side delete orchestration,
--   Supabase generated types regeneration (M8), new pgTAP tests.
--
-- Safety: additive only; no data backfill; no destructive operation; existing rows
--   are unaffected (new document status defaults to 'active'; legacy revisions keep
--   revision_of ancestry with NULL revision_source_id / NULL baseline_*). No BEGIN/COMMIT
--   is included; let the migration runner wrap the transaction.

-- ============================================================================
-- 1. DOCUMENT VERSION HISTORY
-- ============================================================================

-- 1.1 Explicit document lifecycle status. Existing identity/metadata columns
--     (is_primary, storage_*, file_name, mime_type, size_bytes, sha256, ...) are
--     preserved and not modified here.
ALTER TABLE public.incoming_production_order_documents
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'superseded'));

-- 1.2 Supersession timestamp (NULL while the document is active).
ALTER TABLE public.incoming_production_order_documents
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

-- 1.3 Superseded-document reference (superseded document -> replacing document).
ALTER TABLE public.incoming_production_order_documents
  ADD COLUMN IF NOT EXISTS superseded_by_document_id UUID;

DO $$
BEGIN
  -- Drop any existing FK with the expected name that does not satisfy the
  -- required definition (exact single-column mapping + type + ON DELETE SET NULL).
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_order_documents'::regclass
      AND c.conname = 'incoming_po_doc_superseded_by_document_fk'
      AND NOT (
        c.contype = 'f'
        AND c.confdeltype = 'n'
        AND cardinality(c.conkey) = 1
        AND c.conkey[1] = 20
        AND cardinality(c.confkey) = 1
        AND c.confkey[1] = 1
      )
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.incoming_production_order_documents DROP CONSTRAINT %I',
      'incoming_po_doc_superseded_by_document_fk'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_order_documents'::regclass
      AND c.conname = 'incoming_po_doc_superseded_by_document_fk'
      AND c.contype = 'f'
      AND c.confdeltype = 'n'
      AND cardinality(c.conkey) = 1
      AND c.conkey[1] = 20
      AND cardinality(c.confkey) = 1
      AND c.confkey[1] = 1
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.incoming_production_order_documents ADD CONSTRAINT %I FOREIGN KEY (superseded_by_document_id) REFERENCES public.incoming_production_order_documents(id) ON DELETE SET NULL',
      'incoming_po_doc_superseded_by_document_fk'
    );
  END IF;
END $$;

COMMENT ON COLUMN public.incoming_production_order_documents.status IS
  'Document lifecycle state for incoming production orders. active = currently registered version; superseded = replaced by a later version.';
COMMENT ON COLUMN public.incoming_production_order_documents.superseded_at IS
  'Timestamp at which this document was superseded. NULL while the document is active.';
COMMENT ON COLUMN public.incoming_production_order_documents.superseded_by_document_id IS
  'Document that superseded this document. NULL for active documents and legacy rows.';

-- ON DELETE SET NULL consequence (independent review fix, M1; delete action unchanged):
--   If the replacing (superseding) document row is ever deleted, superseded_by_document_id
--   is cleared while status = 'superseded' and superseded_at remain. Superseded-version
--   retention is therefore preserved through those columns plus the append-only audit feed,
--   without fabricating any history. Order deletion cascades documents and relies on the
--   audit order_id ON DELETE SET NULL correction delivered in section 3.

-- One-active-document-per-order enforcement review (M1 decision):
--   The pre-existing partial unique index
--     public.incoming_po_doc_one_primary_uq
--       ON public.incoming_production_order_documents (order_id) WHERE is_primary
--   remains the enforceable "one active document per order/revision" constraint.
--   No status-based duplicate unique index was added, to avoid redundant
--   representations of the same state.
--
-- Consistency rule proposal (independent review fix, M1): when a document is
--   superseded, the future replace/supersede flow should set the superseded
--   document's is_primary = false together with status = 'superseded' and
--   superseded_at = now(), and register the replacing document with
--   is_primary = true and status = 'active'. Repository evidence (module write
--   paths: register sets is_primary = true; replace is delete-and-recreate per
--   order) indicates existing rows hold is_primary = TRUE for their single
--   document, but this cannot be established for every live row without database
--   access; therefore the uncertainty is explicitly reported. NO consistency
--   constraint and NO backfill were added without approval. Safe approach
--   recommended later: future replace/supersede flow sets is_primary = false on
--   the superseded document and status = 'superseded', and registers the
--   replacement with is_primary = true and status = 'active'.

-- ============================================================================
-- 2. REVISION BASELINE PROVENANCE
-- ============================================================================

ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS revision_source_id UUID;

DO $$
BEGIN
  -- Drop any existing FK with the expected name that does not satisfy the
  -- required definition (exact single-column mapping + type + ON DELETE RESTRICT).
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_orders'::regclass
      AND c.conname = 'incoming_production_orders_revision_source_id_fkey'
      AND NOT (
        c.contype = 'f'
        AND c.confdeltype = 'r'
        AND cardinality(c.conkey) = 1
        AND c.conkey[1] = 33
        AND cardinality(c.confkey) = 1
        AND c.confkey[1] = 1
      )
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.incoming_production_orders DROP CONSTRAINT %I',
      'incoming_production_orders_revision_source_id_fkey'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_orders'::regclass
      AND c.conname = 'incoming_production_orders_revision_source_id_fkey'
      AND c.contype = 'f'
      AND c.confdeltype = 'r'
      AND cardinality(c.conkey) = 1
      AND c.conkey[1] = 33
      AND cardinality(c.confkey) = 1
      AND c.confkey[1] = 1
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.incoming_production_orders ADD CONSTRAINT %I FOREIGN KEY (revision_source_id) REFERENCES public.incoming_production_orders(id) ON DELETE RESTRICT',
      'incoming_production_orders_revision_source_id_fkey'
    );
  END IF;
END $$;

ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_revision_no INTEGER;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_document_id UUID;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_storage_path TEXT;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_file_name TEXT;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_size_bytes BIGINT;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_sha256 TEXT;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_verified_sha256 TEXT;
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS baseline_captured_at TIMESTAMPTZ;

COMMENT ON COLUMN public.incoming_production_orders.revision_source_id IS
  'Immediately previous confirmed revision this row originates from. NULL for root orders and for legacy revision rows created before this column existed (legacy lineage stays via revision_of -> root ancestry).';
COMMENT ON COLUMN public.incoming_production_orders.baseline_revision_no IS
  'Immutable baseline revision number snapshot. NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_document_id IS
  'Immutable baseline document id snapshot. NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_storage_path IS
  'Immutable baseline storage path snapshot. NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_file_name IS
  'Immutable baseline file name snapshot. NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_size_bytes IS
  'Immutable baseline size snapshot (bytes). NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_sha256 IS
  'Immutable baseline SHA-256 snapshot. NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_verified_sha256 IS
  'Immutable baseline verified SHA-256 snapshot. NULL when no baseline is available; never fabricated.';
COMMENT ON COLUMN public.incoming_production_orders.baseline_captured_at IS
  'Immutable baseline capture timestamp. NULL when no baseline is available; never fabricated.';

-- ============================================================================
-- 3. AUDIT HISTORY RETENTION
-- ============================================================================
-- The approved retention model keeps the append-only incoming PO audit feed
-- meaningful after an order is deleted: the deletion tombstone must survive the
-- order removal, so the audit order link must not cascade. It therefore becomes
-- nullable with ON DELETE SET NULL (smallest safe correction).

DO $$
DECLARE
  r RECORD;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_order_audit'::regclass
      AND c.contype = 'f'
      AND c.confrelid = 'public.incoming_production_orders'::regclass
      AND cardinality(c.conkey) = 1
      AND c.conkey[1] = 3
      AND cardinality(c.confkey) = 1
      AND c.confkey[1] = 1
  ) THEN
    FOR r IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.incoming_production_order_audit'::regclass
        AND c.contype = 'f'
        AND c.confrelid = 'public.incoming_production_orders'::regclass
        AND cardinality(c.conkey) = 1
        AND c.conkey[1] = 3
        AND cardinality(c.confkey) = 1
        AND c.confkey[1] = 1
    LOOP
      EXECUTE format(
        'ALTER TABLE public.incoming_production_order_audit DROP CONSTRAINT %I',
        r.conname
      );
    END LOOP;
  END IF;
END $$;

DO $$
BEGIN
  -- Drop any existing FK with the expected name that does not satisfy the
  -- required definition (exact single-column mapping + type + ON DELETE SET NULL).
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_order_audit'::regclass
      AND c.conname = 'incoming_po_audit_order_fk'
      AND NOT (
        c.contype = 'f'
        AND c.confdeltype = 'n'
        AND cardinality(c.conkey) = 1
        AND c.conkey[1] = 3
        AND cardinality(c.confkey) = 1
        AND c.confkey[1] = 1
      )
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.incoming_production_order_audit DROP CONSTRAINT %I',
      'incoming_po_audit_order_fk'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.incoming_production_order_audit'::regclass
      AND c.conname = 'incoming_po_audit_order_fk'
      AND c.contype = 'f'
      AND c.confdeltype = 'n'
      AND cardinality(c.conkey) = 1
      AND c.conkey[1] = 3
      AND cardinality(c.confkey) = 1
      AND c.confkey[1] = 1
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.incoming_production_order_audit ADD CONSTRAINT %I FOREIGN KEY (order_id) REFERENCES public.incoming_production_orders(id) ON DELETE SET NULL',
      'incoming_po_audit_order_fk'
    );
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = 'public.incoming_production_order_audit'::regclass
      AND attname = 'order_id'
      AND attnotnull
  ) THEN
    ALTER TABLE public.incoming_production_order_audit
      ALTER COLUMN order_id DROP NOT NULL;
  END IF;
END $$;

-- ============================================================================
-- 4. INDEX / CONSTRAINT REVIEW (M1 outcome)
-- ============================================================================
-- Reviewed, no changes applied:
--   * incoming_po_branch_status_idx            (orders branch_id, status, po_date DESC)
--   * incoming_po_branch_customer_idx          (orders branch_id, customer_id)
--   * incoming_po_po_number_idx                (orders branch_id, po_number)
--   * incoming_po_confirmed_at_idx            (orders confirmed_at DESC) WHERE status = 'confirmed'
--   * incoming_po_revision_idx                (orders revision_of, revision_no)
--   * incoming_po_revision_uq                 (orders revision_of, revision_no) WHERE revision_of IS NOT NULL
--   * incoming_po_items_order_idx / product_idx
--   * incoming_po_doc_order_idx              (documents order_id)
--   * incoming_po_audit_order_idx / branch_idx
--   * incoming_po_doc_bucket_path_uq / branch_sha_uq / one_primary_uq
--   * user_branch_selection_branch_idx
--   No new indexes were required or added during M1.

-- ============================================================================
-- END OF PHASE M1 - Incoming PO SCHEMA FOUNDATION
-- ============================================================================
