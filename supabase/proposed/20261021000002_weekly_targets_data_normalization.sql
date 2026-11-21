-- ============================================================================
-- PROPOSED — weekly_targets data normalization — REQUIRES APPROVAL BEFORE USE
-- ============================================================================
-- This file is deliberately NOT in supabase/migrations/ so that no local
-- reset, `supabase migration up`, `supabase db push` or production deploy can
-- ever apply it accidentally. It changes existing stored week values, which
-- the approved task explicitly gates behind your approval.
--
-- Canonical representation (agreed in Option 1, Part C):
--   * week_number = ISO week of week_start (EXTRACT(WEEK FROM week_start)),
--     matching getWeekNumber() in both web pages and the original
--     "We use ISO weeks" contract of calculate_weekly_targets_from_monthly.
--   * product_id  = PARENT product for sub-product rows (monthly_targets and
--     calculate_weekly_targets_from_monthly convention; matches the standalone
--     weekly page). Only MonthlyTarget.tsx's old insert used the sub id.
--   * year        = left untouched (per-page year semantics, e.g. the January
--     page of 2027 owns cell (2027, 1, 53) for the Jan 1-3 spillover segment).
--   * month       = left untouched (already written by every existing writer).
--
-- Known scope: legacy rows written by MonthlyTarget.tsx before Option 1 store
-- a month-local sequential week number (1..5). Rows written by the standalone
-- page / SQL function before 20260804000001 are already ISO. The UPDATE below
-- rewrites month-local numbers to ISO and is idempotent for already-ISO rows.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- STEP 0 — PRE-FLIGHT DETECTION (run first; MUST return 0 rows)
-- Simulates the full normalization and reports any key that would end up with
-- more than one row (renumber collisions, sub/product-convention collisions,
-- or pre-existing duplicates). If this returns anything, STOP: which row wins
-- is a business decision and needs a separate instruction.
-- ---------------------------------------------------------------------------
SELECT
  COALESCE(w.branch_id, '00000000-0000-0000-0000-000000000000'::uuid) AS scope_branch,
  COALESCE(sp.product_id, w.product_id)                                AS final_product,
  COALESCE(w.sub_product_id, '00000000-0000-0000-0000-000000000000'::uuid) AS final_sub,
  w.year,
  w.month,
  EXTRACT(WEEK FROM w.week_start)::INT                                 AS final_week,
  COUNT(*)                                                             AS rows_colliding,
  array_agg(w.id)                                                      AS ids
FROM public.weekly_targets w
LEFT JOIN public.sub_products sp ON sp.id = w.sub_product_id
GROUP BY 1, 2, 3, 4, 5, 6
HAVING COUNT(*) > 1
ORDER BY 4, 5, 6;

-- Optional visibility of the rows that would actually change:
-- SELECT id, branch_id, product_id, sub_product_id, year, month, week_number,
--        EXTRACT(WEEK FROM week_start)::INT AS new_week, week_start, week_end
--   FROM public.weekly_targets
--  WHERE week_number IS DISTINCT FROM EXTRACT(WEEK FROM week_start)::INT
--     OR (sub_product_id IS NOT NULL
--         AND product_id IS DISTINCT FROM
--             (SELECT product_id FROM public.sub_products WHERE id = sub_product_id));

-- ---------------------------------------------------------------------------
-- STEP 1 + 2 — NORMALIZATION (single transaction; apply only after STEP 0
-- returns 0 rows and only with explicit approval)
-- ---------------------------------------------------------------------------
BEGIN;

-- Step 1: week_number := ISO week of week_start (idempotent for ISO rows)
UPDATE public.weekly_targets w
   SET week_number = EXTRACT(WEEK FROM w.week_start)::INT
 WHERE w.week_number IS DISTINCT FROM EXTRACT(WEEK FROM w.week_start)::INT;

-- Step 2: sub-product rows key on the parent product (monthly_targets convention)
UPDATE public.weekly_targets w
   SET product_id = sp.product_id
  FROM public.sub_products sp
 WHERE sp.id = w.sub_product_id
   AND w.product_id IS DISTINCT FROM sp.product_id;

-- Post-check: row count must be unchanged (no rows lost)
-- SELECT COUNT(*) FROM public.weekly_targets;

COMMIT;
