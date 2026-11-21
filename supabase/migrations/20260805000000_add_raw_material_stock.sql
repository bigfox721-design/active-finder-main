-- Create raw_material_stock table for tracking raw material inventory
CREATE TABLE IF NOT EXISTS public.raw_material_stock (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  quantity NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(raw_material_id, branch_id)
);

-- Auto-update updated_at trigger
DROP TRIGGER IF EXISTS trg_raw_material_stock_updated_at ON public.raw_material_stock;
CREATE TRIGGER trg_raw_material_stock_updated_at
  BEFORE UPDATE ON public.raw_material_stock
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- RLS policies
ALTER TABLE public.raw_material_stock ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all raw_material_stock" ON public.raw_material_stock;
CREATE POLICY "auth all raw_material_stock" ON public.raw_material_stock
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon read raw_material_stock" ON public.raw_material_stock;
CREATE POLICY "anon read raw_material_stock" ON public.raw_material_stock
  FOR SELECT TO anon USING (true);

-- Function to add or update raw material stock
CREATE OR REPLACE FUNCTION public.upsert_raw_material_stock(
  p_raw_material_id UUID,
  p_branch_id UUID,
  p_quantity NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_existing RECORD;
BEGIN
  SELECT id, quantity INTO v_existing
  FROM public.raw_material_stock
  WHERE raw_material_id = p_raw_material_id AND branch_id = p_branch_id;

  IF FOUND THEN
    UPDATE public.raw_material_stock
    SET quantity = p_quantity
    WHERE id = v_existing.id;
    RETURN jsonb_build_object('success', true, 'action', 'updated');
  ELSE
    INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
    VALUES (p_raw_material_id, p_branch_id, p_quantity);
    RETURN jsonb_build_object('success', true, 'action', 'inserted');
  END IF;
END;
$$;

-- Function to add stock when raw material is received
CREATE OR REPLACE FUNCTION public.add_raw_material_stock(
  p_raw_material_id UUID,
  p_branch_id UUID,
  p_quantity NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO public.raw_material_stock (raw_material_id, branch_id, quantity)
  VALUES (p_raw_material_id, p_branch_id, p_quantity)
  ON CONFLICT (raw_material_id, branch_id)
  DO UPDATE SET quantity = public.raw_material_stock.quantity + EXCLUDED.quantity;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- Function to deduct raw material stock (on production or transfer)
CREATE OR REPLACE FUNCTION public.deduct_raw_material_stock(
  p_raw_material_id UUID,
  p_branch_id UUID,
  p_quantity NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_current NUMERIC;
BEGIN
  SELECT quantity INTO v_current
  FROM public.raw_material_stock
  WHERE raw_material_id = p_raw_material_id AND branch_id = p_branch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Raw material stock not found';
  END IF;

  IF v_current < p_quantity THEN
    RAISE EXCEPTION 'Insufficient stock. Available: %, Required: %', v_current, p_quantity;
  END IF;

  UPDATE public.raw_material_stock
  SET quantity = quantity - p_quantity
  WHERE raw_material_id = p_raw_material_id AND branch_id = p_branch_id;

  RETURN jsonb_build_object('success', true, 'remaining', v_current - p_quantity);
END;
$$;
