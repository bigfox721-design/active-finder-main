-- Add month column to weekly_targets for querying by month
ALTER TABLE public.weekly_targets ADD COLUMN IF NOT EXISTS month INT CHECK (month BETWEEN 1 AND 12);

-- Update existing rows to populate month from week_start
UPDATE public.weekly_targets SET month = EXTRACT(MONTH FROM week_start)::INT WHERE month IS NULL;

-- Make month NOT NULL after populating
ALTER TABLE public.weekly_targets ALTER COLUMN month SET NOT NULL;

-- Update unique index to include month
DROP INDEX IF EXISTS uq_weekly_targets_scope;
CREATE UNIQUE INDEX uq_weekly_targets_scope
  ON public.weekly_targets (
    COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),
    product_id,
    COALESCE(sub_product_id, '00000000-0000-0000-0000-000000000000'::uuid),
    year,
    month,
    week_number
  );
