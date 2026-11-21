-- Phase 1: Weekly Targets System
-- Auto-calculate weekly targets from monthly targets

-- ──────────────────────────────────────
-- 1. weekly_targets table
-- ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.weekly_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE CASCADE,
  year INT NOT NULL,
  month INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  week_number INT NOT NULL CHECK (week_number BETWEEN 1 AND 53),
  week_start DATE NOT NULL,
  week_end DATE NOT NULL,
  target_qty INT NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Unique index: one target per product per week
CREATE UNIQUE INDEX IF NOT EXISTS uq_weekly_targets_scope
  ON public.weekly_targets (
    COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    product_id,
    COALESCE(sub_product_id, '00000000-0000-0000-0000-000000000000'::uuid),
    year,
    week_number
  );

-- Indexes
CREATE INDEX IF NOT EXISTS idx_weekly_targets_year_week ON public.weekly_targets(year, week_number);
CREATE INDEX IF NOT EXISTS idx_weekly_targets_product ON public.weekly_targets(product_id);
CREATE INDEX IF NOT EXISTS idx_weekly_targets_branch ON public.weekly_targets(branch_id);

-- Auto-update updated_at trigger
DROP TRIGGER IF EXISTS trg_weekly_targets_updated_at ON public.weekly_targets;
CREATE TRIGGER trg_weekly_targets_updated_at
  BEFORE UPDATE ON public.weekly_targets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ──────────────────────────────────────
-- 2. RLS policies
-- ──────────────────────────────────────
ALTER TABLE public.weekly_targets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all weekly_targets" ON public.weekly_targets;
CREATE POLICY "auth all weekly_targets" ON public.weekly_targets
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon read weekly_targets" ON public.weekly_targets;
CREATE POLICY "anon read weekly_targets" ON public.weekly_targets
  FOR SELECT TO anon USING (true);

-- ──────────────────────────────────────
-- 3. Function: Auto-calculate weekly targets from monthly target
-- Distributes monthly target evenly across weeks in that month
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.calculate_weekly_targets_from_monthly(
  p_monthly_target_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_monthly RECORD;
  v_month_start DATE;
  v_month_end DATE;
  v_week_start DATE;
  v_week_end DATE;
  v_week_number INT;
  v_year INT;
  v_month INT;
  v_days_in_month INT;
  v_weeks_in_month INT;
  v_target_per_week INT;
  v_remaining INT;
  v_created_count INT := 0;
BEGIN
  -- Fetch the monthly target
  SELECT * INTO v_monthly
  FROM public.monthly_targets
  WHERE id = p_monthly_target_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Monthly target not found: %', p_monthly_target_id;
  END IF;

  v_year := v_monthly.year;
  v_month := v_monthly.month;
  v_month_start := make_date(v_year, v_month, 1);
  v_month_end := (v_month_start + INTERVAL '1 month - 1 day')::DATE;
  v_days_in_month := EXTRACT(DAY FROM v_month_end)::INT;

  -- Calculate how many weeks overlap this month
  -- We use ISO weeks: find first Monday on or before month start
  v_week_start := v_month_start - (((EXTRACT(DOW FROM v_month_start)::INT + 6) % 7)::INT || ' days')::INTERVAL;
  IF v_week_start < v_month_start - INTERVAL '7 days' THEN
    v_week_start := v_week_start + INTERVAL '7 days';
  END IF;

  -- Base weekly target (integer division)
  v_target_per_week := v_monthly.target_qty / GREATEST(1, (v_days_in_month / 7));
  v_remaining := v_monthly.target_qty;
  v_created_count := 0;

  -- Iterate through weeks that overlap this month
  v_week_start := (v_month_start - (((EXTRACT(DOW FROM v_month_start)::INT + 6) % 7)::INT || ' days')::INTERVAL)::DATE;

  WHILE v_week_start <= v_month_end LOOP
    v_week_end := (v_week_start + INTERVAL '6 days')::DATE;
    v_week_number := EXTRACT(WEEK FROM v_week_start)::INT;

    -- Only create target if this week overlaps the month
    IF v_week_end >= v_month_start AND v_week_start <= v_month_end THEN
      -- For the last week, give remaining target
      IF v_week_end >= v_month_end THEN
        v_target_per_week := v_remaining;
      END IF;

      -- Upsert weekly target
      INSERT INTO public.weekly_targets (
        branch_id, product_id, sub_product_id,
        year, week_number, week_start, week_end,
        target_qty, created_by
      ) VALUES (
        v_monthly.branch_id, v_monthly.product_id, v_monthly.sub_product_id,
        v_year, v_week_number, v_week_start, v_week_end,
        v_target_per_week, v_monthly.created_by
      )
      ON CONFLICT (
        COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
        product_id,
        COALESCE(sub_product_id, '00000000-0000-0000-0000-000000000000'::uuid),
        year, week_number
      )
      DO UPDATE SET
        target_qty = EXCLUDED.target_qty,
        week_start = EXCLUDED.week_start,
        week_end = EXCLUDED.week_end;

      v_remaining := v_remaining - v_target_per_week;
      v_created_count := v_created_count + 1;
    END IF;

    v_week_start := v_week_start + INTERVAL '7 days';
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'weeks_created', v_created_count,
    'monthly_target', v_monthly.target_qty
  );
END;
$$;

-- ──────────────────────────────────────
-- 4. Function: Batch calculate all weekly targets for a month
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.calculate_all_weekly_targets(
  p_year INT,
  p_month INT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_monthly RECORD;
  v_result JSONB;
  v_total_weeks INT := 0;
BEGIN
  FOR v_monthly IN
    SELECT id FROM public.monthly_targets
    WHERE year = p_year AND month = p_month
  LOOP
    v_result := public.calculate_weekly_targets_from_monthly(v_monthly.id);
    v_total_weeks := v_total_weeks + (v_result->>'weeks_created')::INT;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'total_weeks_created', v_total_weeks
  );
END;
$$;

-- ──────────────────────────────────────
-- 5. Function: Get daily target from weekly target
-- Distributes weekly target evenly across working days (Mon-Sat)
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_daily_target(
  p_product_id UUID,
  p_date DATE
)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
  v_weekly_target RECORD;
  v_day_of_week INT;
  v_working_days_in_week INT;
  v_target_per_day INT;
BEGIN
  -- Find the weekly target for this date's week
  SELECT * INTO v_weekly_target
  FROM public.weekly_targets
  WHERE product_id = p_product_id
    AND p_date >= week_start
    AND p_date <= week_end
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Calculate working days in that week (Mon-Sat = 6 days)
  v_day_of_week := EXTRACT(DOW FROM v_weekly_target.week_start)::INT; -- 0=Sun
  v_working_days_in_week := 6; -- Mon-Sat

  v_target_per_day := v_weekly_target.target_qty / GREATEST(1, v_working_days_in_week);

  RETURN v_target_per_day;
END;
$$;
