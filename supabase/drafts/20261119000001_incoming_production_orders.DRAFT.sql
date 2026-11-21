-- ============================================================================
-- DRAFT ONLY — DO NOT EXECUTE
-- ============================================================================
-- Module : Incoming Customer Production Order (PDF) — Accounts reference
-- Purpose: Store the CUSTOMER'S incoming Production Order document and its
--          extracted/corrected line items. Confirmation confirms the
--          DOCUMENT only. It must never create production, QC, sales,
--          invoice, dispatch or stock records.
--
-- IMPORTANT
--   * This file lives in supabase/drafts/ on purpose. `supabase db push`
--     only reads supabase/migrations/, so this file is NOT applied
--     automatically. Move it into supabase/migrations/ only after approval.
--   * It does NOT touch public.production_orders (internal workflow) or any
--     stock / QC / sales / dispatch table.
--   * No BEGIN/COMMIT is included; let the migration runner wrap it.
--
-- Naming
--   incoming_production_orders          (header, one uploaded document)
--   incoming_production_order_documents (PDF metadata, SHA-256)
--   incoming_production_order_items     (raw extracted values + corrected values)
--   bucket: incoming-production-orders  (private)
--
-- Authorization model
--   manager : requested branch MUST equal the authenticated manager's row in
--             public.user_branch_selection.selected_branch_id (set through the
--             set_selected_branch RPC). Missing or NULL selection denies.
--   user    : public.users.branch_id only.
--   accounts: public.users.branch_id only, CONFIRMED orders/documents only.
--
--   public.users.branch_id is NOT modified by this module and existing
--   user-management / branch authorization behavior is untouched.
--
-- Write model
--   All table writes go through SECURITY DEFINER RPCs. Direct INSERT/UPDATE/
--   DELETE is revoked from anon/authenticated and no write RLS policies are
--   created, so PostgREST cannot bypass the RPC validation.
--   The only client-side write is the PDF upload to Storage (INSERT policy).
--
--   SHA-256 duplicate detection is ADVISORY: the hash is supplied by the
--   client and the server does not re-hash the stored object.
--
--   PDF CONTENT VERIFICATION IS NOT IMPLEMENTED HERE. The create RPC checks
--   Storage's declared MIME type and byte size only; it does not inspect the
--   bytes. The later upload/finalization implementation MUST verify the
--   %PDF- signature and compute SHA-256 server-side before production use.
-- ============================================================================


-- ============================================================================
-- 0. SAFE PARSING HELPERS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.safe_uuid(p_value TEXT)
RETURNS UUID
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN NULL;
  END IF;
  IF p_value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::uuid;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.safe_numeric(p_value TEXT)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::numeric;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.safe_bigint(p_value TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::bigint;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.safe_date(p_value TEXT)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;


-- ============================================================================
-- 1. AUTHORIZATION HELPERS
-- ============================================================================

-- Branch access for the incoming PO module.
-- Never assumes the role alone is sufficient: it always resolves the caller
-- through public.users and, for managers, through public.user_branch_selection.
--
-- MANAGER RULE (strict):
--   requested branch must equal the manager's server-side selected branch.
--   No row in user_branch_selection, or a NULL selected_branch_id, denies.
--   The previous global-manager fallback has been removed.
--
-- USER / ACCOUNTS:
--   requested branch must equal public.users.branch_id.
--   NULL branch_id denies.
CREATE OR REPLACE FUNCTION public.user_can_access_incoming_po_branch(p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.branches b ON b.id = p_branch_id
    WHERE u.id = auth.uid()
      AND (
        (
          u.role = 'manager'
          AND EXISTS (
            SELECT 1
            FROM public.user_branch_selection s
            WHERE s.user_id = u.id
              AND s.selected_branch_id IS NOT NULL
              AND s.selected_branch_id = p_branch_id
          )
        )
        OR (
          u.role IN ('user', 'accounts')
          AND u.branch_id = p_branch_id
        )
      )
  );
$$;

COMMENT ON FUNCTION public.user_can_access_incoming_po_branch(UUID) IS
  'Strict branch authorization for the incoming production order module: managers are limited to user_branch_selection.selected_branch_id; user/accounts to users.branch_id. NULL or missing selection denies.';

-- Read access: manager/user see drafts; accounts see only confirmed rows.
CREATE OR REPLACE FUNCTION public.user_can_read_incoming_po(p_branch_id UUID, p_status TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.user_can_access_incoming_po_branch(p_branch_id)
    AND (
      public.get_current_user_role() IN ('manager', 'user')
      OR (public.get_current_user_role() = 'accounts' AND p_status = 'confirmed')
    );
$$;

-- Customer must belong to the same branch when linked.
CREATE OR REPLACE FUNCTION public.assert_incoming_po_customer(p_customer_id UUID, p_branch_id UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_customer_id IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.customers c
    WHERE c.id = p_customer_id
      AND c.branch_id = p_branch_id
  ) THEN
    RAISE EXCEPTION 'Customer % is not available in branch %', p_customer_id, p_branch_id;
  END IF;
END;
$$;

-- Product must be global (branch_id IS NULL) or belong to the same branch.
-- Sub-product, when supplied, must belong to the selected product.
CREATE OR REPLACE FUNCTION public.assert_incoming_po_product(
  p_product_id UUID,
  p_sub_product_id UUID,
  p_branch_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_product_id IS NULL THEN
    IF p_sub_product_id IS NOT NULL THEN
      RAISE EXCEPTION 'A sub-product cannot be set without a product';
    END IF;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.products p
    WHERE p.id = p_product_id
      AND (p.branch_id IS NULL OR p.branch_id = p_branch_id)
  ) THEN
    RAISE EXCEPTION 'Product % is not available in branch %', p_product_id, p_branch_id;
  END IF;

  IF p_sub_product_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.sub_products sp
    WHERE sp.id = p_sub_product_id
      AND sp.product_id = p_product_id
  ) THEN
    RAISE EXCEPTION 'Sub-product % does not belong to product %', p_sub_product_id, p_product_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.log_incoming_po_activity(
  p_branch_id UUID,
  p_action TEXT,
  p_description TEXT,
  p_metadata JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.activity_logs (
    branch_id, action, description, user_id, user_name, user_role, metadata
  )
  SELECT
    p_branch_id,
    p_action,
    p_description,
    auth.uid(),
    u.name,
    u.role,
    COALESCE(p_metadata, '{}'::jsonb)
  FROM public.users u
  WHERE u.id = auth.uid();
END;
$$;


-- ============================================================================
-- 2. TABLES
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 2.0 Server-side branch selection (managers only)
-- ----------------------------------------------------------------------------
-- The UI's localStorage selector is a convenience mirror only. This table is
-- the authoritative source for the manager's current branch and is written
-- exclusively by public.set_selected_branch().
CREATE TABLE IF NOT EXISTS public.user_branch_selection (
  user_id             UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  selected_branch_id  UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_branch_selection_branch_idx
  ON public.user_branch_selection (selected_branch_id);

COMMENT ON TABLE public.user_branch_selection IS
  'Authoritative server-side branch selection for managers. Written only by public.set_selected_branch(). Does not modify public.users.branch_id.';

CREATE TABLE IF NOT EXISTS public.incoming_production_orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id           UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,

  -- Customer reference (nullable until the reviewer links one)
  customer_id         UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name_raw   TEXT,

  -- Document identity
  po_number           TEXT,
  po_date             DATE,

  -- Lifecycle
  status              TEXT NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'confirmed', 'rejected')),

  -- Extraction state
  extraction_status   TEXT NOT NULL DEFAULT 'pending'
                        CHECK (extraction_status IN ('pending', 'extracted', 'needs_review', 'failed', 'manual')),
  extraction_source   TEXT NOT NULL DEFAULT 'manual'
                        CHECK (extraction_source IN ('text', 'ocr', 'manual')),
  extraction_payload  JSONB NOT NULL DEFAULT '{}'::jsonb,

  -- Derived totals (recomputed server-side; never trusted from the client)
  currency            TEXT NOT NULL DEFAULT 'INR',
  subtotal            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  tax_total           NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  grand_total         NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (grand_total >= 0),

  notes               TEXT,

  -- Audit
  uploaded_by         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_edited_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  last_edited_at      TIMESTAMPTZ,
  edit_count          INTEGER NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  confirmed_by        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_at        TIMESTAMPTZ,
  -- Snapshot of the resolved customer at confirmation. Written only by
  -- confirm_incoming_production_order(); draft saves never touch it.
  confirmed_customer_name TEXT,
  rejected_by         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  rejected_at         TIMESTAMPTZ,
  rejection_reason    TEXT,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT incoming_po_po_number_not_blank
    CHECK (po_number IS NULL OR btrim(po_number) <> ''),
  CONSTRAINT incoming_po_confirmed_consistency
    CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL)),
  CONSTRAINT incoming_po_rejected_consistency
    CHECK ((status = 'rejected') = (rejected_at IS NOT NULL AND rejected_by IS NOT NULL AND rejection_reason IS NOT NULL)),
  CONSTRAINT incoming_po_draft_clean
    CHECK (status <> 'draft' OR (confirmed_at IS NULL AND rejected_at IS NULL)),
  CONSTRAINT incoming_po_id_branch_uq
    UNIQUE (id, branch_id)
);

COMMENT ON TABLE public.incoming_production_orders IS
  'Incoming CUSTOMER Production Order document/header. Separate from public.production_orders (internal). Confirmation is document-only and must not create any downstream records.';

CREATE TABLE IF NOT EXISTS public.incoming_production_order_documents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        UUID NOT NULL,
  branch_id       UUID NOT NULL,

  storage_bucket  TEXT NOT NULL DEFAULT 'incoming-production-orders',
  storage_path    TEXT NOT NULL,
  file_name       TEXT NOT NULL,
  mime_type       TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes      BIGINT NOT NULL,
  sha256          TEXT NOT NULL,

  is_primary      BOOLEAN NOT NULL DEFAULT true,
  uploaded_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT incoming_po_doc_bucket_fixed
    CHECK (storage_bucket = 'incoming-production-orders'),
  CONSTRAINT incoming_po_doc_mime_pdf
    CHECK (mime_type = 'application/pdf'),
  CONSTRAINT incoming_po_doc_size
    CHECK (size_bytes > 0 AND size_bytes <= 26214400), -- 25 MB
  CONSTRAINT incoming_po_doc_sha256_format
    CHECK (sha256 ~* '^[0-9a-f]{64}$'),
  CONSTRAINT incoming_po_doc_path_not_blank
    CHECK (btrim(storage_path) <> ''),
  CONSTRAINT incoming_po_doc_parent_fk
    FOREIGN KEY (order_id, branch_id)
    REFERENCES public.incoming_production_orders(id, branch_id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.incoming_production_order_documents IS
  'PDF metadata for incoming customer production orders. SHA-256 is supplied by the client and is ADVISORY ONLY: the server does not hash the object, so the unique (branch_id, sha256) index detects accidental re-uploads but cannot prove file identity against a malicious client.';

CREATE TABLE IF NOT EXISTS public.incoming_production_order_items (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id          UUID NOT NULL,
  branch_id         UUID NOT NULL,
  line_no           INTEGER NOT NULL,

  -- ORIGINAL extracted values (never overwritten by corrections)
  raw_code          TEXT,
  raw_description   TEXT,
  raw_quantity      NUMERIC(14,3),
  raw_unit          TEXT,
  raw_rate          NUMERIC(14,2),
  raw_payload       JSONB,

  -- CORRECTED / matched values
  --
  -- ON DELETE SET NULL is intentionally retained for now (see the review
  -- report). Deleting a product clears the match on every order
  -- that references it, including confirmed ones, so the link to what was
  -- actually ordered can be lost. Changing the table-wide FK to RESTRICT would
  -- block product deletion for any draft or confirmed reference, which forces
  -- an archival workflow instead of a schema flip. Recommended history-
  -- preserving option: snapshot the resolved product/sub-product code and name
  -- into confirmed_* columns at confirmation time, and soft-retire products.
  -- Do not change this FK without a data migration and an archival flow.
  product_id        UUID REFERENCES public.products(id) ON DELETE SET NULL,
  sub_product_id    UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  match_status      TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (match_status IN ('matched', 'ambiguous', 'unknown', 'manual')),
  match_confidence  NUMERIC(5,4)
                      CHECK (match_confidence IS NULL OR (match_confidence >= 0 AND match_confidence <= 1)),
  quantity          NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  unit_price        NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  notes             TEXT,

  -- Confirmation snapshots: resolved catalogue identity frozen at confirm.
  -- Populated only by confirm_incoming_production_order(); NULL for drafts
  -- and rejected orders. Draft saves never touch these columns.
  confirmed_product_code       TEXT,
  confirmed_product_name       TEXT,
  confirmed_sub_product_code   TEXT,
  confirmed_sub_product_name   TEXT,

  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT incoming_po_item_line_positive CHECK (line_no > 0),
  CONSTRAINT incoming_po_item_parent_fk
    FOREIGN KEY (order_id, branch_id)
    REFERENCES public.incoming_production_orders(id, branch_id)
    ON DELETE CASCADE,
  CONSTRAINT incoming_po_item_line_uq UNIQUE (order_id, line_no)
);

COMMENT ON TABLE public.incoming_production_order_items IS
  'Line items for incoming customer production orders. raw_* columns preserve exactly what was extracted from the PDF; corrected values live in product_id/quantity/unit_price/match_*.';


-- ============================================================================
-- 3. INDEXES
-- ============================================================================

CREATE INDEX IF NOT EXISTS incoming_po_branch_status_idx
  ON public.incoming_production_orders (branch_id, status, po_date DESC);

CREATE INDEX IF NOT EXISTS incoming_po_branch_customer_idx
  ON public.incoming_production_orders (branch_id, customer_id);

CREATE INDEX IF NOT EXISTS incoming_po_po_number_idx
  ON public.incoming_production_orders (branch_id, po_number);

CREATE INDEX IF NOT EXISTS incoming_po_confirmed_at_idx
  ON public.incoming_production_orders (confirmed_at DESC)
  WHERE status = 'confirmed';

CREATE INDEX IF NOT EXISTS incoming_po_items_order_idx
  ON public.incoming_production_order_items (order_id, line_no);

CREATE INDEX IF NOT EXISTS incoming_po_items_product_idx
  ON public.incoming_production_order_items (product_id);

CREATE INDEX IF NOT EXISTS incoming_po_doc_order_idx
  ON public.incoming_production_order_documents (order_id);

-- A single Storage object must back exactly one document record.
-- UNIQUE (equivalent enforcement to a UNIQUE constraint, non-deferrable).
-- This blocks registering the same uploaded file against two orders.
CREATE UNIQUE INDEX IF NOT EXISTS incoming_po_doc_bucket_path_uq
  ON public.incoming_production_order_documents (storage_bucket, storage_path);

-- Advisory duplicate detection (same client-computed SHA-256 in a branch).
-- The server does not hash the PDF; see the documents table comment.
CREATE UNIQUE INDEX IF NOT EXISTS incoming_po_doc_branch_sha_uq
  ON public.incoming_production_order_documents (branch_id, sha256);

-- At most one primary document per order.
CREATE UNIQUE INDEX IF NOT EXISTS incoming_po_doc_one_primary_uq
  ON public.incoming_production_order_documents (order_id)
  WHERE is_primary;


-- ============================================================================
-- 4. updated_at TRIGGERS
-- ============================================================================

DROP TRIGGER IF EXISTS trg_incoming_po_updated_at ON public.incoming_production_orders;
CREATE TRIGGER trg_incoming_po_updated_at
  BEFORE UPDATE ON public.incoming_production_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_user_branch_selection_updated_at ON public.user_branch_selection;
CREATE TRIGGER trg_user_branch_selection_updated_at
  BEFORE UPDATE ON public.user_branch_selection
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Defense in depth: extracted raw values are immutable after insert.
-- Draft corrections may only touch the corrected columns.
CREATE OR REPLACE FUNCTION public.protect_incoming_po_raw_values()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.raw_code        IS DISTINCT FROM OLD.raw_code
     OR NEW.raw_description IS DISTINCT FROM OLD.raw_description
     OR NEW.raw_quantity    IS DISTINCT FROM OLD.raw_quantity
     OR NEW.raw_unit        IS DISTINCT FROM OLD.raw_unit
     OR NEW.raw_rate        IS DISTINCT FROM OLD.raw_rate
     OR NEW.raw_payload     IS DISTINCT FROM OLD.raw_payload THEN
    RAISE EXCEPTION 'Extracted raw values are immutable; correct the matched/quantity/price fields instead';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_incoming_po_items_protect_raw ON public.incoming_production_order_items;
CREATE TRIGGER trg_incoming_po_items_protect_raw
  BEFORE UPDATE ON public.incoming_production_order_items
  FOR EACH ROW EXECUTE FUNCTION public.protect_incoming_po_raw_values();

DROP TRIGGER IF EXISTS trg_incoming_po_items_updated_at ON public.incoming_production_order_items;
CREATE TRIGGER trg_incoming_po_items_updated_at
  BEFORE UPDATE ON public.incoming_production_order_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


-- ============================================================================
-- 5. ROW LEVEL SECURITY (read only for clients)
-- ============================================================================
-- Writes are intentionally NOT granted. All mutations must go through the
-- SECURITY DEFINER RPCs in section 7. This prevents PostgREST clients from
-- bypassing status transitions, duplicate checks or branch validation.

ALTER TABLE public.incoming_production_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incoming_production_order_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incoming_production_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_branch_selection ENABLE ROW LEVEL SECURITY;

-- Managers may read only their own server-side selection row.
-- There are no write policies: set_selected_branch() is the only writer.
DROP POLICY IF EXISTS user_branch_selection_select_own ON public.user_branch_selection;
CREATE POLICY user_branch_selection_select_own
  ON public.user_branch_selection
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON TABLE public.user_branch_selection FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_branch_selection TO authenticated;

-- Header: SELECT
DROP POLICY IF EXISTS incoming_po_select ON public.incoming_production_orders;
CREATE POLICY incoming_po_select
  ON public.incoming_production_orders
  FOR SELECT TO authenticated
  USING (public.user_can_read_incoming_po(branch_id, status));

-- Items: SELECT (parent row must be readable)
DROP POLICY IF EXISTS incoming_po_items_select ON public.incoming_production_order_items;
CREATE POLICY incoming_po_items_select
  ON public.incoming_production_order_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.incoming_production_orders o
      WHERE o.id = incoming_production_order_items.order_id
        AND public.user_can_read_incoming_po(o.branch_id, o.status)
    )
  );

-- Documents: SELECT (parent row must be readable)
DROP POLICY IF EXISTS incoming_po_docs_select ON public.incoming_production_order_documents;
CREATE POLICY incoming_po_docs_select
  ON public.incoming_production_order_documents
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.incoming_production_orders o
      WHERE o.id = incoming_production_order_documents.order_id
        AND public.user_can_read_incoming_po(o.branch_id, o.status)
    )
  );

-- No INSERT/UPDATE/DELETE policies on purpose.

-- Defense in depth: revoke direct table writes.
REVOKE ALL ON TABLE public.incoming_production_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.incoming_production_order_documents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.incoming_production_order_items FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.incoming_production_orders TO authenticated;
GRANT SELECT ON TABLE public.incoming_production_order_documents TO authenticated;
GRANT SELECT ON TABLE public.incoming_production_order_items TO authenticated;


-- ============================================================================
-- 6. PRIVATE STORAGE BUCKET + POLICIES
-- ============================================================================
-- Path convention: {branch_id}/{uuid}.pdf
-- The branch folder is the first path segment and is checked on every access.

-- Fail-fast bucket provisioning.
-- The bucket is created only when absent. If it already exists, its name,
-- private flag, size limit and MIME allow-list must match exactly; otherwise
-- the migration aborts instead of silently reconfiguring a bucket that may be
-- shared with other modules.
DO $$
DECLARE
  v_bucket          storage.buckets%ROWTYPE;
  v_expected_mimes  TEXT[] := ARRAY['application/pdf'];
BEGIN
  SELECT * INTO v_bucket
  FROM storage.buckets
  WHERE id = 'incoming-production-orders';

  IF NOT FOUND THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'incoming-production-orders',
      'incoming-production-orders',
      false,
      26214400, -- 25 MB
      v_expected_mimes
    );
  ELSE
    IF v_bucket.name IS DISTINCT FROM 'incoming-production-orders'
       OR v_bucket.public IS DISTINCT FROM false
       OR v_bucket.file_size_limit IS DISTINCT FROM 26214400
       OR v_bucket.allowed_mime_types IS DISTINCT FROM v_expected_mimes THEN
      RAISE EXCEPTION
        'Bucket incoming-production-orders exists with unexpected settings (name=%, public=%, file_size_limit=%, allowed_mime_types=%); resolve manually before applying',
        v_bucket.name, v_bucket.public, v_bucket.file_size_limit, v_bucket.allowed_mime_types;
    END IF;
  END IF;
END $$;

-- SELECT: requires a registered document row for every role.
--   manager/user : registered document in their authorized branch folder.
--   accounts     : registered document whose parent order is confirmed.
DROP POLICY IF EXISTS incoming_po_storage_select ON storage.objects;
CREATE POLICY incoming_po_storage_select
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'incoming-production-orders'
    AND public.user_can_access_incoming_po_branch(
          public.safe_uuid((storage.foldername(name))[1])
        )
    AND (
      (
        public.get_current_user_role() IN ('manager', 'user')
        AND EXISTS (
          SELECT 1
          FROM public.incoming_production_order_documents d
          WHERE d.storage_bucket = 'incoming-production-orders'
            AND d.storage_path = storage.objects.name
        )
      )
      OR (
        public.get_current_user_role() = 'accounts'
        AND EXISTS (
          SELECT 1
          FROM public.incoming_production_order_documents d
          JOIN public.incoming_production_orders o ON o.id = d.order_id
          WHERE d.storage_bucket = 'incoming-production-orders'
            AND d.storage_path = storage.objects.name
            AND o.status = 'confirmed'
        )
      )
    )
  );

-- INSERT: manager/user only, inside their authorized branch folder, PDF only.
DROP POLICY IF EXISTS incoming_po_storage_insert ON storage.objects;
CREATE POLICY incoming_po_storage_insert
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'incoming-production-orders'
    AND public.get_current_user_role() IN ('manager', 'user')
    AND public.user_can_access_incoming_po_branch(
          public.safe_uuid((storage.foldername(name))[1])
        )
    AND lower(right(name, 4)) = '.pdf'
  );

-- No UPDATE / DELETE policies: documents are append-only.
-- Accounts therefore cannot upload, replace or delete.


-- ============================================================================
-- 7. SECURITY DEFINER RPCs
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 7.0 Set the authenticated manager's server-side selected branch
-- ----------------------------------------------------------------------------
-- The caller cannot supply a user_id: the row always belongs to auth.uid().
CREATE OR REPLACE FUNCTION public.set_selected_branch(p_branch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_role TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT role INTO v_role
  FROM public.users
  WHERE id = v_uid;

  IF v_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only managers can set a selected branch';
  END IF;

  IF p_branch_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.branches b WHERE b.id = p_branch_id
  ) THEN
    RAISE EXCEPTION 'Branch % does not exist', p_branch_id;
  END IF;

  INSERT INTO public.user_branch_selection (user_id, selected_branch_id, updated_at)
  VALUES (v_uid, p_branch_id, now())
  ON CONFLICT (user_id) DO UPDATE
    SET selected_branch_id = EXCLUDED.selected_branch_id,
        updated_at = now();

  RETURN jsonb_build_object('success', true, 'selected_branch_id', p_branch_id);
END;
$$;

COMMENT ON FUNCTION public.set_selected_branch(UUID) IS
  'Sets the authenticated manager''s server-side selected branch. Manager only; validates the branch exists; ignores any client-supplied user id.';

-- ----------------------------------------------------------------------------
-- 7.1 Create header + document + items (status = draft)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_incoming_production_order(
  p_branch_id          UUID,
  p_document           JSONB,              -- { storage_path, file_name, sha256 }
  p_items              JSONB DEFAULT '[]'::JSONB, -- array of line objects
  p_customer_id        UUID DEFAULT NULL,
  p_customer_name_raw  TEXT DEFAULT NULL,
  p_po_number          TEXT DEFAULT NULL,
  p_po_date            DATE DEFAULT NULL,
  p_currency           TEXT DEFAULT 'INR',
  p_notes              TEXT DEFAULT NULL,
  p_extraction_status  TEXT DEFAULT 'pending',
  p_extraction_source  TEXT DEFAULT 'manual',
  p_extraction_payload JSONB DEFAULT '{}'::JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role        TEXT := public.get_current_user_role();
  v_order_id    UUID;
  v_item        JSONB;
  v_line        INTEGER := 0;
  v_path        TEXT;
  v_sha         TEXT;
  v_object_id   UUID;
  v_meta        JSONB;
  v_size        BIGINT;
  v_mime        TEXT;
  v_existing    UUID;
  v_product_id  UUID;
  v_sub_id      UUID;
  v_match       TEXT;
BEGIN
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can create incoming production orders';
  END IF;

  IF NOT public.user_can_access_incoming_po_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Not authorized for branch %', p_branch_id;
  END IF;

  PERFORM public.assert_incoming_po_customer(p_customer_id, p_branch_id);

  IF p_document IS NULL OR jsonb_typeof(p_document) <> 'object' THEN
    RAISE EXCEPTION 'Document metadata is required';
  END IF;

  v_path := NULLIF(p_document->>'storage_path', '');
  v_sha  := lower(NULLIF(p_document->>'sha256', ''));

  IF v_path IS NULL OR split_part(v_path, '/', 1) <> p_branch_id::TEXT THEN
    RAISE EXCEPTION 'Storage path must start with the branch id';
  END IF;

  IF v_sha IS NULL OR v_sha !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A valid sha256 is required';
  END IF;

  -- Verify the object exists and use Storage metadata (server-authoritative size/mime).
  SELECT o.id, o.metadata
    INTO v_object_id, v_meta
  FROM storage.objects o
  WHERE o.bucket_id = 'incoming-production-orders'
    AND o.name = v_path;

  IF v_object_id IS NULL THEN
    RAISE EXCEPTION 'Uploaded document not found in storage: %', v_path;
  END IF;

  -- A Storage object can back only one document record (unique index below).
  IF EXISTS (
    SELECT 1
    FROM public.incoming_production_order_documents d
    WHERE d.storage_bucket = 'incoming-production-orders'
      AND d.storage_path = v_path
  ) THEN
    RAISE EXCEPTION 'DOCUMENT_ALREADY_REGISTERED:%', v_path
      USING ERRCODE = 'unique_violation';
  END IF;

  v_meta := COALESCE(v_meta, '{}'::JSONB);
  v_size := COALESCE(public.safe_bigint(v_meta->>'size'), 0);
  v_mime := lower(NULLIF(btrim(v_meta->>'mimetype'), ''));

  -- MIME NOTE: this validates the DECLARED Storage content type only.
  -- It does not prove the bytes are a PDF (%PDF- signature), and the
  -- client-supplied SHA-256 is not verified here. REQUIRED BEFORE PRODUCTION:
  -- the server-side upload/finalization step must download the object, check
  -- the PDF signature and compute SHA-256 before this module goes live.
  IF v_mime IS NULL THEN
    RAISE EXCEPTION 'Storage metadata is missing the MIME type; cannot verify the upload';
  END IF;

  IF v_mime <> 'application/pdf' THEN
    RAISE EXCEPTION 'Only application/pdf documents are accepted (declared: %)', v_mime;
  END IF;

  IF v_size <= 0 OR v_size > 26214400 THEN
    RAISE EXCEPTION 'Document size must be between 1 byte and 25 MB';
  END IF;

  -- Advisory duplicate detection: SHA-256 is client-supplied.
  -- The unique index is the hard guard; the server does not re-hash the file.
  SELECT d.order_id
    INTO v_existing
  FROM public.incoming_production_order_documents d
  WHERE d.branch_id = p_branch_id
    AND d.sha256 = v_sha
  LIMIT 1;

  IF v_existing IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_DOCUMENT:%', v_existing
      USING ERRCODE = 'unique_violation';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be a JSON array';
  END IF;

  IF COALESCE(p_extraction_status, 'pending') NOT IN ('pending', 'extracted', 'needs_review', 'failed', 'manual') THEN
    RAISE EXCEPTION 'Invalid extraction status %', p_extraction_status;
  END IF;

  IF COALESCE(p_extraction_source, 'manual') NOT IN ('text', 'ocr', 'manual') THEN
    RAISE EXCEPTION 'Invalid extraction source %', p_extraction_source;
  END IF;

  INSERT INTO public.incoming_production_orders (
    branch_id, customer_id, customer_name_raw, po_number, po_date,
    status, extraction_status, extraction_source, extraction_payload,
    currency, notes, uploaded_by, uploaded_at, last_edited_by, last_edited_at
  ) VALUES (
    p_branch_id, p_customer_id, p_customer_name_raw, p_po_number, p_po_date,
    'draft', COALESCE(p_extraction_status, 'pending'), COALESCE(p_extraction_source, 'manual'), COALESCE(p_extraction_payload, '{}'::jsonb),
    COALESCE(NULLIF(btrim(p_currency), ''), 'INR'), p_notes,
    auth.uid(), now(), auth.uid(), now()
  )
  RETURNING id INTO v_order_id;

  INSERT INTO public.incoming_production_order_documents (
    order_id, branch_id, storage_bucket, storage_path, file_name,
    mime_type, size_bytes, sha256, is_primary, uploaded_by
  ) VALUES (
    v_order_id, p_branch_id, 'incoming-production-orders', v_path,
    COALESCE(NULLIF(btrim(p_document->>'file_name'), ''), 'document.pdf'),
    v_mime, v_size, v_sha, true, auth.uid()
  );

  FOR v_item IN
    SELECT value FROM jsonb_array_elements(p_items) AS e(value)
  LOOP
    v_line := v_line + 1;
    v_product_id := public.safe_uuid(v_item->>'product_id');
    v_sub_id     := public.safe_uuid(v_item->>'sub_product_id');
    v_match      := COALESCE(NULLIF(v_item->>'match_status', ''), 'unknown');

    IF v_match NOT IN ('matched', 'ambiguous', 'unknown', 'manual') THEN
      RAISE EXCEPTION 'Invalid match status %', v_match;
    END IF;

    PERFORM public.assert_incoming_po_product(v_product_id, v_sub_id, p_branch_id);

    INSERT INTO public.incoming_production_order_items (
      order_id, branch_id, line_no,
      raw_code, raw_description, raw_quantity, raw_unit, raw_rate, raw_payload,
      product_id, sub_product_id, match_status, match_confidence,
      quantity, unit_price, notes
    ) VALUES (
      v_order_id, p_branch_id, v_line,
      NULLIF(v_item->>'raw_code', ''),
      NULLIF(v_item->>'raw_description', ''),
      public.safe_numeric(v_item->>'raw_quantity'),
      NULLIF(v_item->>'raw_unit', ''),
      public.safe_numeric(v_item->>'raw_rate'),
      v_item,
      v_product_id, v_sub_id, v_match,
      public.safe_numeric(v_item->>'match_confidence'),
      COALESCE(public.safe_numeric(v_item->>'quantity'), 0),
      COALESCE(public.safe_numeric(v_item->>'unit_price'), 0),
      NULLIF(v_item->>'notes', '')
    );
  END LOOP;

  UPDATE public.incoming_production_orders o
  SET subtotal = COALESCE(x.subtotal, 0),
      grand_total = COALESCE(x.subtotal, 0) + o.tax_total
  FROM (
    SELECT SUM(quantity * unit_price) AS subtotal
    FROM public.incoming_production_order_items
    WHERE order_id = v_order_id
  ) x
  WHERE o.id = v_order_id;

  PERFORM public.log_incoming_po_activity(
    p_branch_id,
    'incoming_po_uploaded',
    'Incoming customer production order uploaded',
    jsonb_build_object(
      'order_id', v_order_id,
      'po_number', p_po_number,
      'document_path', v_path,
      'item_count', v_line
    )
  );

  RETURN v_order_id;
END;
$$;


-- ----------------------------------------------------------------------------
-- 7.2 Save draft (header + items). Only when status = 'draft'.
--     raw_* columns are never modified here; only corrected values are.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_incoming_production_order_draft(
  p_order_id UUID,
  p_header   JSONB DEFAULT NULL,
  p_items    JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role        TEXT := public.get_current_user_role();
  v_order       public.incoming_production_orders%ROWTYPE;
  v_item        JSONB;
  v_item_id     UUID;
  v_seen_ids    UUID[] := ARRAY[]::UUID[];
  v_product_id  UUID;
  v_sub_id      UUID;
  v_match       TEXT;
  v_next_line   INTEGER;
  v_customer_id UUID;
  v_ext_status  TEXT;
  v_ext_source  TEXT;
BEGIN
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can edit incoming production orders';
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

  IF v_order.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft orders can be edited';
  END IF;

  -- ---- Header ----
  IF p_header IS NOT NULL THEN
    IF jsonb_typeof(p_header) <> 'object' THEN
      RAISE EXCEPTION 'p_header must be a JSON object';
    END IF;

    IF p_header ? 'customer_id' THEN
      v_customer_id := public.safe_uuid(NULLIF(p_header->>'customer_id', ''));
      PERFORM public.assert_incoming_po_customer(v_customer_id, v_order.branch_id);
    END IF;

    IF p_header ? 'extraction_status' THEN
      v_ext_status := COALESCE(NULLIF(p_header->>'extraction_status', ''), 'manual');
      IF v_ext_status NOT IN ('pending', 'extracted', 'needs_review', 'failed', 'manual') THEN
        RAISE EXCEPTION 'Invalid extraction status %', v_ext_status;
      END IF;
    END IF;

    IF p_header ? 'extraction_source' THEN
      v_ext_source := COALESCE(NULLIF(p_header->>'extraction_source', ''), 'manual');
      IF v_ext_source NOT IN ('text', 'ocr', 'manual') THEN
        RAISE EXCEPTION 'Invalid extraction source %', v_ext_source;
      END IF;
    END IF;

    UPDATE public.incoming_production_orders SET
      customer_id = CASE WHEN p_header ? 'customer_id'
        THEN v_customer_id ELSE customer_id END,
      customer_name_raw = CASE WHEN p_header ? 'customer_name_raw'
        THEN NULLIF(p_header->>'customer_name_raw', '') ELSE customer_name_raw END,
      po_number = CASE WHEN p_header ? 'po_number'
        THEN NULLIF(p_header->>'po_number', '') ELSE po_number END,
      po_date = CASE WHEN p_header ? 'po_date'
        THEN public.safe_date(p_header->>'po_date') ELSE po_date END,
      currency = CASE WHEN p_header ? 'currency'
        THEN COALESCE(NULLIF(btrim(p_header->>'currency'), ''), 'INR') ELSE currency END,
      tax_total = CASE WHEN p_header ? 'tax_total'
        THEN GREATEST(COALESCE(public.safe_numeric(p_header->>'tax_total'), 0), 0)
        ELSE tax_total END,
      notes = CASE WHEN p_header ? 'notes'
        THEN NULLIF(p_header->>'notes', '') ELSE notes END,
      extraction_status = CASE WHEN p_header ? 'extraction_status'
        THEN v_ext_status ELSE extraction_status END,
      extraction_source = CASE WHEN p_header ? 'extraction_source'
        THEN v_ext_source ELSE extraction_source END
      -- extraction_payload is deliberately NOT updatable here: it is the raw
      -- extraction output and stays immutable after create. Any header-level
      -- key named 'extraction_payload' in p_header is ignored.
    WHERE id = p_order_id;
  END IF;

  -- ---- Items ----
  -- p_items IS NULL  -> leave items unchanged
  -- p_items = '[]'   -> delete all items
  IF p_items IS NOT NULL THEN
    IF jsonb_typeof(p_items) <> 'array' THEN
      RAISE EXCEPTION 'p_items must be a JSON array';
    END IF;

    SELECT COALESCE(MAX(line_no), 0) INTO v_next_line
    FROM public.incoming_production_order_items
    WHERE order_id = p_order_id;

    FOR v_item IN
      SELECT value FROM jsonb_array_elements(p_items) AS e(value)
    LOOP
      v_item_id := public.safe_uuid(v_item->>'id');

      v_product_id := public.safe_uuid(v_item->>'product_id');
      v_sub_id     := public.safe_uuid(v_item->>'sub_product_id');
      v_match      := COALESCE(NULLIF(v_item->>'match_status', ''), 'unknown');

      IF v_match NOT IN ('matched', 'ambiguous', 'unknown', 'manual') THEN
        RAISE EXCEPTION 'Invalid match status %', v_match;
      END IF;

      PERFORM public.assert_incoming_po_product(v_product_id, v_sub_id, v_order.branch_id);

      IF v_item_id IS NOT NULL THEN
        UPDATE public.incoming_production_order_items SET
          product_id = v_product_id,
          sub_product_id = v_sub_id,
          match_status = v_match,
          match_confidence = public.safe_numeric(v_item->>'match_confidence'),
          quantity = COALESCE(public.safe_numeric(v_item->>'quantity'), 0),
          unit_price = COALESCE(public.safe_numeric(v_item->>'unit_price'), 0),
          notes = NULLIF(v_item->>'notes', '')
        WHERE id = v_item_id
          AND order_id = p_order_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Line item % does not belong to order %', v_item_id, p_order_id;
        END IF;

        v_seen_ids := v_seen_ids || v_item_id;
      ELSE
        v_next_line := v_next_line + 1;

        INSERT INTO public.incoming_production_order_items (
          order_id, branch_id, line_no,
          raw_code, raw_description, raw_quantity, raw_unit, raw_rate, raw_payload,
          product_id, sub_product_id, match_status, match_confidence,
          quantity, unit_price, notes
        ) VALUES (
          p_order_id, v_order.branch_id, v_next_line,
          NULLIF(v_item->>'raw_code', ''),
          NULLIF(v_item->>'raw_description', ''),
          public.safe_numeric(v_item->>'raw_quantity'),
          NULLIF(v_item->>'raw_unit', ''),
          public.safe_numeric(v_item->>'raw_rate'),
          v_item,
          v_product_id, v_sub_id, v_match,
          public.safe_numeric(v_item->>'match_confidence'),
          COALESCE(public.safe_numeric(v_item->>'quantity'), 0),
          COALESCE(public.safe_numeric(v_item->>'unit_price'), 0),
          NULLIF(v_item->>'notes', '')
        )
        RETURNING id INTO v_item_id;

        v_seen_ids := v_seen_ids || v_item_id;
      END IF;
    END LOOP;

    DELETE FROM public.incoming_production_order_items
    WHERE order_id = p_order_id
      AND NOT (id = ANY (v_seen_ids));
  END IF;

  UPDATE public.incoming_production_orders o
  SET subtotal = COALESCE(x.subtotal, 0),
      grand_total = COALESCE(x.subtotal, 0) + o.tax_total,
      last_edited_by = auth.uid(),
      last_edited_at = now(),
      edit_count = o.edit_count + 1
  FROM (
    SELECT SUM(quantity * unit_price) AS subtotal
    FROM public.incoming_production_order_items
    WHERE order_id = p_order_id
  ) x
  WHERE o.id = p_order_id;

  PERFORM public.log_incoming_po_activity(
    v_order.branch_id,
    'incoming_po_draft_saved',
    'Incoming customer production order draft saved',
    jsonb_build_object('order_id', p_order_id)
  );

  RETURN jsonb_build_object('success', true, 'order_id', p_order_id, 'status', 'draft');
END;
$$;


-- ----------------------------------------------------------------------------
-- 7.3 Confirm (document-only). No downstream records are created.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_incoming_production_order(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role          TEXT := public.get_current_user_role();
  v_order         public.incoming_production_orders%ROWTYPE;
  v_item          public.incoming_production_order_items%ROWTYPE;
  v_count         INTEGER;
  v_customer_name TEXT;
  v_product_code  TEXT;
  v_product_name  TEXT;
  v_sub_code      TEXT;
  v_sub_name      TEXT;
BEGIN
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can confirm incoming production orders';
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

  IF v_order.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft orders can be confirmed (current: %)', v_order.status;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.incoming_production_order_documents WHERE order_id = p_order_id
  ) THEN
    RAISE EXCEPTION 'Cannot confirm an order without a document';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.incoming_production_order_items
  WHERE order_id = p_order_id;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'Cannot confirm an order without line items';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.incoming_production_order_items
    WHERE order_id = p_order_id AND product_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Every line item must be matched to a product before confirmation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.incoming_production_order_items
    WHERE order_id = p_order_id AND quantity <= 0
  ) THEN
    RAISE EXCEPTION 'Every line item must have a quantity greater than zero';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.incoming_production_order_items
    WHERE order_id = p_order_id
      AND match_status NOT IN ('matched', 'manual')
  ) THEN
    RAISE EXCEPTION 'Every line item must be matched or manually confirmed before confirmation';
  END IF;

  -- Revalidate the linked customer against the order branch. The customer may
  -- have been reassigned or deleted since the draft was saved (deletion nulls
  -- customer_id, in which case there is nothing to revalidate).
  PERFORM public.assert_incoming_po_customer(v_order.customer_id, v_order.branch_id);

  -- Revalidate every product (global or same branch) and every sub-product
  -- (must belong to its product) against the current catalogue, then freeze
  -- the resolved catalogue identity for history. Snapshots are written only
  -- here and are never touched by save_incoming_production_order_draft().
  FOR v_item IN
    SELECT * FROM public.incoming_production_order_items WHERE order_id = p_order_id
  LOOP
    PERFORM public.assert_incoming_po_product(
      v_item.product_id,
      v_item.sub_product_id,
      v_order.branch_id
    );

    SELECT p.code, p.name, sp.code, sp.name
      INTO v_product_code, v_product_name, v_sub_code, v_sub_name
    FROM public.products p
    LEFT JOIN public.sub_products sp ON sp.id = v_item.sub_product_id
    WHERE p.id = v_item.product_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product % no longer exists', v_item.product_id;
    END IF;

    UPDATE public.incoming_production_order_items
    SET confirmed_product_code     = v_product_code,
        confirmed_product_name     = v_product_name,
        confirmed_sub_product_code = v_sub_code,
        confirmed_sub_product_name = v_sub_name
    WHERE id = v_item.id;
  END LOOP;

  -- Freeze the resolved customer name (validated above) as well. This is a
  -- snapshot only; the customer FK and its ON DELETE SET NULL are unchanged.
  IF v_order.customer_id IS NOT NULL THEN
    SELECT c.name INTO v_customer_name
    FROM public.customers c
    WHERE c.id = v_order.customer_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Customer % no longer exists', v_order.customer_id;
    END IF;
  END IF;

  UPDATE public.incoming_production_orders
  SET status = 'confirmed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      confirmed_customer_name = v_customer_name,
      last_edited_by = auth.uid(),
      last_edited_at = now()
  WHERE id = p_order_id;

  PERFORM public.log_incoming_po_activity(
    v_order.branch_id,
    'incoming_po_confirmed',
    'Incoming customer production order confirmed',
    jsonb_build_object(
      'order_id', p_order_id,
      'po_number', v_order.po_number,
      'item_count', v_count
    )
  );

  -- Optional, still document-only: notify Accounts that a reference is ready.
  -- PERFORM public.create_notification(
  --   v_order.branch_id,
  --   'incoming_po_confirmed',
  --   'Production Order confirmed',
  --   'Customer PO ' || COALESCE(v_order.po_number, '(no number)') || ' is available for reference.',
  --   p_order_id,
  --   'accounts'
  -- );

  RETURN jsonb_build_object('success', true, 'order_id', p_order_id, 'status', 'confirmed');
END;
$$;


-- ----------------------------------------------------------------------------
-- 7.4 Reject (draft only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reject_incoming_production_order(
  p_order_id UUID,
  p_reason   TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role  TEXT := public.get_current_user_role();
  v_order public.incoming_production_orders%ROWTYPE;
BEGIN
  IF v_role NOT IN ('manager', 'user') THEN
    RAISE EXCEPTION 'Only manager or user can reject incoming production orders';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A rejection reason is required';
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

  IF v_order.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft orders can be rejected (current: %)', v_order.status;
  END IF;

  UPDATE public.incoming_production_orders
  SET status = 'rejected',
      rejected_by = auth.uid(),
      rejected_at = now(),
      rejection_reason = p_reason,
      last_edited_by = auth.uid(),
      last_edited_at = now()
  WHERE id = p_order_id;

  PERFORM public.log_incoming_po_activity(
    v_order.branch_id,
    'incoming_po_rejected',
    'Incoming customer production order rejected',
    jsonb_build_object('order_id', p_order_id, 'reason', p_reason)
  );

  RETURN jsonb_build_object('success', true, 'order_id', p_order_id, 'status', 'rejected');
END;
$$;


-- ============================================================================
-- 8. FUNCTION PRIVILEGES
-- ============================================================================

-- Helpers used inside RLS expressions execute as the calling role and must
-- therefore remain executable by authenticated.
REVOKE ALL ON FUNCTION public.safe_uuid(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.safe_numeric(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.safe_bigint(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.safe_date(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.user_can_access_incoming_po_branch(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.user_can_read_incoming_po(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.safe_uuid(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.safe_numeric(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.safe_bigint(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.safe_date(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.user_can_access_incoming_po_branch(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.user_can_read_incoming_po(UUID, TEXT) TO authenticated;

-- Internal helpers: called only from the SECURITY DEFINER RPCs below.
-- They execute with the RPC owner's privileges, so direct execution by
-- authenticated clients is revoked. This prevents forged activity_logs
-- entries and cross-branch customer/product existence probing.
REVOKE ALL ON FUNCTION public.assert_incoming_po_customer(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_incoming_po_product(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_incoming_po_activity(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- Trigger function: never callable directly.
REVOKE ALL ON FUNCTION public.protect_incoming_po_raw_values() FROM PUBLIC, anon, authenticated;

-- Branch selection RPC: authenticated only (manager role enforced inside).
REVOKE ALL ON FUNCTION public.set_selected_branch(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_selected_branch(UUID) TO authenticated;

-- Write RPCs: authenticated only.
REVOKE ALL ON FUNCTION public.create_incoming_production_order(UUID, JSONB, JSONB, UUID, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_incoming_production_order_draft(UUID, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_incoming_production_order(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reject_incoming_production_order(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_incoming_production_order(UUID, JSONB, JSONB, UUID, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_incoming_production_order_draft(UUID, JSONB, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_incoming_production_order(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reject_incoming_production_order(UUID, TEXT) TO authenticated;


-- ============================================================================
-- 9. ROLLBACK (manual, only if this migration is ever applied)
-- ============================================================================
-- DROP FUNCTION IF EXISTS public.reject_incoming_production_order(UUID, TEXT);
-- DROP FUNCTION IF EXISTS public.confirm_incoming_production_order(UUID);
-- DROP FUNCTION IF EXISTS public.save_incoming_production_order_draft(UUID, JSONB, JSONB);
-- DROP FUNCTION IF EXISTS public.create_incoming_production_order(UUID, JSONB, JSONB, UUID, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, JSONB);
-- DROP FUNCTION IF EXISTS public.set_selected_branch(UUID);
-- DROP FUNCTION IF EXISTS public.log_incoming_po_activity(UUID, TEXT, TEXT, JSONB);
-- DROP FUNCTION IF EXISTS public.assert_incoming_po_product(UUID, UUID, UUID);
-- DROP FUNCTION IF EXISTS public.assert_incoming_po_customer(UUID, UUID);
-- DROP FUNCTION IF EXISTS public.user_can_read_incoming_po(UUID, TEXT);
-- DROP FUNCTION IF EXISTS public.user_can_access_incoming_po_branch(UUID);
-- DROP FUNCTION IF EXISTS public.protect_incoming_po_raw_values();
-- DROP FUNCTION IF EXISTS public.safe_date(TEXT);
-- DROP FUNCTION IF EXISTS public.safe_bigint(TEXT);
-- DROP FUNCTION IF EXISTS public.safe_numeric(TEXT);
-- DROP FUNCTION IF EXISTS public.safe_uuid(TEXT);
-- DROP POLICY IF EXISTS user_branch_selection_select_own ON public.user_branch_selection;
-- DROP POLICY IF EXISTS incoming_po_storage_insert ON storage.objects;
-- DROP POLICY IF EXISTS incoming_po_storage_select ON storage.objects;
-- DELETE FROM storage.buckets WHERE id = 'incoming-production-orders';
-- DROP TABLE IF EXISTS public.incoming_production_order_items;
-- DROP TABLE IF EXISTS public.incoming_production_order_documents;
-- DROP TABLE IF EXISTS public.incoming_production_orders;
-- DROP TABLE IF EXISTS public.user_branch_selection;
