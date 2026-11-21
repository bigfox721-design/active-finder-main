-- Production Updates: time-based intraday production records for Daily Overview.
-- production_entries remains one row per product per day (UNIQUE(product_id, entry_date))
-- and stays the target/manpower/evening-completed record. This table stores N
-- progress records per product/day, each with a wall-clock time and a delta quantity.

CREATE TABLE IF NOT EXISTS public.production_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  update_time TIME NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One record per time slot per product/day (prevents duplicate/conflicting entries)
CREATE UNIQUE INDEX IF NOT EXISTS idx_production_updates_unique
  ON public.production_updates(product_id, entry_date, update_time);
CREATE INDEX IF NOT EXISTS idx_production_updates_product_date
  ON public.production_updates(product_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_production_updates_branch_date
  ON public.production_updates(branch_id, entry_date);

ALTER TABLE public.production_updates ENABLE ROW LEVEL SECURITY;

-- SELECT: managers see all branches; everyone else only their assigned branch
DROP POLICY IF EXISTS "production_updates_select_auth" ON public.production_updates;
CREATE POLICY "production_updates_select_auth" ON public.production_updates
  FOR SELECT TO authenticated
  USING (get_current_user_role() = 'manager' OR branch_id = user_branch_id());

-- WRITE: manager-only (Production Updates are manager production-control records)
DROP POLICY IF EXISTS "production_updates_insert_manager" ON public.production_updates;
CREATE POLICY "production_updates_insert_manager" ON public.production_updates
  FOR INSERT TO authenticated
  WITH CHECK (get_current_user_role() = 'manager');

DROP POLICY IF EXISTS "production_updates_update_manager" ON public.production_updates;
CREATE POLICY "production_updates_update_manager" ON public.production_updates
  FOR UPDATE TO authenticated
  USING (get_current_user_role() = 'manager')
  WITH CHECK (get_current_user_role() = 'manager');

DROP POLICY IF EXISTS "production_updates_delete_manager" ON public.production_updates;
CREATE POLICY "production_updates_delete_manager" ON public.production_updates
  FOR DELETE TO authenticated
  USING (get_current_user_role() = 'manager');
