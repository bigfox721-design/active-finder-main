-- Phase 3: Purchase Request System
-- Auto-generate purchase requests from weekly targets

-- ──────────────────────────────────────
-- 1. purchase_requests table
-- ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.purchase_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  quantity INT NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL DEFAULT 'pcs',
  week_start DATE NOT NULL,
  week_end DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'purchased', 'received', 'cancelled')),
  priority TEXT DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  notes TEXT,
  requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  purchased_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_purchase_requests_status ON public.purchase_requests(status);
CREATE INDEX IF NOT EXISTS idx_purchase_requests_week ON public.purchase_requests(week_start, week_end);
CREATE INDEX IF NOT EXISTS idx_purchase_requests_branch ON public.purchase_requests(branch_id);
CREATE INDEX IF NOT EXISTS idx_purchase_requests_material ON public.purchase_requests(raw_material_id);

-- Auto-update updated_at trigger
DROP TRIGGER IF EXISTS trg_purchase_requests_updated_at ON public.purchase_requests;
CREATE TRIGGER trg_purchase_requests_updated_at
  BEFORE UPDATE ON public.purchase_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ──────────────────────────────────────
-- 2. RLS policies
-- ──────────────────────────────────────
ALTER TABLE public.purchase_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all purchase_requests" ON public.purchase_requests;
CREATE POLICY "auth all purchase_requests" ON public.purchase_requests
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ──────────────────────────────────────
-- 3. Function: Auto-generate purchase requests from weekly targets
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.generate_purchase_requests_from_weekly_targets(
  p_week_start DATE,
  p_week_end DATE
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_weekly_target RECORD;
  v_product RECORD;
  v_material JSONB;
  v_material_id UUID;
  v_required_qty NUMERIC;
  v_created_count INT := 0;
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();

  -- Loop through all weekly targets for the specified week
  FOR v_weekly_target IN
    SELECT wt.*, p.name as product_name, p.materials
    FROM public.weekly_targets wt
    JOIN public.products p ON wt.product_id = p.id
    WHERE wt.week_start = p_week_start
      AND wt.week_end = p_week_end
      AND wt.target_qty > 0
  LOOP
    -- Skip if no materials defined for this product
    IF v_weekly_target.materials IS NULL OR jsonb_array_length(v_weekly_target.materials) = 0 THEN
      CONTINUE;
    END IF;

    -- Loop through each material required for this product
    FOR v_material IN SELECT * FROM jsonb_array_elements(v_weekly_target.materials)
    LOOP
      -- Get material details
      v_material_id := (v_material->>'id')::UUID;
      v_required_qty := (v_material->>'quantity')::NUMERIC * v_weekly_target.target_qty;

      -- Check if there's already a pending request for this material+week
      IF NOT EXISTS (
        SELECT 1 FROM public.purchase_requests
        WHERE raw_material_id = v_material_id
          AND week_start = p_week_start
          AND week_end = p_week_end
          AND status IN ('pending', 'approved')
      ) THEN
        -- Create purchase request
        INSERT INTO public.purchase_requests (
          branch_id, raw_material_id, product_id,
          quantity, unit, week_start, week_end,
          status, priority, notes, requested_by
        ) VALUES (
          v_weekly_target.branch_id,
          v_material_id,
          v_weekly_target.product_id,
          CEIL(v_required_qty)::INT,
          (v_material->>'unit')::TEXT,
          p_week_start,
          p_week_end,
          'pending',
          'normal',
          'Auto-generated from weekly target for ' || v_weekly_target.product_name,
          v_user_id
        );

        v_created_count := v_created_count + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'requests_created', v_created_count,
    'week_start', p_week_start,
    'week_end', p_week_end
  );
END;
$$;

-- ──────────────────────────────────────
-- 4. Function: Approve purchase request
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.approve_purchase_request(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();

  -- Check if user is manager
  IF NOT EXISTS (
    SELECT 1 FROM public.users WHERE id = v_user_id AND role = 'manager'
  ) THEN
    RAISE EXCEPTION 'Only managers can approve purchase requests';
  END IF;

  UPDATE public.purchase_requests
  SET status = 'approved',
      approved_by = v_user_id,
      approved_at = NOW()
  WHERE id = p_request_id
    AND status = 'pending';

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id
  );
END;
$$;

-- ──────────────────────────────────────
-- 5. Function: Mark purchase request as purchased
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mark_purchased(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE public.purchase_requests
  SET status = 'purchased',
      purchased_at = NOW()
  WHERE id = p_request_id
    AND status = 'approved';

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id
  );
END;
$$;

-- ──────────────────────────────────────
-- 6. Function: Mark purchase request as received
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mark_received(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_request RECORD;
  v_inventory_id UUID;
  v_current_qty INT;
BEGIN
  -- Fetch the request
  SELECT * INTO v_request
  FROM public.purchase_requests
  WHERE id = p_request_id
    AND status = 'purchased'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found or not in purchased status';
  END IF;

  -- Update raw inventory
  SELECT id, quantity INTO v_inventory_id, v_current_qty
  FROM public.raw_inventory
  WHERE raw_material_id = v_request.raw_material_id
    AND branch_id = v_request.branch_id
  FOR UPDATE;

  IF v_inventory_id IS NULL THEN
    INSERT INTO public.raw_inventory (branch_id, raw_material_id, quantity)
    VALUES (v_request.branch_id, v_request.raw_material_id, v_request.quantity);
  ELSE
    UPDATE public.raw_inventory
    SET quantity = v_current_qty + v_request.quantity
    WHERE id = v_inventory_id;
  END IF;

  -- Update request status
  UPDATE public.purchase_requests
  SET status = 'received',
      received_at = NOW()
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'quantity_added', v_request.quantity
  );
END;
$$;
