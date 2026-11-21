-- Create product_materials table to link products with raw materials
CREATE TABLE IF NOT EXISTS public.product_materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  quantity NUMERIC NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(product_id, raw_material_id)
);

-- RLS policies
ALTER TABLE public.product_materials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all product_materials" ON public.product_materials;
CREATE POLICY "auth all product_materials" ON public.product_materials
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon read product_materials" ON public.product_materials;
CREATE POLICY "anon read product_materials" ON public.product_materials
  FOR SELECT TO anon USING (true);
