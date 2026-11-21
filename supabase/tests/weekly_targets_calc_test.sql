-- ============================================================================
-- pgTAP regression tests: Weekly targets — monthly-to-weekly calculation
-- Run with:  npx supabase test db   (from the project root; requires local stack)
-- Verifies migration 20261021000001_weekly_targets_calc_fix.sql
--   * both function signatures are unchanged
--   * every generated row carries the required month (NOT NULL column)
--   * week_number is the ISO week of week_start (canonical representation)
--   * the distribution still sums to the monthly target (business rule kept)
--   * re-running a calculation never duplicates rows: ON CONFLICT matches the
--     expression-based uq_weekly_targets_scope including the month column
--   * duplicate direct inserts are rejected (23505), month-less ones (23502)
--   * branch isolation: every weekly row inherits its source monthly row's
--     branch, including across a two-branch batch calculation
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = extensions, public, pg_temp;

BEGIN;
SELECT plan(18);

-- ---------------------------------------------------------------------------
-- Fixtures (transaction is rolled back; fixed ids keep the run re-runnable)
-- ---------------------------------------------------------------------------
INSERT INTO public.branches (id, name) VALUES
  ('77000000-0000-0000-0000-000000000001', 'Weekly Calc Branch A'),
  ('77000000-0000-0000-0000-000000000002', 'Weekly Calc Branch B')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.products (id, branch_id, name) VALUES
  ('77000000-0000-0000-0000-000000000011', '77000000-0000-0000-0000-000000000001', 'Weekly Calc Product A'),
  ('77000000-0000-0000-0000-000000000012', '77000000-0000-0000-0000-000000000002', 'Weekly Calc Product B')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sub_products (id, product_id, name) VALUES
  ('77000000-0000-0000-0000-000000000021', '77000000-0000-0000-0000-000000000011', 'Weekly Calc Sub A')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.monthly_targets (id, branch_id, product_id, sub_product_id, year, month, target_qty) VALUES
  ('77000000-0000-0000-0000-000000000031', '77000000-0000-0000-0000-000000000001', '77000000-0000-0000-0000-000000000011', NULL, 2026, 3, 100),
  ('77000000-0000-0000-0000-000000000032', '77000000-0000-0000-0000-000000000001', '77000000-0000-0000-0000-000000000011', '77000000-0000-0000-0000-000000000021', 2026, 3, 30),
  ('77000000-0000-0000-0000-000000000033', '77000000-0000-0000-0000-000000000002', '77000000-0000-0000-0000-000000000012', NULL, 2026, 3, 40)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1-2. Signatures intact
-- ---------------------------------------------------------------------------
SELECT ok(
  to_regprocedure('public.calculate_weekly_targets_from_monthly(uuid)') IS NOT NULL,
  'calculate_weekly_targets_from_monthly(uuid) exists with its original signature');
SELECT ok(
  to_regprocedure('public.calculate_all_weekly_targets(integer,integer)') IS NOT NULL,
  'calculate_all_weekly_targets(integer,integer) exists with its original signature');

-- ---------------------------------------------------------------------------
-- 3-7. Single-row calculation: month present, ISO weeks, exact distribution
-- ---------------------------------------------------------------------------
SELECT is(
  public.calculate_weekly_targets_from_monthly('77000000-0000-0000-0000-000000000031') ->> 'success',
  'true',
  'single-row calculation returns success');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL),
  6,
  'March 2026 generates six weekly rows');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL
      AND month = 3),
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL),
  'every generated row carries the required month = 3');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL
      AND week_number IS DISTINCT FROM EXTRACT(WEEK FROM week_start)::int),
  0,
  'week_number equals the ISO week of week_start');

SELECT is(
  (SELECT COALESCE(sum(target_qty), 0)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL),
  100,
  'weekly rows sum to the monthly target (distribution preserved)');

-- ---------------------------------------------------------------------------
-- 8-11. Re-run / duplicate handling through the real ON CONFLICT path
-- ---------------------------------------------------------------------------
SELECT is(
  public.calculate_weekly_targets_from_monthly('77000000-0000-0000-0000-000000000031') ->> 'success',
  'true',
  're-running the calculation succeeds');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL),
  6,
  're-running the calculation creates no duplicate rows');

SELECT throws_ok(
  $sql$INSERT INTO public.weekly_targets (branch_id, product_id, sub_product_id, year, month, week_number, week_start, week_end, target_qty)
       VALUES ('77000000-0000-0000-0000-000000000001', '77000000-0000-0000-0000-000000000011', NULL, 2026, 3, 10, '2026-03-02', '2026-03-08', 5)$sql$,
  '23505',
  NULL,
  'duplicate (branch, product, sub, year, month, week) insert is rejected by uq_weekly_targets_scope');

SELECT throws_ok(
  $sql$INSERT INTO public.weekly_targets (branch_id, product_id, sub_product_id, year, week_number, week_start, week_end, target_qty)
       VALUES ('77000000-0000-0000-0000-000000000001', '77000000-0000-0000-0000-000000000011', NULL, 2026, 12, '2026-03-23', '2026-03-29', 5)$sql$,
  '23502',
  NULL,
  'month is required on every weekly target');

-- ---------------------------------------------------------------------------
-- 12-14. Sub-product target keys on the parent product (monthly_targets and
-- standalone-page convention)
-- ---------------------------------------------------------------------------
SELECT is(
  public.calculate_weekly_targets_from_monthly('77000000-0000-0000-0000-000000000032') ->> 'success',
  'true',
  'sub-product calculation returns success');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE sub_product_id = '77000000-0000-0000-0000-000000000021'
      AND product_id = '77000000-0000-0000-0000-000000000011'),
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE sub_product_id = '77000000-0000-0000-0000-000000000021'),
  'sub-product weekly rows key on the parent product');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND sub_product_id = '77000000-0000-0000-0000-000000000021'),
  6,
  'sub-product monthly target generates six weekly rows');

-- ---------------------------------------------------------------------------
-- 15-18. Batch calculation over two branches: correct branch inheritance,
-- no cross-branch leakage, branch-A values untouched by the re-run
-- ---------------------------------------------------------------------------
SELECT is(
  public.calculate_all_weekly_targets(2026, 3) ->> 'success',
  'true',
  'batch calculation returns success');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000002'
      AND product_id = '77000000-0000-0000-0000-000000000012'),
  6,
  'batch calculation creates branch-B rows under branch B');

SELECT is(
  (SELECT count(*)::int FROM public.weekly_targets
    WHERE product_id = '77000000-0000-0000-0000-000000000012'
      AND branch_id IS DISTINCT FROM '77000000-0000-0000-0000-000000000002'),
  0,
  'no branch-B weekly row carries another branch');

SELECT is(
  (SELECT COALESCE(sum(target_qty), 0)::int FROM public.weekly_targets
    WHERE branch_id = '77000000-0000-0000-0000-000000000001'
      AND product_id = '77000000-0000-0000-0000-000000000011'
      AND sub_product_id IS NULL),
  100,
  'batch re-run keeps the branch-A distribution intact');

-- ---------------------------------------------------------------------------
-- Finish
-- ---------------------------------------------------------------------------
SELECT * FROM finish();
ROLLBACK;
