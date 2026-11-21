-- Add photo columns to quality_checks (JSON arrays)
ALTER TABLE public.quality_checks ADD COLUMN IF NOT EXISTS photo_before JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.quality_checks ADD COLUMN IF NOT EXISTS photo_after JSONB DEFAULT '[]'::jsonb;

-- Create storage bucket for QC photos
INSERT INTO storage.buckets (id, name, public)
VALUES ('qc-photos', 'qc-photos', true)
ON CONFLICT (id) DO NOTHING;

-- Allow authenticated users to upload (drop first if exists)
DROP POLICY IF EXISTS "Allow authenticated upload" ON storage.objects;
CREATE POLICY "Allow authenticated upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'qc-photos');

-- Allow public read (drop first if exists)
DROP POLICY IF EXISTS "Allow public read" ON storage.objects;
CREATE POLICY "Allow public read" ON storage.objects
  FOR SELECT TO public
  USING (bucket_id = 'qc-photos');
