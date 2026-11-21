-- Weekly targets: repair the monthly-to-weekly calculation (Option 1, Part B)
--
-- Why this migration exists:
--   1. 20260804000001 added weekly_targets.month (NOT NULL, no default) and
--      folded month into uq_weekly_targets_scope, but the INSERT inside
--      calculate_weekly_targets_from_monthly was never updated -> every call
--      now fails with SQLSTATE 23502 (null value in column "month").
--   2. The same migration changed the unique index, so the function's
--      ON CONFLICT list (the pre-month expression list) no longer matches any
--      index -> SQLSTATE 42P10 at plan time.
--
-- What changes: only the INSERT statement (adds the month column) and the
-- conflict target (rebuilt to match uq_weekly_targets_scope exactly:
-- expression-based branch/sub-product COALESCEs + year + month + week_number).
-- The signature, distribution arithmetic, week loop, remainder handling,
-- SECURITY INVOKER model, grants and JSONB return shape are unchanged.
--
-- calculate_all_weekly_targets(p_year, p_month) was verified against its
-- definition in 20260803000000: its signature, body and contract are correct;
-- its only defect was the single-row function it delegates to, so it is
-- intentionally NOT restated here.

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
        year, month, week_number, week_start, week_end,
        target_qty, created_by
      ) VALUES (
        v_monthly.branch_id, v_monthly.product_id, v_monthly.sub_product_id,
        v_year, v_month, v_week_number, v_week_start, v_week_end,
        v_target_per_week, v_monthly.created_by
      )
      ON CONFLICT (
        (COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)),
        product_id,
        (COALESCE(sub_product_id, '00000000-0000-0000-0000-000000000000'::uuid)),
        year, month, week_number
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
