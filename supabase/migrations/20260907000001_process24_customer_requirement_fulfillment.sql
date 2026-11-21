-- Process 24: Customer Requirement to Order Fulfillment
-- Tracks customer demand, calculates production needs, manages fulfillment with batch traceability

-- ============================================================
-- 1. customers table
-- ============================================================
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  gst_number TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customers_branch ON public.customers(branch_id);
CREATE INDEX IF NOT EXISTS idx_customers_name ON public.customers(name);

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all customers" ON public.customers;
CREATE POLICY "auth all customers"
  ON public.customers FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE OR REPLACE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================
-- 2. customer_requirements table
-- ============================================================
CREATE TABLE IF NOT EXISTS public.customer_requirements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sub_product_id UUID REFERENCES public.sub_products(id) ON DELETE SET NULL,
  required_qty INT NOT NULL CHECK (required_qty > 0),
  requirement_month INT NOT NULL CHECK (requirement_month >= 1 AND requirement_month <= 12),
  requirement_year INT NOT NULL CHECK (requirement_year >= 2020 AND requirement_year <= 2100),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partially_fulfilled', 'fulfilled', 'cancelled')),
  fulfilled_qty INT NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0),
  remaining_qty INT NOT NULL DEFAULT 0 CHECK (remaining_qty >= 0),
  production_required INT NOT NULL DEFAULT 0 CHECK (production_required >= 0),
  approved_stock_snapshot INT NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_requirements_branch ON public.customer_requirements(branch_id);
CREATE INDEX IF NOT EXISTS idx_customer_requirements_customer ON public.customer_requirements(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_requirements_product ON public.customer_requirements(product_id);
CREATE INDEX IF NOT EXISTS idx_customer_requirements_status ON public.customer_requirements(status);
CREATE INDEX IF NOT EXISTS idx_customer_requirements_month ON public.customer_requirements(requirement_year, requirement_month);

ALTER TABLE public.customer_requirements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all customer_requirements" ON public.customer_requirements;
CREATE POLICY "auth all customer_requirements"
  ON public.customer_requirements FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE OR REPLACE TRIGGER trg_customer_requirements_updated_at
  BEFORE UPDATE ON public.customer_requirements
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================
-- 3. customer_fulfillments table
-- ============================================================
CREATE TABLE IF NOT EXISTS public.customer_fulfillments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  requirement_id UUID NOT NULL REFERENCES public.customer_requirements(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  fulfilled_qty INT NOT NULL CHECK (fulfilled_qty > 0),
  batch_number TEXT,
  finished_goods_id UUID REFERENCES public.finished_goods(id) ON DELETE SET NULL,
  sale_id UUID REFERENCES public.sales_entries(id) ON DELETE SET NULL,
  invoice_number TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled')),
  fulfilled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  fulfilled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cf_branch ON public.customer_fulfillments(branch_id);
CREATE INDEX IF NOT EXISTS idx_cf_requirement ON public.customer_fulfillments(requirement_id);
CREATE INDEX IF NOT EXISTS idx_cf_customer ON public.customer_fulfillments(customer_id);
CREATE INDEX IF NOT EXISTS idx_cf_product ON public.customer_fulfillments(product_id);
CREATE INDEX IF NOT EXISTS idx_cf_status ON public.customer_fulfillments(status);
CREATE INDEX IF NOT EXISTS idx_cf_sale ON public.customer_fulfillments(sale_id);

ALTER TABLE public.customer_fulfillments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auth all customer_fulfillments" ON public.customer_fulfillments;
CREATE POLICY "auth all customer_fulfillments"
  ON public.customer_fulfillments FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE OR REPLACE TRIGGER trg_cf_updated_at
  BEFORE UPDATE ON public.customer_fulfillments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================
-- 4. Trigger: Cancel fulfillment when invoice is cancelled
-- ============================================================
CREATE OR REPLACE FUNCTION public.cancel_fulfillment_on_invoice_cancel()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' THEN
    UPDATE public.customer_fulfillments
    SET status = 'cancelled', updated_at = NOW()
    WHERE sale_id = NEW.id AND status IN ('pending', 'confirmed');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cancel_fulfillment_on_invoice_cancel ON public.sales_entries;
CREATE TRIGGER trg_cancel_fulfillment_on_invoice_cancel
  AFTER UPDATE OF status ON public.sales_entries
  FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION public.cancel_fulfillment_on_invoice_cancel();

-- ============================================================
-- 5. RPC: Create customer requirement
-- ============================================================
CREATE OR REPLACE FUNCTION public.create_customer_requirement(
  p_customer_id UUID,
  p_product_id UUID,
  p_required_qty INT,
  p_requirement_month INT,
  p_requirement_year INT,
  p_sub_product_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch_id UUID;
  v_approved_stock INT;
  v_production_required INT;
  v_requirement_id UUID;
  v_product_name TEXT;
  v_customer_name TEXT;
BEGIN
  SELECT branch_id INTO v_branch_id FROM public.customers WHERE id = p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer not found'; END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = p_product_id;
  SELECT name INTO v_customer_name FROM public.customers WHERE id = p_customer_id;

  SELECT COALESCE(SUM(quantity), 0) INTO v_approved_stock
  FROM public.approved_stock
  WHERE product_id = p_product_id AND branch_id = v_branch_id;

  v_production_required := GREATEST(0, p_required_qty - v_approved_stock);

  INSERT INTO public.customer_requirements (
    branch_id, customer_id, product_id, sub_product_id,
    required_qty, requirement_month, requirement_year,
    status, fulfilled_qty, remaining_qty,
    production_required, approved_stock_snapshot, created_by
  ) VALUES (
    v_branch_id, p_customer_id, p_product_id, p_sub_product_id,
    p_required_qty, p_requirement_month, p_requirement_year,
    'pending', 0, p_required_qty,
    v_production_required, v_approved_stock, auth.uid()
  ) RETURNING id INTO v_requirement_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_branch_id, auth.uid(), 'CUSTOMER_REQUIREMENT_CREATED',
    'Customer requirement created: ' || v_customer_name || ' - ' || v_product_name || ' x ' || p_required_qty,
    v_requirement_id);

  INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
  VALUES (v_branch_id, 'customer_requirement_created', 'Customer Requirement Created',
    v_customer_name || ' requires ' || p_required_qty || ' units of ' || v_product_name,
    v_requirement_id, 'manager');

  IF v_production_required > 0 THEN
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES (v_branch_id, 'production_required', 'Production Required',
      v_customer_name || ' needs ' || v_production_required || ' units of ' || v_product_name || ' to be produced',
      v_requirement_id, 'user');
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'requirement_id', v_requirement_id,
    'customer_name', v_customer_name, 'product_name', v_product_name,
    'required_qty', p_required_qty, 'approved_stock', v_approved_stock,
    'production_required', v_production_required
  );
END;
$$;

-- ============================================================
-- 6. RPC: Update customer requirement
-- ============================================================
CREATE OR REPLACE FUNCTION public.update_customer_requirement(
  p_requirement_id UUID,
  p_required_qty INT,
  p_requirement_month INT,
  p_requirement_year INT,
  p_product_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old RECORD;
  v_product_id UUID;
  v_approved_stock INT;
  v_production_required INT;
BEGIN
  SELECT * INTO v_old FROM public.customer_requirements WHERE id = p_requirement_id
    AND status IN ('pending', 'partially_fulfilled') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found or not in editable status'; END IF;

  v_product_id := COALESCE(p_product_id, v_old.product_id);

  SELECT COALESCE(SUM(quantity), 0) INTO v_approved_stock
  FROM public.approved_stock
  WHERE product_id = v_product_id AND branch_id = v_old.branch_id;

  v_production_required := GREATEST(0, p_required_qty - v_approved_stock);

  UPDATE public.customer_requirements
  SET product_id = v_product_id,
      required_qty = p_required_qty,
      requirement_month = p_requirement_month,
      requirement_year = p_requirement_year,
      production_required = v_production_required,
      approved_stock_snapshot = v_approved_stock,
      remaining_qty = GREATEST(0, p_required_qty - v_old.fulfilled_qty)
  WHERE id = p_requirement_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_old.branch_id, auth.uid(), 'CUSTOMER_REQUIREMENT_UPDATED',
    'Requirement updated: qty=' || p_required_qty, p_requirement_id);

  RETURN jsonb_build_object('success', true, 'requirement_id', p_requirement_id,
    'production_required', v_production_required);
END;
$$;

-- ============================================================
-- 7. RPC: Cancel customer requirement
-- ============================================================
CREATE OR REPLACE FUNCTION public.cancel_customer_requirement(
  p_requirement_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old RECORD;
BEGIN
  SELECT * INTO v_old FROM public.customer_requirements WHERE id = p_requirement_id
    AND status NOT IN ('fulfilled', 'cancelled') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found or already fulfilled/cancelled'; END IF;

  UPDATE public.customer_requirements SET status = 'cancelled', updated_at = NOW() WHERE id = p_requirement_id;
  UPDATE public.customer_fulfillments SET status = 'cancelled', updated_at = NOW()
    WHERE requirement_id = p_requirement_id AND status IN ('pending', 'confirmed');

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_old.branch_id, auth.uid(), 'CUSTOMER_REQUIREMENT_CANCELLED', 'Requirement cancelled', p_requirement_id);

  RETURN jsonb_build_object('success', true, 'requirement_id', p_requirement_id);
END;
$$;

-- ============================================================
-- 8. RPC: Create customer fulfillment
-- ============================================================
CREATE OR REPLACE FUNCTION public.create_customer_fulfillment(
  p_requirement_id UUID,
  p_fulfilled_qty INT,
  p_batch_number TEXT DEFAULT NULL,
  p_finished_goods_id UUID DEFAULT NULL,
  p_sale_id UUID DEFAULT NULL,
  p_invoice_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req RECORD;
  v_available_stock INT;
  v_max_fulfillment INT;
  v_fulfillment_id UUID;
  v_customer_name TEXT;
  v_product_name TEXT;
BEGIN
  SELECT * INTO v_req FROM public.customer_requirements WHERE id = p_requirement_id
    AND status IN ('pending', 'partially_fulfilled') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found or not in a fulfillable status'; END IF;

  IF p_fulfilled_qty <= 0 THEN RAISE EXCEPTION 'Fulfilled quantity must be > 0'; END IF;

  SELECT COALESCE(SUM(quantity), 0) INTO v_available_stock
  FROM public.approved_stock
  WHERE product_id = v_req.product_id AND branch_id = v_req.branch_id;

  v_max_fulfillment := LEAST(v_available_stock, v_req.remaining_qty);

  IF p_fulfilled_qty > v_max_fulfillment THEN
    RAISE EXCEPTION 'Cannot fulfill % units. Max available: % (approved: %, remaining: %)',
      p_fulfilled_qty, v_max_fulfillment, v_available_stock, v_req.remaining_qty;
  END IF;

  IF p_sale_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.customer_fulfillments WHERE sale_id = p_sale_id AND status != 'cancelled') THEN
      RAISE EXCEPTION 'Fulfillment already exists for this invoice';
    END IF;
  END IF;

  SELECT name INTO v_customer_name FROM public.customers WHERE id = v_req.customer_id;
  SELECT name INTO v_product_name FROM public.products WHERE id = v_req.product_id;

  INSERT INTO public.customer_fulfillments (
    branch_id, requirement_id, customer_id, product_id,
    fulfilled_qty, batch_number, finished_goods_id,
    sale_id, invoice_number, status, fulfilled_by, fulfilled_at
  ) VALUES (
    v_req.branch_id, p_requirement_id, v_req.customer_id, v_req.product_id,
    p_fulfilled_qty, p_batch_number, p_finished_goods_id,
    p_sale_id, p_invoice_number, 'pending', auth.uid(), NOW()
  ) RETURNING id INTO v_fulfillment_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_req.branch_id, auth.uid(), 'FULFILLMENT_CREATED',
    'Fulfillment created: ' || v_customer_name || ' - ' || v_product_name || ' x ' || p_fulfilled_qty,
    v_fulfillment_id);

  RETURN jsonb_build_object(
    'success', true, 'fulfillment_id', v_fulfillment_id,
    'requirement_id', p_requirement_id, 'fulfilled_qty', p_fulfilled_qty,
    'remaining_qty', v_req.remaining_qty - p_fulfilled_qty, 'status', 'pending'
  );
END;
$$;

-- ============================================================
-- 9. RPC: Confirm customer fulfillment (called when invoice is confirmed)
-- ============================================================
CREATE OR REPLACE FUNCTION public.confirm_customer_fulfillment(
  p_fulfillment_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cf RECORD;
  v_req RECORD;
  v_new_fulfilled INT;
  v_new_remaining INT;
  v_new_status TEXT;
  v_customer_name TEXT;
  v_product_name TEXT;
BEGIN
  SELECT * INTO v_cf FROM public.customer_fulfillments WHERE id = p_fulfillment_id
    AND status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fulfillment not found or already confirmed/cancelled'; END IF;

  SELECT * INTO v_req FROM public.customer_requirements WHERE id = v_cf.requirement_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Requirement not found'; END IF;

  v_new_fulfilled := v_req.fulfilled_qty + v_cf.fulfilled_qty;
  v_new_remaining := GREATEST(0, v_req.required_qty - v_new_fulfilled);

  IF v_new_remaining <= 0 THEN v_new_status := 'fulfilled';
  ELSE v_new_status := 'partially_fulfilled'; END IF;

  UPDATE public.customer_requirements
  SET fulfilled_qty = v_new_fulfilled, remaining_qty = v_new_remaining, status = v_new_status, updated_at = NOW()
  WHERE id = v_cf.requirement_id;

  UPDATE public.customer_fulfillments SET status = 'confirmed', updated_at = NOW() WHERE id = p_fulfillment_id;

  SELECT name INTO v_customer_name FROM public.customers WHERE id = v_req.customer_id;
  SELECT name INTO v_product_name FROM public.products WHERE id = v_req.product_id;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_cf.branch_id, auth.uid(), 'FULFILLMENT_CONFIRMED',
    'Fulfillment confirmed: ' || v_customer_name || ' - ' || v_product_name || ' x ' || v_cf.fulfilled_qty,
    p_fulfillment_id);

  IF v_new_status = 'fulfilled' THEN
    INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
    VALUES (v_cf.branch_id, auth.uid(), 'REQUIREMENT_FULLY_FULFILLED',
      'Requirement fully fulfilled: ' || v_customer_name || ' - ' || v_product_name, v_cf.requirement_id);
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES (v_cf.branch_id, 'requirement_fully_fulfilled', 'Requirement Fulfilled',
      v_customer_name || ' - ' || v_product_name || ' fully fulfilled', v_cf.requirement_id, 'manager');
  ELSE
    INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
    VALUES (v_cf.branch_id, auth.uid(), 'FULFILLMENT_PARTIALLY_COMPLETED',
      'Fulfillment partial: ' || v_customer_name || ' - ' || v_product_name || ' (' || v_new_fulfilled || '/' || v_req.required_qty || ')',
      v_cf.requirement_id);
    INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role)
    VALUES (v_cf.branch_id, 'requirement_partially_fulfilled', 'Requirement Partially Fulfilled',
      v_customer_name || ' - ' || v_product_name || ' partially fulfilled (' || v_new_fulfilled || '/' || v_req.required_qty || ')',
      v_cf.requirement_id, 'accounts');
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'fulfillment_id', p_fulfillment_id,
    'requirement_id', v_cf.requirement_id, 'fulfilled_qty', v_cf.fulfilled_qty,
    'total_fulfilled', v_new_fulfilled, 'remaining_qty', v_new_remaining, 'status', v_new_status
  );
END;
$$;

-- ============================================================
-- 10. RPC: Cancel customer fulfillment
-- ============================================================
CREATE OR REPLACE FUNCTION public.cancel_customer_fulfillment(
  p_fulfillment_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cf RECORD;
  v_req RECORD;
  v_new_fulfilled INT;
  v_new_remaining INT;
  v_new_status TEXT;
BEGIN
  SELECT * INTO v_cf FROM public.customer_fulfillments WHERE id = p_fulfillment_id
    AND status IN ('pending', 'confirmed') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fulfillment not found or already cancelled'; END IF;

  SELECT * INTO v_req FROM public.customer_requirements WHERE id = v_cf.requirement_id FOR UPDATE;

  UPDATE public.customer_fulfillments SET status = 'cancelled', updated_at = NOW() WHERE id = p_fulfillment_id;

  IF v_cf.status = 'confirmed' THEN
    v_new_fulfilled := GREATEST(0, v_req.fulfilled_qty - v_cf.fulfilled_qty);
    v_new_remaining := v_req.required_qty - v_new_fulfilled;
    IF v_new_fulfilled <= 0 THEN v_new_status := 'pending';
    ELSE v_new_status := 'partially_fulfilled'; END IF;

    UPDATE public.customer_requirements
    SET fulfilled_qty = v_new_fulfilled, remaining_qty = v_new_remaining, status = v_new_status, updated_at = NOW()
    WHERE id = v_cf.requirement_id;
  END IF;

  INSERT INTO public.activity_logs (branch_id, user_id, action, description, related_record_id)
  VALUES (v_cf.branch_id, auth.uid(), 'FULFILLMENT_CANCELLED',
    'Fulfillment cancelled' || CASE WHEN p_reason IS NOT NULL THEN ': ' || p_reason ELSE '' END,
    p_fulfillment_id);

  RETURN jsonb_build_object('success', true, 'fulfillment_id', p_fulfillment_id, 'status', 'cancelled');
END;
$$;

-- ============================================================
-- 11. View: customer_requirements_view
-- ============================================================
CREATE OR REPLACE VIEW public.customer_requirements_view AS
SELECT
  cr.*,
  c.name AS customer_name,
  c.contact_person AS customer_contact,
  c.phone AS customer_phone,
  c.gst_number AS customer_gst,
  p.name AS product_name,
  p.unit AS product_unit,
  p.code AS product_code,
  sp.name AS sub_product_name,
  u.name AS created_by_name,
  (SELECT COALESCE(SUM(quantity), 0)
   FROM public.approved_stock
   WHERE product_id = cr.product_id AND branch_id = cr.branch_id) AS current_approved_stock,
  (SELECT COALESCE(SUM(quantity), 0)
   FROM public.finished_goods
   WHERE product_id = cr.product_id AND branch_id = cr.branch_id
     AND qa_status = 'passed') AS produced_approved_qty,
  CASE
    WHEN cr.status NOT IN ('fulfilled', 'cancelled')
     AND (cr.requirement_year < EXTRACT(YEAR FROM NOW())
          OR (cr.requirement_year = EXTRACT(YEAR FROM NOW()) AND cr.requirement_month < EXTRACT(MONTH FROM NOW())))
    THEN true ELSE false
  END AS is_overdue
FROM public.customer_requirements cr
LEFT JOIN public.customers c ON c.id = cr.customer_id
LEFT JOIN public.products p ON p.id = cr.product_id
LEFT JOIN public.sub_products sp ON sp.id = cr.sub_product_id
LEFT JOIN public.users u ON u.id = cr.created_by;

-- ============================================================
-- 12. View: customer_fulfillments_view
-- ============================================================
CREATE OR REPLACE VIEW public.customer_fulfillments_view AS
SELECT
  cf.*,
  c.name AS customer_name,
  c.gst_number AS customer_gst,
  p.name AS product_name,
  p.unit AS product_unit,
  p.code AS product_code,
  cr.required_qty AS requirement_qty,
  cr.requirement_month,
  cr.requirement_year,
  cr.status AS requirement_status,
  u.name AS fulfilled_by_name,
  se.created_at AS invoice_created_at,
  se.status AS invoice_status
FROM public.customer_fulfillments cf
LEFT JOIN public.customers c ON c.id = cf.customer_id
LEFT JOIN public.products p ON p.id = cf.product_id
LEFT JOIN public.customer_requirements cr ON cr.id = cf.requirement_id
LEFT JOIN public.users u ON u.id = cf.fulfilled_by
LEFT JOIN public.sales_entries se ON se.id = cf.sale_id;

-- ============================================================
-- 13. View: customer_fulfillment_summary
-- ============================================================
CREATE OR REPLACE VIEW public.customer_fulfillment_summary AS
SELECT
  cr.id AS requirement_id,
  cr.branch_id,
  cr.customer_id,
  c.name AS customer_name,
  cr.product_id,
  p.name AS product_name,
  p.unit AS product_unit,
  cr.required_qty,
  cr.production_required,
  cr.fulfilled_qty,
  cr.remaining_qty,
  cr.status,
  cr.is_overdue,
  (SELECT COALESCE(SUM(cf.fulfilled_qty), 0)
   FROM public.customer_fulfillments cf
   WHERE cf.requirement_id = cr.id AND cf.status = 'confirmed') AS confirmed_fulfilled,
  (SELECT COALESCE(SUM(cf.fulfilled_qty), 0)
   FROM public.customer_fulfillments cf
   WHERE cf.requirement_id = cr.id AND cf.status = 'pending') AS pending_fulfilled
FROM public.customer_requirements_view cr
LEFT JOIN public.customers c ON c.id = cr.customer_id
LEFT JOIN public.products p ON p.id = cr.product_id;

-- ============================================================
-- Done — Process 24 migration
-- ============================================================
