-- ============================================================
-- Process 28: Accounts Sales & Dispatch — Database Foundation
-- Step 1: Schema, storage, RLS only. No stock deduction, no UI.
--
-- Scope of this migration:
--   1. sales_entries.workflow_type column (legacy / delivery_based)
--   2. dispatches table — delivery/dispatch records linked to sales invoices
--   3. stock_allocations table — invoice-to-batch commitment ledger
--   4. delivery_verification_events table — idempotency parent for delivery
--   5. stock_movements table — physical movement ledger
--   6. cancellation_events table — idempotency parent for allocation release
--   7. payment_documents table — payment document records linked to invoices
--   8. accounts-documents storage bucket (private) for financial documents
--   9. RLS policies on new tables following existing conventions
--   10. Storage policies — direct authenticated access denied; gateway-only
--   11. inventory_logs.change_type CHECK extension + reference_type column
--
-- What this migration does NOT do:
--   ❌ No stock deduction on delivery (deferred to Stage 2)
--   ❌ No changes to confirm_invoice, cancel_invoice, reverse_sale
--   ❌ No changes to Zoho stock synchronization
--   ❌ No changes to production/Quality triggers
--   ❌ No UI components
--   ❌ No destructive operations, no table drops, no data reset
--   ❌ No automatic backfill of historical stock or allocations
-- ============================================================

-- ---------------------------------------------------------------------------
-- 0. sales_entries.workflow_type column
-- ---------------------------------------------------------------------------
ALTER TABLE public.sales_entries
  ADD COLUMN IF NOT EXISTS workflow_type TEXT NOT NULL DEFAULT 'legacy'
    CHECK (workflow_type IN ('legacy', 'delivery_based'));

-- ---------------------------------------------------------------------------
-- 1. Dispatch / delivery records
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Links to existing entities
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales_entries(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  finished_goods_id UUID REFERENCES public.finished_goods(id) ON DELETE SET NULL,

  -- Invoice details (denormalized for quick reference; sourced from sale)
  invoice_number TEXT,
  invoice_date DATE,
  invoice_document_url TEXT,

  -- E-way bill
  eway_bill_applicable BOOLEAN NOT NULL DEFAULT false,
  eway_bill_number TEXT,
  eway_bill_document_url TEXT,
  eway_bill_date DATE,

  -- Quantities
  dispatch_quantity INT NOT NULL CHECK (dispatch_quantity > 0),
  dispatch_date DATE NOT NULL DEFAULT CURRENT_DATE,
  delivery_quantity INT NOT NULL DEFAULT 0 CHECK (delivery_quantity >= 0),
  verified_delivery_quantity INT NOT NULL DEFAULT 0 CHECK (verified_delivery_quantity >= 0),

  -- Verification (signed triplicate invoice)
  signed_triplicate_invoice_url TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'discrepancy', 'cancelled')),
  discrepancy_reason TEXT,
  discrepancy_quantity INT NOT NULL DEFAULT 0 CHECK (discrepancy_quantity >= 0),
  discrepancy_authorized BOOLEAN NOT NULL DEFAULT false,
  discrepancy_authorized_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  discrepancy_authorized_at TIMESTAMPTZ,

  -- Cancellation
  cancelled BOOLEAN NOT NULL DEFAULT false,
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cancel_reason TEXT,

  -- Audit
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_dispatches_branch ON public.dispatches(branch_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_sale ON public.dispatches(sale_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_customer ON public.dispatches(customer_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_product ON public.dispatches(product_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_finished_goods ON public.dispatches(finished_goods_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_status ON public.dispatches(verification_status);
CREATE INDEX IF NOT EXISTS idx_dispatches_created_at ON public.dispatches(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispatches_cancelled ON public.dispatches(cancelled);

-- Enable RLS
ALTER TABLE public.dispatches ENABLE ROW LEVEL SECURITY;

-- RLS: Accounts — full access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts full access on dispatches'
      AND tablename = 'dispatches' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on dispatches"
      ON public.dispatches FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.dispatches.branch_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.dispatches.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Manager — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on dispatches'
      AND tablename = 'dispatches' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on dispatches"
      ON public.dispatches FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = public.dispatches.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Quality — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Quality read access on dispatches'
      AND tablename = 'dispatches' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Quality read access on dispatches"
      ON public.dispatches FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'quality' AND branch_id = public.dispatches.branch_id
        )
      );
  END IF;
END $$;

-- Updated-at trigger
CREATE OR REPLACE FUNCTION public.update_dispatches_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_dispatches_timestamp ON public.dispatches;
CREATE TRIGGER trg_update_dispatches_timestamp
  BEFORE UPDATE ON public.dispatches
  FOR EACH ROW
  EXECUTE FUNCTION public.update_dispatches_timestamp();

-- ---------------------------------------------------------------------------
-- 2. Stock allocations — invoice-to-batch commitment ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  sale_id UUID NOT NULL REFERENCES public.sales_entries(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  finished_goods_id UUID NOT NULL REFERENCES public.finished_goods(id) ON DELETE CASCADE,

  allocated_qty INT NOT NULL CHECK (allocated_qty > 0),
  delivered_qty INT NOT NULL DEFAULT 0 CHECK (delivered_qty >= 0),
  released_qty INT NOT NULL DEFAULT 0 CHECK (released_qty >= 0),

  CONSTRAINT stock_allocations_qty_check
    CHECK (allocated_qty >= delivered_qty + released_qty),

  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'partially_delivered', 'fully_delivered', 'released', 'cancelled')),

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One active allocation per batch per sale
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_allocations_sale_fg
  ON public.stock_allocations(sale_id, finished_goods_id)
  WHERE status = 'active';

-- Indexes
CREATE INDEX IF NOT EXISTS idx_stock_allocations_branch ON public.stock_allocations(branch_id);
CREATE INDEX IF NOT EXISTS idx_stock_allocations_sale ON public.stock_allocations(sale_id);
CREATE INDEX IF NOT EXISTS idx_stock_allocations_product ON public.stock_allocations(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_allocations_fg ON public.stock_allocations(finished_goods_id);
CREATE INDEX IF NOT EXISTS idx_stock_allocations_status ON public.stock_allocations(status);
CREATE INDEX IF NOT EXISTS idx_stock_allocations_created_at ON public.stock_allocations(created_at DESC);

-- Enable RLS
ALTER TABLE public.stock_allocations ENABLE ROW LEVEL SECURITY;

-- RLS: Accounts — full access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts full access on stock_allocations'
      AND tablename = 'stock_allocations' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on stock_allocations"
      ON public.stock_allocations FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.stock_allocations.branch_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.stock_allocations.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Manager — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on stock_allocations'
      AND tablename = 'stock_allocations' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on stock_allocations"
      ON public.stock_allocations FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = public.stock_allocations.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Quality — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Quality read access on stock_allocations'
      AND tablename = 'stock_allocations' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Quality read access on stock_allocations"
      ON public.stock_allocations FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'quality' AND branch_id = public.stock_allocations.branch_id
        )
      );
  END IF;
END $$;

-- Updated-at trigger
CREATE OR REPLACE FUNCTION public.update_stock_allocations_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_stock_allocations_timestamp ON public.stock_allocations;
CREATE TRIGGER trg_update_stock_allocations_timestamp
  BEFORE UPDATE ON public.stock_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.update_stock_allocations_timestamp();

-- ---------------------------------------------------------------------------
-- 3. Delivery verification events — idempotency parent
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.delivery_verification_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  idempotency_key TEXT NOT NULL UNIQUE,
  dispatch_id UUID NOT NULL REFERENCES public.dispatches(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales_entries(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,

  total_quantity INT NOT NULL CHECK (total_quantity > 0),

  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed')),

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

-- One active/completed event per dispatch
CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_verification_events_dispatch
  ON public.delivery_verification_events(dispatch_id)
  WHERE status IN ('pending', 'completed');

-- Indexes
CREATE INDEX IF NOT EXISTS idx_delivery_verification_events_branch ON public.delivery_verification_events(branch_id);
CREATE INDEX IF NOT EXISTS idx_delivery_verification_events_sale ON public.delivery_verification_events(sale_id);
CREATE INDEX IF NOT EXISTS idx_delivery_verification_events_status ON public.delivery_verification_events(status);
CREATE INDEX IF NOT EXISTS idx_delivery_verification_events_idempotency ON public.delivery_verification_events(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_delivery_verification_events_created_at ON public.delivery_verification_events(created_at DESC);

-- Enable RLS
ALTER TABLE public.delivery_verification_events ENABLE ROW LEVEL SECURITY;

-- RLS: Accounts — full access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts full access on delivery_verification_events'
      AND tablename = 'delivery_verification_events' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on delivery_verification_events"
      ON public.delivery_verification_events FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.delivery_verification_events.branch_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.delivery_verification_events.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Manager — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on delivery_verification_events'
      AND tablename = 'delivery_verification_events' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on delivery_verification_events"
      ON public.delivery_verification_events FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = public.delivery_verification_events.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Quality — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Quality read access on delivery_verification_events'
      AND tablename = 'delivery_verification_events' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Quality read access on delivery_verification_events"
      ON public.delivery_verification_events FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'quality' AND branch_id = public.delivery_verification_events.branch_id
        )
      );
  END IF;
END $$;

-- Updated-at trigger
CREATE OR REPLACE FUNCTION public.update_delivery_verification_events_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_delivery_verification_events_timestamp ON public.delivery_verification_events;
CREATE TRIGGER trg_update_delivery_verification_events_timestamp
  BEFORE UPDATE ON public.delivery_verification_events
  FOR EACH ROW
  EXECUTE FUNCTION public.update_delivery_verification_events_timestamp();

-- ---------------------------------------------------------------------------
-- 4. Stock movements — physical movement ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  movement_id TEXT NOT NULL UNIQUE,
  event_id UUID NOT NULL REFERENCES public.delivery_verification_events(id) ON DELETE CASCADE,
  dispatch_id UUID REFERENCES public.dispatches(id) ON DELETE SET NULL,
  sale_id UUID REFERENCES public.sales_entries(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  finished_goods_id UUID REFERENCES public.finished_goods(id) ON DELETE SET NULL,

  movement_type TEXT NOT NULL CHECK (
    movement_type IN ('DELIVERY_DEDUCTION', 'RETURN_ACCEPT', 'DELIVERY_REVERSAL', 'ALLOCATION_RELEASE')
  ),
  quantity_change INT NOT NULL,
  previous_stock INT,
  new_stock INT,

  -- Physical stock movements (delivery deduction / delivery reversal /
  -- return acceptance) must record the actual before-and-after physical
  -- quantities. Pure bookkeeping movements (e.g. ALLOCATION_RELEASE) may leave
  -- previous_stock / new_stock unset because no physical quantity moved.
  CONSTRAINT stock_movements_physical_stock_check CHECK (
    movement_type NOT IN ('DELIVERY_DEDUCTION', 'RETURN_ACCEPT', 'DELIVERY_REVERSAL')
    OR (previous_stock IS NOT NULL AND new_stock IS NOT NULL)
  ),

  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One movement row per batch per event
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_event_fg
  ON public.stock_movements(event_id, finished_goods_id);

-- Enforce that a stock movement's dispatch always matches the dispatch of its
-- delivery_verification_event. Cross-table referential consistency cannot be
-- expressed with a plain CHECK constraint, so it is enforced here, transactionally
-- with the insert/update, before any stock ledger row can be written.
CREATE OR REPLACE FUNCTION public.validate_stock_movement_dispatch_link()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_event_dispatch_id UUID;
BEGIN
  IF NEW.dispatch_id IS NOT NULL THEN
    SELECT d.dispatch_id INTO v_event_dispatch_id
    FROM public.delivery_verification_events d
    WHERE d.id = NEW.event_id;

    IF v_event_dispatch_id IS NULL OR v_event_dispatch_id <> NEW.dispatch_id THEN
      RAISE EXCEPTION 'stock_movements.dispatch_id (%) does not match the dispatch of delivery_verification_event (%)', NEW.dispatch_id, NEW.event_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_movements_dispatch_link ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_dispatch_link
  BEFORE INSERT OR UPDATE ON public.stock_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_stock_movement_dispatch_link();

-- Indexes
CREATE INDEX IF NOT EXISTS idx_stock_movements_branch ON public.stock_movements(branch_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_sale ON public.stock_movements(sale_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_dispatch ON public.stock_movements(dispatch_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON public.stock_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_fg ON public.stock_movements(finished_goods_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_type ON public.stock_movements(movement_type);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_at ON public.stock_movements(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_event_id ON public.stock_movements(event_id);

-- Enable RLS
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

-- RLS: Accounts — full access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts full access on stock_movements'
      AND tablename = 'stock_movements' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on stock_movements"
      ON public.stock_movements FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.stock_movements.branch_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.stock_movements.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Manager — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on stock_movements'
      AND tablename = 'stock_movements' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on stock_movements"
      ON public.stock_movements FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = public.stock_movements.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Quality — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Quality read access on stock_movements'
      AND tablename = 'stock_movements' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Quality read access on stock_movements"
      ON public.stock_movements FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'quality' AND branch_id = public.stock_movements.branch_id
        )
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Cancellation events — idempotency parent for allocation release
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cancellation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  idempotency_key TEXT NOT NULL UNIQUE,
  sale_id UUID NOT NULL REFERENCES public.sales_entries(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,

  released_qty INT NOT NULL CHECK (released_qty > 0),

  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed')),

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_cancellation_events_branch ON public.cancellation_events(branch_id);
CREATE INDEX IF NOT EXISTS idx_cancellation_events_sale ON public.cancellation_events(sale_id);
CREATE INDEX IF NOT EXISTS idx_cancellation_events_status ON public.cancellation_events(status);
CREATE INDEX IF NOT EXISTS idx_cancellation_events_idempotency ON public.cancellation_events(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_cancellation_events_created_at ON public.cancellation_events(created_at DESC);

-- Enable RLS
ALTER TABLE public.cancellation_events ENABLE ROW LEVEL SECURITY;

-- RLS: Accounts — full access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts full access on cancellation_events'
      AND tablename = 'cancellation_events' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on cancellation_events"
      ON public.cancellation_events FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.cancellation_events.branch_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.cancellation_events.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Manager — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on cancellation_events'
      AND tablename = 'cancellation_events' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on cancellation_events"
      ON public.cancellation_events FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = public.cancellation_events.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Quality — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Quality read access on cancellation_events'
      AND tablename = 'cancellation_events' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Quality read access on cancellation_events"
      ON public.cancellation_events FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'quality' AND branch_id = public.cancellation_events.branch_id
        )
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Payment document records (payment tracking only — never touches stock)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales_entries(id) ON DELETE CASCADE,

  document_url TEXT NOT NULL,
  payment_reference TEXT NOT NULL,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),

  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'rejected')),
  verified_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  verification_notes TEXT,

  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_payment_documents_branch ON public.payment_documents(branch_id);
CREATE INDEX IF NOT EXISTS idx_payment_documents_sale ON public.payment_documents(sale_id);
CREATE INDEX IF NOT EXISTS idx_payment_documents_status ON public.payment_documents(verification_status);
CREATE INDEX IF NOT EXISTS idx_payment_documents_created_at ON public.payment_documents(created_at DESC);

-- Enable RLS
ALTER TABLE public.payment_documents ENABLE ROW LEVEL SECURITY;

-- RLS: Accounts — full access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Accounts full access on payment_documents'
      AND tablename = 'payment_documents' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Accounts full access on payment_documents"
      ON public.payment_documents FOR ALL TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.payment_documents.branch_id
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'accounts' AND branch_id = public.payment_documents.branch_id
        )
      );
  END IF;
END $$;

-- RLS: Manager — read access, branch-scoped
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Manager read access on payment_documents'
      AND tablename = 'payment_documents' AND schemaname = 'public'
  ) THEN
    CREATE POLICY "Manager read access on payment_documents"
      ON public.payment_documents FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.users
          WHERE id = auth.uid() AND role = 'manager' AND branch_id = public.payment_documents.branch_id
        )
      );
  END IF;
END $$;

-- Updated-at trigger
CREATE OR REPLACE FUNCTION public.update_payment_documents_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_payment_documents_timestamp ON public.payment_documents;
CREATE TRIGGER trg_update_payment_documents_timestamp
  BEFORE UPDATE ON public.payment_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.update_payment_documents_timestamp();

-- ---------------------------------------------------------------------------
-- 7. inventory_logs — add reference_type column and delivery change types
-- ---------------------------------------------------------------------------
ALTER TABLE public.inventory_logs
  ADD COLUMN IF NOT EXISTS reference_type TEXT;

-- Additive change_type extension: register ONLY the delivery workflow values
-- alongside the previously deployed values, and leave the previously deployed
-- change_type CHECK constraint untouched, so that every change_type value
-- allowed before this migration keeps working.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'inventory_logs_delivery_workflow_check'
      AND conrelid = 'public.inventory_logs'::regclass
  ) THEN
    ALTER TABLE public.inventory_logs
      ADD CONSTRAINT inventory_logs_delivery_workflow_check
        CHECK (change_type IN (
          'sale', 'production', 'manual', 'transfer', 'PURCHASE_RECEIPT', 'PRODUCTION_CONSUMPTION', 'MATERIAL_ISSUE_REVERSAL',
          'DELIVERY_DEDUCTION', 'DELIVERY_REVERSAL', 'RETURN_ACCEPT', 'ALLOCATION_RELEASE'
        ));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 8. Private storage bucket for Accounts financial documents
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public)
VALUES ('accounts-documents', 'accounts-documents', false)
ON CONFLICT (id) DO NOTHING;

-- NOTE: No INSERT/SELECT/UPDATE/DELETE policies are created on
-- storage.objects for the accounts-documents bucket. Direct authenticated
-- access is denied by default. All document access must go through the
-- server-side gateway which uses supabaseAdmin (service_role) after
-- authenticating, checking role, linked-record ownership, branch, and
-- document type, and issuing short-lived signed URLs.
-- ============================================================
-- Done — Process 28 migration (Stage 1: Database Foundation)
-- No stock deduction paths introduced. No existing behavior changed.
-- ============================================================
