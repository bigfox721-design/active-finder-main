-- Add rejection photo column to quality_checks
ALTER TABLE public.quality_checks ADD COLUMN IF NOT EXISTS photo_rejection JSONB DEFAULT '[]'::jsonb;
