-- Phase 1A: DATABASE READ/SELECT BRANCH ISOLATION
--
-- Business rule:
--   Manager → can SELECT data from ALL branches
--   Non-manager (user, quality, purchase, accounts) → SELECT ONLY their branch
--
-- This migration:
--   1. Drops ALL existing SELECT policies on target tables (catches orphans)
--   2. Creates the correct branch-scoped SELECT policy
--   INSERT/UPDATE/DELETE policies are NOT touched.
--   Global/reference tables are NOT touched.

-- ============================================================
-- HELPER: drop ALL SELECT policies, then create branch-scoped one
-- ============================================================

DO $$
DECLARE
  t TEXT;
  rec RECORD;
  v_new_using TEXT;
BEGIN
  v_new_using := '(get_current_user_role() = ''manager'' OR branch_id = user_branch_id())';

  FOR t IN
    SELECT unnest(ARRAY[
      'production_entries',
      'production_orders',
      'quality_checks',
      'material_consumption',
      'finished_goods',
      'rejected_stock',
      'rework_orders',
      'approved_stock',
      'inventory',
      'raw_material_stock',
      'raw_material_receipts',
      'purchase_requests',
      'purchase_orders',
      'sales_entries',
      'activity_logs',
      'notifications',
      'customer_requirements',
      'customer_fulfillments',
      'manager_exceptions',
      'monthly_targets'
    ])
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) THEN
      -- Drop EVERY existing SELECT policy on this table (catches orphans)
      FOR rec IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = t
          AND cmd = 'SELECT'
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', rec.policyname, t);
        RAISE NOTICE 'Dropped old SELECT policy: % on %', rec.policyname, t;
      END LOOP;

      -- Create the single correct branch-scoped SELECT policy
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (%s)',
        t || '_select_auth', t, v_new_using
      );
      RAISE NOTICE 'Created branch-scoped SELECT policy for: %', t;
    ELSE
      RAISE NOTICE 'Table % does not exist — skipping', t;
    END IF;
  END LOOP;
END $$;

-- ============================================================
-- SPECIAL CASE: purchase_bills
-- Has role restriction + branch isolation
-- ============================================================

DO $$
DECLARE
  rec RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'purchase_bills'
  ) THEN
    -- Drop ALL existing SELECT policies
    FOR rec IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'purchase_bills'
        AND cmd = 'SELECT'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.purchase_bills', rec.policyname);
      RAISE NOTICE 'Dropped old SELECT policy: % on purchase_bills', rec.policyname;
    END LOOP;

    -- Create: role-restricted + branch-scoped
    CREATE POLICY "purchase_bills_select_accounts_manager_purchase" ON public.purchase_bills
      FOR SELECT TO authenticated
      USING (
        get_current_user_role() IN ('accounts', 'manager', 'purchase')
        AND (
          get_current_user_role() = 'manager'
          OR branch_id = user_branch_id()
        )
      );

    RAISE NOTICE 'Created role+branch SELECT policy for purchase_bills';
  END IF;
END $$;
