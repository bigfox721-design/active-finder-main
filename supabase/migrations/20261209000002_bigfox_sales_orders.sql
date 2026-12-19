-- ============================================================================
-- MIGRATION: BIGFOX Sales Order Master (Phase 1)
-- Promoted from: supabase/drafts/20261127000001_bigfox_sales_orders.DRAFT.sql
-- Bucket: bigfox-sales-orders (private)
-- Path convention: {branch_id}/{sales_order_id}/{document_uuid}.pdf
--
-- This is the BASE migration for the BIGFOX Sales Orders feature. It must be
-- applied before 20261209000003_bigfox_sales_order_batch_allocation.sql, which
-- replaces create_bigfox_sales_order() and adds batch allocation objects.
--
-- EXECUTION REQUIREMENTS
--   * The explicit BEGIN/COMMIT wrapper from the source draft was removed.
--     Supabase CLI migrations are applied inside a transaction by the runner.
--   * PostgreSQL 15+ is required (security_invoker view). Verified target: 17.6.
--   * Preflight (20261127000002_bigfox_sales_orders_PREFLIGHT.sql) must show no
--     existing bigfox_* objects and no bucket-name conflict before applying.
--   * TWO-PHASE APPLY. This file creates NO policies on storage.objects.
--     The two BIGFOX Storage policies live in
--     20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql
--     and must be applied afterwards by the owner of storage.objects or an
--     authorized superuser. `postgres` cannot create them (BYPASSRLS does not
--     permit policy DDL). Until Phase 2 is applied, Storage access to this
--     bucket is denied by default (fail-closed) and PDF upload/view is off.
--
-- PERMISSIONS (server-side, enforced in SECURITY DEFINER RPCs)
--   * create / save draft / upload PDF : accounts, manager
--   * confirm order                    : manager only
--   * create + confirm revision        : manager only
--   * record / cancel invoice link     : accounts, manager
--   * cancel a DRAFT order             : accounts, manager
--   * request cancellation             : accounts, manager
--   * cancel a CONFIRMED order         : manager only
--
-- LOCK HIERARCHY (documented and applied consistently)
--   bigfox_sales_orders (root/parent first, then child revision)
--     -> bigfox_sales_order_lines  (ORDER BY id)
--       -> bigfox_sales_order_invoice_links (ORDER BY id)
--   All write RPCs take the parent order row lock first. No transaction takes
--   a child lock before its parent lock, so no lock-order cycle exists.
--
-- DATA SAFETY
--   * Invoice recording is a quantity link only. It never deducts physical
--     stock and never creates sales_entries or dispatch records.
--   * Original PDFs are append-only: no storage UPDATE/DELETE policy.
--   * Audit rows cannot be inserted/updated/deleted by client roles; only the
--     SECURITY DEFINER RPCs write them.
--   * Orders with any audit or invoice history cannot be deleted.
-- ============================================================================
                          
-- ---------------------------------------------------------------------------
-- 0. Helper: branch access for BIGFOX Sales Orders (accounts/manager only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_access_branch(p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = auth.uid()
      AND u.role IN ('accounts', 'manager')
      AND u.branch_id = p_branch_id
  );
$$;

-- Unified document-visibility rule. The BIGFOX document table RLS and the
-- Phase-2 Storage policies MUST use this one function so table visibility and
-- PDF visibility can never drift apart.
--   * accounts, manager : authorized for the branch (existing rule)
--   * quality, user     : assigned to the same branch (read-only viewers)
-- NULL / unknown branch IDs, unknown roles and callers with a NULL auth.uid()
-- all fail closed. It never returns true for a branch the caller is not in.
-- SECURITY DEFINER keeps the lookup off the caller's SELECT/RLS rights, so a
-- later tightening of public.users cannot break policies at runtime.
CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_view_documents(p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_branch_id IS NULL THEN
    RETURN FALSE;
  END IF;
  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  IF public.bigfox_so_user_can_access_branch(p_branch_id) THEN
    RETURN TRUE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = auth.uid()
      AND u.branch_id = p_branch_id
      AND u.role IN ('quality', 'user')
  );
END;
$$;

-- Self-contained safe UUID parser for storage-policy folder checks.
-- Defined here (namespaced) so the draft does not depend on helpers that may
-- only exist in other, unapplied drafts.
CREATE OR REPLACE FUNCTION public.bigfox_so_safe_uuid(p_value TEXT)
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
  RETURN p_value::UUID;
EXCEPTION
  WHEN others THEN
    RETURN NULL;
END;
$$;

-- Internal helper: validate that a product / sub-product belongs to the branch.
-- Never granted to client roles; only called from SECURITY DEFINER RPCs.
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

-- ---------------------------------------------------------------------------
-- 1. Tables
--    Unique constraints are declared inline (PostgreSQL supports no
--    "ALTER TABLE ... ADD CONSTRAINT IF NOT EXISTS"); CREATE TABLE IF NOT EXISTS
--    makes the section idempotent.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bigfox_sales_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  customer_gstin TEXT,
  so_number TEXT NOT NULL,
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'confirmed', 'cancelled')),
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT,
  original_pdf_bucket TEXT,
  original_pdf_path TEXT,
  extracted_payload JSONB,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  cancellation_requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cancellation_requested_at TIMESTAMPTZ,
  cancellation_request_reason TEXT,
  revision_of UUID REFERENCES public.bigfox_sales_orders(id) ON DELETE SET NULL,
  revision_no INT NOT NULL DEFAULT 1,
  root_order_id UUID NOT NULL REFERENCES public.bigfox_sales_orders(id) ON DELETE RESTRICT,
  is_current BOOLEAN NOT NULL DEFAULT true,
  superseded_by UUID REFERENCES public.bigfox_sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, so_number),
  UNIQUE (id, branch_id)
);

CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  unmatched_code TEXT,
  unmatched_name TEXT,
  original_requested_qty INT NOT NULL DEFAULT 0 CHECK (original_requested_qty >= 0),
  ordered_qty INT NOT NULL CHECK (ordered_qty > 0),
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(6,2) NOT NULL DEFAULT 0,
  line_subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sales_order_id, line_no),
  UNIQUE (id, branch_id),
  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  storage_bucket TEXT NOT NULL DEFAULT 'bigfox-sales-orders',
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes BIGINT,
  sha256 TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (storage_bucket, storage_path),
  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_invoice_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_id UUID NOT NULL,
  sales_order_line_id UUID NOT NULL,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  -- Stable lineage identity: root order of the revision chain and the line number,
  -- so idempotent retries still resolve after links are migrated by a revision.
  order_root_id UUID NOT NULL REFERENCES public.bigfox_sales_orders(id) ON DELETE RESTRICT,
  line_no INT NOT NULL CHECK (line_no > 0),
  invoice_number TEXT,
  sales_entry_id UUID REFERENCES public.sales_entries(id) ON DELETE SET NULL,
  dispatch_id UUID REFERENCES public.dispatches(id) ON DELETE SET NULL,
  invoiced_qty INT NOT NULL CHECK (invoiced_qty > 0),
  idempotency_key UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  cancel_reason TEXT,
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_root_id, line_no, idempotency_key),
  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_order_line_id, branch_id)
    REFERENCES public.bigfox_sales_order_lines(id, branch_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.bigfox_sales_order_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_order_id UUID,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('order', 'line', 'document', 'invoice_link')),
  entity_id UUID,
  action TEXT NOT NULL
    CHECK (action IN (
      'created', 'updated', 'confirmed', 'cancelled', 'cancellation_requested',
      'revision_created', 'revision_superseded', 'invoice_recorded',
      'invoice_cancelled', 'invoice_links_migrated', 'document_registered'
    )),
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- MATCH SIMPLE: not enforced when sales_order_id is NULL (orphan-safe).
  FOREIGN KEY (sales_order_id, branch_id)
    REFERENCES public.bigfox_sales_orders(id, branch_id) ON DELETE RESTRICT
);

-- ---------------------------------------------------------------------------
-- 2. Indexes
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_bfso_branch ON public.bigfox_sales_orders(branch_id);
CREATE INDEX IF NOT EXISTS idx_bfso_customer ON public.bigfox_sales_orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_bfso_status ON public.bigfox_sales_orders(status);
CREATE INDEX IF NOT EXISTS idx_bfso_root ON public.bigfox_sales_orders(root_order_id);
CREATE INDEX IF NOT EXISTS idx_bfso_lines_order ON public.bigfox_sales_order_lines(sales_order_id);
CREATE INDEX IF NOT EXISTS idx_bfso_lines_branch ON public.bigfox_sales_order_lines(branch_id);
CREATE INDEX IF NOT EXISTS idx_bfso_docs_order ON public.bigfox_sales_order_documents(sales_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bfso_docs_one_primary
  ON public.bigfox_sales_order_documents(sales_order_id)
  WHERE is_primary;
CREATE INDEX IF NOT EXISTS idx_bfso_links_line ON public.bigfox_sales_order_invoice_links(sales_order_line_id);
CREATE INDEX IF NOT EXISTS idx_bfso_links_order ON public.bigfox_sales_order_invoice_links(sales_order_id);
CREATE INDEX IF NOT EXISTS idx_bfso_links_root_line
  ON public.bigfox_sales_order_invoice_links(order_root_id, line_no);
CREATE INDEX IF NOT EXISTS idx_bfso_audit_order ON public.bigfox_sales_order_audit_events(sales_order_id);

-- ---------------------------------------------------------------------------
-- 3. RLS
--    Read-only for client roles. ALL writes go through the validated
--    SECURITY DEFINER RPCs below. This prevents direct PostgREST writes from
--    bypassing confirmation, revision, cancellation, over-invoicing and
--    audit rules.
-- ---------------------------------------------------------------------------
ALTER TABLE public.bigfox_sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_invoice_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bigfox_sales_order_audit_events ENABLE ROW LEVEL SECURITY;

-- Remove any legacy permissive policies from earlier drafts (idempotent).
DROP POLICY IF EXISTS bfso_orders_rw ON public.bigfox_sales_orders;
DROP POLICY IF EXISTS bfso_lines_rw ON public.bigfox_sales_order_lines;
DROP POLICY IF EXISTS bfso_docs_rw ON public.bigfox_sales_order_documents;
DROP POLICY IF EXISTS bfso_links_rw ON public.bigfox_sales_order_invoice_links;
DROP POLICY IF EXISTS bfso_audit_insert ON public.bigfox_sales_order_audit_events;
DROP POLICY IF EXISTS bfso_orders_read_quality ON public.bigfox_sales_orders;

DROP POLICY IF EXISTS bfso_orders_read ON public.bigfox_sales_orders;
CREATE POLICY bfso_orders_read ON public.bigfox_sales_orders
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_view_documents(branch_id));

DROP POLICY IF EXISTS bfso_lines_read ON public.bigfox_sales_order_lines;
CREATE POLICY bfso_lines_read ON public.bigfox_sales_order_lines
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_access_branch(branch_id));

DROP POLICY IF EXISTS bfso_docs_read ON public.bigfox_sales_order_documents;
CREATE POLICY bfso_docs_read ON public.bigfox_sales_order_documents
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_view_documents(branch_id));

DROP POLICY IF EXISTS bfso_links_read ON public.bigfox_sales_order_invoice_links;
CREATE POLICY bfso_links_read ON public.bigfox_sales_order_invoice_links
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_access_branch(branch_id));

DROP POLICY IF EXISTS bfso_audit_read ON public.bigfox_sales_order_audit_events;
CREATE POLICY bfso_audit_read ON public.bigfox_sales_order_audit_events
  FOR SELECT TO authenticated
  USING (public.bigfox_so_user_can_access_branch(branch_id));

-- ---------------------------------------------------------------------------
-- 4. Storage bucket + policies
--    The bucket is private and PDF-only. If it already exists, its settings are
--    validated (never silently accepted).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_found BOOLEAN;
  v_public BOOLEAN;
  v_size_limit BIGINT;
  v_mimes TEXT[];
BEGIN
  SELECT TRUE, b."public", b.file_size_limit, b.allowed_mime_types
    INTO v_found, v_public, v_size_limit, v_mimes
  FROM storage.buckets b
  WHERE b.id = 'bigfox-sales-orders';

  IF NOT FOUND THEN
    INSERT INTO storage.buckets (id, name, "public", file_size_limit, allowed_mime_types)
    VALUES ('bigfox-sales-orders', 'bigfox-sales-orders', false, 26214400, ARRAY['application/pdf']::TEXT[]);
  ELSE
    IF v_public IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Bucket bigfox-sales-orders exists but is not private; fix it before applying';
    END IF;
    IF v_size_limit IS DISTINCT FROM 26214400::BIGINT THEN
      RAISE EXCEPTION 'Bucket bigfox-sales-orders exists with file_size_limit %, expected 26214400', v_size_limit;
    END IF;
    IF v_mimes IS NULL OR NOT (v_mimes <@ ARRAY['application/pdf']::TEXT[]) THEN
      RAISE EXCEPTION 'Bucket bigfox-sales-orders must restrict allowed_mime_types to application/pdf (found %)', v_mimes;
    END IF;
  END IF;
END $$;

-- DEFERRED TO PHASE 2 (admin artifact):
--   bfso_storage_select / bfso_storage_insert live in
--   20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql
--   because CREATE/DROP POLICY on storage.objects requires ownership of that
--   table (or superuser), which the migration role does not have.
--   Applying this file alone leaves Storage access denied by default: the
--   bucket is private, no permissive policy exists for it, and no UPDATE or
--   DELETE policy will ever be created (original PDFs are append-only).

-- ---------------------------------------------------------------------------
-- 5. Triggers
--    Reuses the existing production function public.set_updated_at().
--    It is NOT redefined here.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bigfox_so_set_root_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.root_order_id IS NULL THEN
    NEW.root_order_id := NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bfso_orders_root ON public.bigfox_sales_orders;
CREATE TRIGGER trg_bfso_orders_root
  BEFORE INSERT ON public.bigfox_sales_orders
  FOR EACH ROW EXECUTE FUNCTION public.bigfox_so_set_root_order();

DROP TRIGGER IF EXISTS trg_bfso_orders_updated_at ON public.bigfox_sales_orders;
CREATE TRIGGER trg_bfso_orders_updated_at
  BEFORE UPDATE ON public.bigfox_sales_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_bfso_lines_updated_at ON public.bigfox_sales_order_lines;
CREATE TRIGGER trg_bfso_lines_updated_at
  BEFORE UPDATE ON public.bigfox_sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- History guards: orders and lines with invoice/audit history cannot be deleted.
CREATE OR REPLACE FUNCTION public.bigfox_so_guard_order_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_audit_events a WHERE a.sales_order_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_links i WHERE i.sales_order_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_links i WHERE i.order_root_id = OLD.id) THEN
    RAISE EXCEPTION 'Sales order % has audit or invoice history and cannot be deleted', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_bfso_orders_no_delete ON public.bigfox_sales_orders;
CREATE TRIGGER trg_bfso_orders_no_delete
  BEFORE DELETE ON public.bigfox_sales_orders
  FOR EACH ROW EXECUTE FUNCTION public.bigfox_so_guard_order_delete();

CREATE OR REPLACE FUNCTION public.bigfox_so_guard_line_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_invoice_links i WHERE i.sales_order_line_id = OLD.id) THEN
    RAISE EXCEPTION 'Line % has invoice history and cannot be deleted', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_bfso_lines_no_delete ON public.bigfox_sales_order_lines;
CREATE TRIGGER trg_bfso_lines_no_delete
  BEFORE DELETE ON public.bigfox_sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION public.bigfox_so_guard_line_delete();

-- ---------------------------------------------------------------------------
-- 6. View: live remaining requirement (confirmed + current orders only)
-- ---------------------------------------------------------------------------
-- Requires PostgreSQL 15+ (security_invoker).
CREATE OR REPLACE VIEW public.bigfox_sales_order_line_summary
WITH (security_invoker = true) AS
SELECT
  l.id AS line_id,
  l.sales_order_id,
  l.branch_id,
  l.product_id,
  l.sub_product_id,
  l.original_requested_qty,
  l.ordered_qty,
  COALESCE((
    SELECT SUM(i.invoiced_qty)
    FROM public.bigfox_sales_order_invoice_links i
    WHERE i.sales_order_line_id = l.id AND i.status = 'active'
  ), 0) AS invoiced_qty,
  -- Deliberately not clamped with GREATEST: write RPCs reject over-invoicing,
  -- so a negative value here signals a data anomaly instead of hiding it.
  l.ordered_qty - COALESCE((
    SELECT SUM(i.invoiced_qty)
    FROM public.bigfox_sales_order_invoice_links i
    WHERE i.sales_order_line_id = l.id AND i.status = 'active'
  ), 0) AS remaining_requirement_qty
FROM public.bigfox_sales_order_lines l
WHERE EXISTS (
  SELECT 1 FROM public.bigfox_sales_orders o
  WHERE o.id = l.sales_order_id
    AND o.is_current = true
    AND o.status = 'confirmed'
);

-- ---------------------------------------------------------------------------
-- 7. RPCs (role + branch enforced server-side)
-- ---------------------------------------------------------------------------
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
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts') THEN
    RAISE EXCEPTION 'Only accounts can create BIGFOX sales orders';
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
      PERFORM public.bigfox_so_validate_line_mapping(p_branch_id, v_product_id, v_sub_product_id);

      INSERT INTO public.bigfox_sales_order_lines (
        sales_order_id, branch_id, line_no, product_id, sub_product_id, unmatched_code, unmatched_name,
        original_requested_qty, ordered_qty, unit_price, tax_rate, line_subtotal, line_total
      ) VALUES (
        v_order_id, p_branch_id,
        COALESCE((v_line.line->>'line_no')::INT, v_line.ord::INT),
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
      );
    END LOOP;
  END IF;

  INSERT INTO public.bigfox_sales_order_audit_events (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, after_json)
  VALUES (v_order_id, p_branch_id, 'order', v_order_id, 'created', auth.uid(), jsonb_build_object('status','draft'));

  RETURN jsonb_build_object('success', true, 'sales_order_id', v_order_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_bigfox_sales_order(
  p_order_id UUID,
  p_header JSONB,
  p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_line RECORD;
  v_product_id UUID;
  v_sub_product_id UUID;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts','manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can update BIGFOX sales orders';
  END IF;
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF v_order.status <> 'draft' THEN RAISE EXCEPTION 'Only draft orders can be edited'; END IF;
  IF NOT v_order.is_current THEN RAISE EXCEPTION 'Superseded orders cannot be edited'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  IF (p_header->>'customer_id') IS NOT NULL AND (p_header->>'customer_id') <> '' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = (p_header->>'customer_id')::UUID
        AND c.branch_id = v_order.branch_id
        AND c.status = 'active'
    ) THEN
      RAISE EXCEPTION 'Customer % is not an active customer in this branch', (p_header->>'customer_id')::UUID;
    END IF;
  END IF;

  UPDATE public.bigfox_sales_orders SET
    customer_id = COALESCE((p_header->>'customer_id')::UUID, customer_id),
    customer_name = COALESCE(p_header->>'customer_name', customer_name),
    customer_gstin = COALESCE(p_header->>'customer_gstin', customer_gstin),
    so_number = COALESCE(p_header->>'so_number', so_number),
    order_date = COALESCE((p_header->>'order_date')::DATE, order_date),
    notes = COALESCE(p_header->>'notes', notes),
    subtotal = COALESCE((p_header->>'subtotal')::NUMERIC, subtotal),
    tax_total = COALESCE((p_header->>'tax_total')::NUMERIC, tax_total),
    grand_total = COALESCE((p_header->>'grand_total')::NUMERIC, grand_total),
    updated_at = NOW()
  WHERE id = p_order_id;

  -- Draft lines have no invoice links (links only exist after confirmation),
  -- so the history guard trigger permits this replacement.
  DELETE FROM public.bigfox_sales_order_lines WHERE sales_order_id = p_order_id;
  IF p_lines IS NOT NULL THEN
    FOR v_line IN
      SELECT t.line, t.ord
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(line, ord)
    LOOP
      v_product_id := NULLIF(v_line.line->>'product_id','')::UUID;
      v_sub_product_id := NULLIF(v_line.line->>'sub_product_id','')::UUID;
      PERFORM public.bigfox_so_validate_line_mapping(v_order.branch_id, v_product_id, v_sub_product_id);

      INSERT INTO public.bigfox_sales_order_lines (
        sales_order_id, branch_id, line_no, product_id, sub_product_id, unmatched_code, unmatched_name,
        original_requested_qty, ordered_qty, unit_price, tax_rate, line_subtotal, line_total
      ) VALUES (
        p_order_id, v_order.branch_id,
        COALESCE((v_line.line->>'line_no')::INT, v_line.ord::INT),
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
      );
    END LOOP;
  END IF;

  INSERT INTO public.bigfox_sales_order_audit_events (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, after_json)
  VALUES (p_order_id, v_order.branch_id, 'order', p_order_id, 'updated', auth.uid(), p_header);

  RETURN jsonb_build_object('success', true, 'sales_order_id', p_order_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_bigfox_sales_order(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_parent public.bigfox_sales_orders%ROWTYPE;
  v_parent_id UUID;
  v_parent_line RECORD;
  v_new_line_id UUID;
  v_new_ordered INT;
  v_active_invoiced BIGINT;
  v_link_rows INT;
  v_migrated_links INT := 0;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role <> 'manager' THEN
    RAISE EXCEPTION 'Only manager can confirm BIGFOX sales orders';
  END IF;

  -- Lock hierarchy: parent order -> child order -> parent lines -> active links.
  SELECT revision_of INTO v_parent_id FROM public.bigfox_sales_orders WHERE id = p_order_id;
  IF v_parent_id IS NOT NULL THEN
    PERFORM 1 FROM public.bigfox_sales_orders WHERE id = v_parent_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent order not found'; END IF;
  END IF;
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled orders cannot be confirmed';
  END IF;
  -- Idempotent retry: a committed confirmation must not re-run migration.
  IF v_order.status = 'confirmed' THEN
    RETURN jsonb_build_object('success', true, 'sales_order_id', p_order_id, 'idempotent', true, 'status', 'confirmed');
  END IF;
  IF v_order.status <> 'draft' THEN RAISE EXCEPTION 'Only draft orders can be confirmed'; END IF;
  IF NOT v_order.is_current THEN RAISE EXCEPTION 'Superseded orders cannot be confirmed'; END IF;
  IF EXISTS (SELECT 1 FROM public.bigfox_sales_order_lines WHERE sales_order_id = p_order_id AND product_id IS NULL) THEN
    RAISE EXCEPTION 'All product lines must be mapped before confirmation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bigfox_sales_order_lines WHERE sales_order_id = p_order_id) THEN
    RAISE EXCEPTION 'At least one product line is required before confirmation';
  END IF;
  -- Re-validate branch ownership at confirmation time (products can be moved).
  IF EXISTS (
    SELECT 1
    FROM public.bigfox_sales_order_lines l
    LEFT JOIN public.products p ON p.id = l.product_id
    LEFT JOIN public.sub_products sp ON sp.id = l.sub_product_id
    WHERE l.sales_order_id = p_order_id
      AND (
        p.id IS NULL
        OR p.branch_id IS DISTINCT FROM v_order.branch_id
        OR (l.sub_product_id IS NOT NULL AND (sp.id IS NULL OR sp.product_id IS DISTINCT FROM l.product_id))
      )
  ) THEN
    RAISE EXCEPTION 'One or more lines reference a product/sub-product outside this branch';
  END IF;
  IF v_order.customer_id IS NULL THEN
    RAISE EXCEPTION 'A valid customer must be selected before confirmation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.customers c
    WHERE c.id = v_order.customer_id AND c.branch_id = v_order.branch_id AND c.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Selected customer is not valid for this branch';
  END IF;

  IF v_order.revision_of IS NOT NULL THEN
    SELECT * INTO v_parent FROM public.bigfox_sales_orders WHERE id = v_order.revision_of;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent order not found'; END IF;
    IF v_parent.status <> 'confirmed' THEN RAISE EXCEPTION 'Parent order is not confirmed'; END IF;
    IF NOT v_parent.is_current THEN RAISE EXCEPTION 'Parent order is already superseded'; END IF;

    -- Deterministic order: lines by id, then active links by id.
    PERFORM 1
    FROM public.bigfox_sales_order_lines
    WHERE sales_order_id = v_parent.id
    ORDER BY id
    FOR UPDATE;

    PERFORM 1
    FROM public.bigfox_sales_order_invoice_links i
    WHERE i.sales_order_line_id IN (
      SELECT l.id FROM public.bigfox_sales_order_lines l WHERE l.sales_order_id = v_parent.id
    )
      AND i.status = 'active'
    ORDER BY i.id
    FOR UPDATE;

    IF (SELECT COUNT(*) FROM public.bigfox_sales_order_lines WHERE sales_order_id = v_parent.id)
       <> (SELECT COUNT(*) FROM public.bigfox_sales_order_lines WHERE sales_order_id = v_order.id) THEN
      RAISE EXCEPTION 'Revision line count does not match parent';
    END IF;

    -- Validate ALL mappings and quantities BEFORE migrating anything.
    FOR v_parent_line IN
      SELECT * FROM public.bigfox_sales_order_lines
      WHERE sales_order_id = v_parent.id
      ORDER BY line_no
    LOOP
      SELECT nl.id, nl.ordered_qty
        INTO v_new_line_id, v_new_ordered
      FROM public.bigfox_sales_order_lines nl
      WHERE nl.sales_order_id = v_order.id
        AND nl.line_no = v_parent_line.line_no
        AND nl.product_id IS NOT DISTINCT FROM v_parent_line.product_id
        AND nl.sub_product_id IS NOT DISTINCT FROM v_parent_line.sub_product_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Revision line % does not match parent line (product/sub-product mismatch)', v_parent_line.line_no;
      END IF;

      SELECT COALESCE(SUM(i.invoiced_qty), 0)
        INTO v_active_invoiced
      FROM public.bigfox_sales_order_invoice_links i
      WHERE i.sales_order_line_id = v_parent_line.id
        AND i.status = 'active';

      IF v_active_invoiced > v_new_ordered THEN
        RAISE EXCEPTION
          'Revision line % would be over-invoiced: invoiced %, revised ordered quantity %',
          v_parent_line.line_no, v_active_invoiced, v_new_ordered;
      END IF;
    END LOOP;

    -- Migrate each active link exactly once (idempotent: link identity is preserved).
    FOR v_parent_line IN
      SELECT * FROM public.bigfox_sales_order_lines
      WHERE sales_order_id = v_parent.id
      ORDER BY line_no
    LOOP
      SELECT nl.id INTO v_new_line_id
      FROM public.bigfox_sales_order_lines nl
      WHERE nl.sales_order_id = v_order.id AND nl.line_no = v_parent_line.line_no;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Revision line % is missing during migration', v_parent_line.line_no;
      END IF;

      UPDATE public.bigfox_sales_order_invoice_links
      SET sales_order_id = v_order.id,
          sales_order_line_id = v_new_line_id
      WHERE sales_order_line_id = v_parent_line.id
        AND status = 'active';
      GET DIAGNOSTICS v_link_rows = ROW_COUNT;
      v_migrated_links := v_migrated_links + v_link_rows;
    END LOOP;

    INSERT INTO public.bigfox_sales_order_audit_events
      (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata)
    VALUES
      (v_parent.id, v_parent.branch_id, 'order', v_parent.id, 'invoice_links_migrated', auth.uid(),
       jsonb_build_object('moved_to', v_order.id, 'link_count', v_migrated_links));

    UPDATE public.bigfox_sales_orders
    SET is_current = false, superseded_by = v_order.id, updated_at = NOW()
    WHERE id = v_parent.id;

    INSERT INTO public.bigfox_sales_order_audit_events
      (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata)
    VALUES
      (v_parent.id, v_parent.branch_id, 'order', v_parent.id, 'revision_superseded', auth.uid(),
       jsonb_build_object('superseded_by', v_order.id));
  END IF;

  UPDATE public.bigfox_sales_orders
  SET status = 'confirmed', confirmed_by = auth.uid(), confirmed_at = NOW(), updated_at = NOW(), is_current = true
  WHERE id = p_order_id;

  INSERT INTO public.bigfox_sales_order_audit_events (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, after_json)
  VALUES (p_order_id, v_order.branch_id, 'order', p_order_id, 'confirmed', auth.uid(),
          jsonb_build_object('status','confirmed','revision_of', v_order.revision_of));

  RETURN jsonb_build_object('success', true, 'sales_order_id', p_order_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.request_bigfox_sales_order_cancellation(
  p_order_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts','manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can request cancellation';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A cancellation reason is required';
  END IF;
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF v_order.status = 'cancelled' THEN RAISE EXCEPTION 'Sales order is already cancelled'; END IF;
  IF NOT v_order.is_current THEN RAISE EXCEPTION 'Superseded orders cannot be cancelled'; END IF;
  IF v_order.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Cancellation can only be requested for a confirmed sales order';
  END IF;
  IF v_order.cancellation_requested_at IS NOT NULL THEN
    RAISE EXCEPTION 'A cancellation request is already pending for this order';
  END IF;

  UPDATE public.bigfox_sales_orders
  SET cancellation_requested_by = auth.uid(),
      cancellation_requested_at = NOW(),
      cancellation_request_reason = btrim(p_reason),
      updated_at = NOW()
  WHERE id = p_order_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, reason)
  VALUES
    (p_order_id, v_order.branch_id, 'order', p_order_id, 'cancellation_requested', auth.uid(), btrim(p_reason));

  RETURN jsonb_build_object('success', true, 'sales_order_id', p_order_id, 'status', 'cancellation_requested');
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_active_links BIGINT;
  v_active_qty BIGINT;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts','manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can cancel BIGFOX sales orders';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A cancellation reason is required';
  END IF;
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Sales order is already cancelled';
  END IF;
  IF NOT v_order.is_current THEN
    RAISE EXCEPTION 'Superseded orders cannot be cancelled';
  END IF;
  IF v_order.status = 'confirmed' AND v_role <> 'manager' THEN
    RAISE EXCEPTION 'Only a manager can cancel a confirmed sales order; request cancellation instead';
  END IF;

  -- Invoice links are preserved (never deleted). Their quantities stay visible
  -- on the order, in audit history and in the invoice-links list.
  SELECT COUNT(*), COALESCE(SUM(i.invoiced_qty), 0)
    INTO v_active_links, v_active_qty
  FROM public.bigfox_sales_order_invoice_links i
  WHERE i.sales_order_id = p_order_id AND i.status = 'active';

  UPDATE public.bigfox_sales_orders
  SET status = 'cancelled',
      cancelled_by = auth.uid(),
      cancelled_at = NOW(),
      cancel_reason = btrim(p_reason),
      updated_at = NOW()
  WHERE id = p_order_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, reason, metadata)
  VALUES
    (p_order_id, v_order.branch_id, 'order', p_order_id, 'cancelled', auth.uid(), btrim(p_reason),
     jsonb_build_object('previous_status', v_order.status,
                        'preserved_active_invoice_links', v_active_links,
                        'preserved_active_invoiced_qty', v_active_qty));

  RETURN jsonb_build_object('success', true, 'sales_order_id', p_order_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_bigfox_so_invoice(
  p_line_id UUID,
  p_qty INT,
  p_invoice_number TEXT,
  p_idempotency_key UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_line public.bigfox_sales_order_lines%ROWTYPE;
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_existing public.bigfox_sales_order_invoice_links%ROWTYPE;
  v_root_id UUID;
  v_invoiced BIGINT;
  v_remaining BIGINT;
  v_link_id UUID;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts','manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can record invoices';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required';
  END IF;
  IF p_qty <= 0 THEN
    RAISE EXCEPTION 'Quantity must be positive';
  END IF;

  -- Establish line and parent order IDs without locking.
  SELECT * INTO v_line FROM public.bigfox_sales_order_lines WHERE id = p_line_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Line not found'; END IF;

  -- Lock hierarchy: order first, then line.
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = v_line.sales_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  SELECT * INTO v_line FROM public.bigfox_sales_order_lines WHERE id = p_line_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Line not found'; END IF;
  IF v_line.sales_order_id IS DISTINCT FROM v_order.id THEN
    -- The line was migrated to another order between the initial read and the
    -- lock (revision confirmation). Abort so the caller retries cleanly.
    RAISE EXCEPTION 'Line moved to another sales order during invoicing; retry';
  END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_line.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  v_root_id := COALESCE(v_order.root_order_id, v_order.id);

  -- Idempotency is resolved on the stable lineage identity (root + line_no),
  -- so a retry still returns the link after a revision migrated it.
  SELECT * INTO v_existing
  FROM public.bigfox_sales_order_invoice_links
  WHERE order_root_id = v_root_id
    AND line_no = v_line.line_no
    AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'link_id', v_existing.id, 'idempotent', true, 'status', v_existing.status);
  END IF;

  IF v_order.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Order must be confirmed before invoicing';
  END IF;
  IF NOT v_order.is_current THEN
    RAISE EXCEPTION 'Order is superseded and cannot receive new invoice links';
  END IF;

  SELECT COALESCE(SUM(i.invoiced_qty), 0)
    INTO v_invoiced
  FROM public.bigfox_sales_order_invoice_links i
  WHERE i.sales_order_line_id = p_line_id AND i.status = 'active';

  v_remaining := v_line.ordered_qty - v_invoiced;
  IF p_qty > v_remaining THEN
    RAISE EXCEPTION 'Requested quantity (%) exceeds remaining requirement (%)', p_qty, v_remaining;
  END IF;

  INSERT INTO public.bigfox_sales_order_invoice_links (
    sales_order_id, sales_order_line_id, branch_id, order_root_id, line_no,
    invoice_number, invoiced_qty, idempotency_key, created_by
  ) VALUES (
    v_line.sales_order_id, p_line_id, v_line.branch_id, v_root_id, v_line.line_no,
    p_invoice_number, p_qty, p_idempotency_key, auth.uid()
  ) RETURNING id INTO v_link_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata)
  VALUES
    (v_line.sales_order_id, v_line.branch_id, 'invoice_link', v_link_id, 'invoice_recorded', auth.uid(),
     jsonb_build_object('qty', p_qty, 'invoice_number', p_invoice_number, 'line_no', v_line.line_no));

  RETURN jsonb_build_object('success', true, 'link_id', v_link_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_bigfox_so_invoice(
  p_link_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_link public.bigfox_sales_order_invoice_links%ROWTYPE;
  v_order_id UUID;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts','manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can cancel invoices';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A cancellation reason is required';
  END IF;
  SELECT * INTO v_link FROM public.bigfox_sales_order_invoice_links WHERE id = p_link_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice link not found'; END IF;
  v_order_id := v_link.sales_order_id;

  -- Lock hierarchy: parent order first, then the invoice link.
  PERFORM 1 FROM public.bigfox_sales_orders WHERE id = v_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  SELECT * INTO v_link FROM public.bigfox_sales_order_invoice_links WHERE id = p_link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice link not found'; END IF;
  IF v_link.sales_order_id IS DISTINCT FROM v_order_id THEN
    RAISE EXCEPTION 'Invoice link moved to another sales order; retry';
  END IF;
  IF v_link.status <> 'active' THEN RAISE EXCEPTION 'Invoice link is not active'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_link.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  UPDATE public.bigfox_sales_order_invoice_links
  SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_at = NOW(), cancelled_by = auth.uid()
  WHERE id = p_link_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, reason)
  VALUES
    (v_link.sales_order_id, v_link.branch_id, 'invoice_link', p_link_id, 'invoice_cancelled', auth.uid(), btrim(p_reason));

  RETURN jsonb_build_object('success', true, 'link_id', p_link_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.register_bigfox_so_document(
  p_order_id UUID,
  p_storage_path TEXT,
  p_file_name TEXT,
  p_sha256 TEXT,
  p_size_bytes BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_primary BOOLEAN;
  v_doc_id UUID;
  v_object_found BOOLEAN;
  v_object_size BIGINT;
  v_object_mime TEXT;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role NOT IN ('accounts','manager') THEN
    RAISE EXCEPTION 'Only accounts or manager can attach documents';
  END IF;
  IF p_storage_path IS NULL OR p_file_name IS NULL OR btrim(p_file_name) = '' THEN
    RAISE EXCEPTION 'Storage path and file name are required';
  END IF;
  IF p_size_bytes IS NULL THEN
    RAISE EXCEPTION 'Declared file size is required to verify the uploaded object';
  END IF;
  IF p_size_bytes <= 0 OR p_size_bytes > 26214400 THEN
    RAISE EXCEPTION 'File size is outside the allowed range';
  END IF;

  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;
  IF NOT v_order.is_current THEN
    RAISE EXCEPTION 'Documents cannot be attached to a superseded order';
  END IF;
  IF v_order.status NOT IN ('draft','confirmed') THEN
    RAISE EXCEPTION 'Documents cannot be attached to a cancelled order';
  END IF;

  -- Path must be exactly {branch_id}/{order_id}/{file}.pdf inside the private
  -- bucket, i.e. exactly two folder segments before the file name.
  IF p_storage_path NOT LIKE (v_order.branch_id::TEXT || '/' || p_order_id::TEXT || '/%') THEN
    RAISE EXCEPTION 'Storage path does not match the order branch/order folder';
  END IF;
  IF array_length(storage.foldername(p_storage_path), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Storage path must have exactly two folder segments: {branch}/{order}/{file}.pdf';
  END IF;
  IF lower(right(p_storage_path, 4)) <> '.pdf' THEN
    RAISE EXCEPTION 'Only PDF documents are allowed';
  END IF;

  -- The uploaded object must actually exist in the private bucket, and its
  -- metadata must be consistent with the declared size / MIME type. Runs as the
  -- function owner (SECURITY DEFINER). It does NOT compare
  -- storage.objects.owner with auth.uid() by design: the approved model is a
  -- shared branch workspace.
  SELECT TRUE,
         CASE WHEN (o.metadata->>'size') ~ '^[0-9]{1,15}([.][0-9]{1,6})?$'
              THEN round((o.metadata->>'size')::NUMERIC)::BIGINT
              ELSE NULL END,
         lower(NULLIF(btrim(split_part(COALESCE(o.metadata->>'mimetype', ''), ';', 1)), ''))
    INTO v_object_found, v_object_size, v_object_mime
  FROM storage.objects o
  WHERE o.bucket_id = 'bigfox-sales-orders'
    AND o.name = p_storage_path;

  IF NOT COALESCE(v_object_found, FALSE) THEN
    RAISE EXCEPTION 'Uploaded object not found in storage bucket bigfox-sales-orders for path %', p_storage_path;
  END IF;
  IF v_object_size IS NULL THEN
    RAISE EXCEPTION 'Uploaded object metadata does not expose a valid size; refusing registration for %', p_storage_path;
  END IF;
  IF v_object_size <> p_size_bytes THEN
    RAISE EXCEPTION 'Uploaded object size % bytes does not match declared size % bytes', v_object_size, p_size_bytes;
  END IF;
  IF v_object_mime IS NOT NULL AND v_object_mime <> 'application/pdf' THEN
    RAISE EXCEPTION 'Uploaded object MIME type % is not application/pdf', v_object_mime;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_documents d
    WHERE d.storage_bucket = 'bigfox-sales-orders' AND d.storage_path = p_storage_path
  ) THEN
    RAISE EXCEPTION 'This document is already registered';
  END IF;

  v_primary := NOT EXISTS (
    SELECT 1 FROM public.bigfox_sales_order_documents d
    WHERE d.sales_order_id = p_order_id AND d.is_primary
  );

  INSERT INTO public.bigfox_sales_order_documents (
    sales_order_id, branch_id, storage_bucket, storage_path, file_name, mime_type,
    size_bytes, sha256, is_primary, uploaded_by
  ) VALUES (
    p_order_id, v_order.branch_id, 'bigfox-sales-orders', p_storage_path, p_file_name, 'application/pdf',
    p_size_bytes, p_sha256, v_primary, auth.uid()
  ) RETURNING id INTO v_doc_id;

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata)
  VALUES
    (p_order_id, v_order.branch_id, 'document', v_doc_id, 'document_registered', auth.uid(),
     jsonb_build_object('file_name', p_file_name, 'is_primary', v_primary));

  RETURN jsonb_build_object('success', true, 'document_id', v_doc_id, 'is_primary', v_primary);
END;
$$;

-- ---------------------------------------------------------------------------
-- 7b. Revision (conservative: creates a draft copy; does not migrate invoice links)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_bigfox_sales_order_revision(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.get_current_user_role();
  v_order public.bigfox_sales_orders%ROWTYPE;
  v_new_id UUID;
  v_root_id UUID;
  v_root_number TEXT;
  v_next_revision_no INT;
  v_line RECORD;
BEGIN
  PERFORM public.assert_not_maintenance();
  IF v_role <> 'manager' THEN
    RAISE EXCEPTION 'Only manager can create BIGFOX sales order revisions';
  END IF;
  SELECT * INTO v_order FROM public.bigfox_sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sales order not found'; END IF;
  IF v_order.status <> 'confirmed' THEN RAISE EXCEPTION 'Only confirmed orders can be revised'; END IF;
  IF NOT v_order.is_current THEN RAISE EXCEPTION 'Superseded orders cannot be revised'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.bigfox_sales_orders r
    WHERE r.revision_of = p_order_id AND r.status = 'draft' AND r.is_current
  ) THEN
    RAISE EXCEPTION 'A draft revision already exists for this sales order';
  END IF;
  IF NOT public.bigfox_so_user_can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this branch';
  END IF;

  v_root_id := COALESCE(v_order.root_order_id, v_order.id);

  SELECT so_number INTO v_root_number
  FROM public.bigfox_sales_orders
  WHERE id = v_root_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Root sales order not found'; END IF;

  -- Max across the whole chain so a cancelled draft revision cannot make the
  -- next revision number collide with it.
  SELECT COALESCE(MAX(revision_no), 0) + 1 INTO v_next_revision_no
  FROM public.bigfox_sales_orders
  WHERE root_order_id = v_root_id;

  INSERT INTO public.bigfox_sales_orders (
    branch_id, customer_id, customer_name, customer_gstin, so_number, order_date, status,
    subtotal, tax_total, grand_total, notes, original_pdf_bucket, original_pdf_path,
    extracted_payload, revision_of, revision_no, root_order_id, is_current, created_by
  ) VALUES (
    v_order.branch_id, v_order.customer_id, v_order.customer_name, v_order.customer_gstin,
    v_root_number || '-R' || v_next_revision_no, v_order.order_date, 'draft',
    v_order.subtotal, v_order.tax_total, v_order.grand_total, v_order.notes,
    v_order.original_pdf_bucket, v_order.original_pdf_path, v_order.extracted_payload,
    v_order.id, v_next_revision_no, v_root_id, true, auth.uid()
  ) RETURNING id INTO v_new_id;

  FOR v_line IN
    SELECT * FROM public.bigfox_sales_order_lines
    WHERE sales_order_id = p_order_id
    ORDER BY line_no
  LOOP
    INSERT INTO public.bigfox_sales_order_lines (
      sales_order_id, branch_id, line_no, product_id, sub_product_id, unmatched_code, unmatched_name,
      original_requested_qty, ordered_qty, unit_price, tax_rate, line_subtotal, line_total
    ) VALUES (
      v_new_id, v_line.branch_id, v_line.line_no, v_line.product_id, v_line.sub_product_id,
      v_line.unmatched_code, v_line.unmatched_name,
      v_line.original_requested_qty, v_line.ordered_qty, v_line.unit_price, v_line.tax_rate,
      v_line.line_subtotal, v_line.line_total
    );
  END LOOP;

  -- Original remains current while the revision is a draft.
  -- Superseding happens only when the revision is confirmed.

  INSERT INTO public.bigfox_sales_order_audit_events
    (sales_order_id, branch_id, entity_type, entity_id, action, actor_id, metadata)
  VALUES
    (v_new_id, v_order.branch_id, 'order', v_new_id, 'revision_created', auth.uid(),
     jsonb_build_object('previous_order_id', p_order_id, 'revision_no', v_next_revision_no));

  RETURN jsonb_build_object('success', true, 'sales_order_id', v_new_id, 'revision_of', p_order_id);
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Privileges
--    Tables are read-only to clients; RPCs (SECURITY DEFINER, owned by the
--    migration role) perform all writes. The security_invoker view needs an
--    explicit SELECT grant plus SELECT on its base tables.
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.bigfox_sales_orders FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_lines FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_documents FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_invoice_links FROM anon, authenticated;
REVOKE ALL ON TABLE public.bigfox_sales_order_audit_events FROM anon, authenticated;

GRANT SELECT ON TABLE public.bigfox_sales_orders TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_lines TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_documents TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_invoice_links TO authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_audit_events TO authenticated;

REVOKE ALL ON TABLE public.bigfox_sales_order_line_summary FROM anon, authenticated;
GRANT SELECT ON TABLE public.bigfox_sales_order_line_summary TO authenticated;

REVOKE ALL ON FUNCTION public.bigfox_so_user_can_access_branch(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bigfox_so_user_can_access_branch(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.bigfox_so_safe_uuid(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bigfox_so_safe_uuid(TEXT) TO authenticated;

-- Required by the BIGFOX table RLS policies AND by the Phase-2 Storage
-- policies, which execute as `authenticated`. Missing this grant makes policy
-- evaluation raise 42501 instead of merely returning false.
REVOKE ALL ON FUNCTION public.bigfox_so_user_can_view_documents(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bigfox_so_user_can_view_documents(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.bigfox_so_validate_line_mapping(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bigfox_so_set_root_order() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bigfox_so_guard_order_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bigfox_so_guard_line_delete() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.create_bigfox_sales_order(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bigfox_sales_order(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT, JSONB, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.update_bigfox_sales_order(UUID, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_bigfox_sales_order(UUID, JSONB, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_bigfox_sales_order(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_bigfox_sales_order(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_bigfox_sales_order(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_bigfox_sales_order(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.record_bigfox_so_invoice(UUID, INT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_bigfox_so_invoice(UUID, INT, TEXT, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.register_bigfox_so_document(UUID, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_bigfox_so_document(UUID, TEXT, TEXT, TEXT, BIGINT) TO authenticated;

REVOKE ALL ON FUNCTION public.create_bigfox_sales_order_revision(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bigfox_sales_order_revision(UUID) TO authenticated;
