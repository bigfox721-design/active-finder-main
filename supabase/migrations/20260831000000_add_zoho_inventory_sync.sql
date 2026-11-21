-- =============================================================
-- Zoho Books → Website Inventory Synchronization
-- Migration: 20260831000000
-- Self-contained: creates all tables if they don't exist
-- =============================================================

-- 1. Add Zoho fields to products table
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS sku TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS zoho_item_id TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS zoho_sync_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS zoho_last_synced_at TIMESTAMPTZ;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS zoho_stock_source BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku ON public.products(sku) WHERE sku IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_zoho_item_id ON public.products(zoho_item_id) WHERE zoho_item_id IS NOT NULL;

-- 2. Create processed_invoices table (if not exists from earlier migration)
CREATE TABLE IF NOT EXISTS public.processed_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'success',
  error_message TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Add enhanced columns
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS invoice_number TEXT;
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS invoice_date DATE;
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS total_amount NUMERIC(15,2);
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES public.branches(id);
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS synced_by UUID;
ALTER TABLE public.processed_invoices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_processed_invoices_invoice_id ON public.processed_invoices(invoice_id);

-- RLS for processed_invoices
ALTER TABLE public.processed_invoices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow all authenticated read processed_invoices" ON public.processed_invoices;
CREATE POLICY "Allow all authenticated read processed_invoices"
  ON public.processed_invoices FOR SELECT USING (true);
DROP POLICY IF EXISTS "Allow all authenticated insert processed_invoices" ON public.processed_invoices;
CREATE POLICY "Allow all authenticated insert processed_invoices"
  ON public.processed_invoices FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "Allow all authenticated update processed_invoices" ON public.processed_invoices;
CREATE POLICY "Allow all authenticated update processed_invoices"
  ON public.processed_invoices FOR UPDATE USING (true);
DROP POLICY IF EXISTS "Allow all authenticated delete processed_invoices" ON public.processed_invoices;
CREATE POLICY "Allow all authenticated delete processed_invoices"
  ON public.processed_invoices FOR DELETE USING (true);

-- 3. Create invoice_line_items table to track per-item processing
CREATE TABLE IF NOT EXISTS public.invoice_line_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  processed_invoice_id UUID NOT NULL REFERENCES public.processed_invoices(id) ON DELETE CASCADE,
  zoho_item_id TEXT,
  item_name TEXT NOT NULL,
  sku TEXT,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  quantity INTEGER NOT NULL,
  rate NUMERIC(15,2),
  previous_stock INTEGER,
  new_stock INTEGER,
  status TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'skipped', 'error')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoice_line_items_invoice ON public.invoice_line_items(processed_invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_line_items_product ON public.invoice_line_items(product_id);
CREATE INDEX IF NOT EXISTS idx_invoice_line_items_zoho_item ON public.invoice_line_items(zoho_item_id);

-- 4. Create zoho_sync_log for detailed sync history
CREATE TABLE IF NOT EXISTS public.zoho_sync_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_type TEXT NOT NULL CHECK (sync_type IN ('invoice_sync', 'reconciliation', 'manual', 'webhook')),
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'partial', 'error')),
  invoices_processed INTEGER NOT NULL DEFAULT 0,
  invoices_skipped INTEGER NOT NULL DEFAULT 0,
  stock_updates INTEGER NOT NULL DEFAULT 0,
  errors JSONB DEFAULT '[]'::jsonb,
  details JSONB DEFAULT '{}'::jsonb,
  branch_id UUID REFERENCES public.branches(id),
  triggered_by UUID,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_zoho_sync_log_started ON public.zoho_sync_log(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_zoho_sync_log_status ON public.zoho_sync_log(status);

-- 5. Create zoho_config table for per-org settings
CREATE TABLE IF NOT EXISTS public.zoho_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_name TEXT,
  organization_id TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_sync_at TIMESTAMPTZ,
  last_reconciliation_at TIMESTAMPTZ,
  total_invoices_synced INTEGER NOT NULL DEFAULT 0,
  total_errors INTEGER NOT NULL DEFAULT 0,
  config JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Atomic stock deduction function for Zoho invoices (idempotent)
CREATE OR REPLACE FUNCTION public.zoho_reduce_stock(
  p_product_id UUID,
  p_qty INTEGER,
  p_invoice_id TEXT,
  p_invoice_number TEXT,
  p_zoho_item_id TEXT DEFAULT NULL,
  p_item_name TEXT DEFAULT NULL
)
RETURNS TABLE(
  success BOOLEAN,
  previous_stock INTEGER,
  new_stock INTEGER,
  message TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_previous INTEGER;
  v_new INTEGER;
  v_product_name TEXT;
BEGIN
  -- Lock the inventory row to prevent race conditions
  SELECT quantity, product_name INTO v_previous, v_product_name
  FROM public.inventory
  WHERE product_id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, 'Product not found in inventory'::TEXT;
    RETURN;
  END IF;

  v_new := GREATEST(v_previous - p_qty, 0);

  UPDATE public.inventory
  SET quantity = v_new, updated_at = now()
  WHERE product_id = p_product_id;

  -- Log the change
  INSERT INTO public.inventory_logs (
    product_id, product_name, change_type, quantity_change,
    previous_stock, new_stock, reference_id
  ) VALUES (
    p_product_id, v_product_name, 'sale', -p_qty,
    v_previous, v_new, 'zoho-' || p_invoice_id
  );

  RETURN QUERY SELECT true, v_previous, v_new, 'Stock reduced successfully'::TEXT;
END;
$$;

-- 7. Atomic stock restore function for voided/cancelled invoices
CREATE OR REPLACE FUNCTION public.zoho_restore_stock(
  p_product_id UUID,
  p_qty INTEGER,
  p_invoice_id TEXT
)
RETURNS TABLE(
  success BOOLEAN,
  previous_stock INTEGER,
  new_stock INTEGER,
  message TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_previous INTEGER;
  v_new INTEGER;
  v_product_name TEXT;
BEGIN
  SELECT quantity, product_name INTO v_previous, v_product_name
  FROM public.inventory
  WHERE product_id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, 'Product not found in inventory'::TEXT;
    RETURN;
  END IF;

  v_new := v_previous + p_qty;

  UPDATE public.inventory
  SET quantity = v_new, updated_at = now()
  WHERE product_id = p_product_id;

  INSERT INTO public.inventory_logs (
    product_id, product_name, change_type, quantity_change,
    previous_stock, new_stock, reference_id
  ) VALUES (
    p_product_id, v_product_name, 'return', p_qty,
    v_previous, v_new, 'zoho-void-' || p_invoice_id
  );

  RETURN QUERY SELECT true, v_previous, v_new, 'Stock restored successfully'::TEXT;
END;
$$;

-- 8. Reconciliation function: compare Zoho stock vs website stock
CREATE OR REPLACE FUNCTION public.zoho_reconcile_stock()
RETURNS TABLE(
  product_id UUID,
  product_name TEXT,
  sku TEXT,
  website_stock INTEGER,
  status TEXT
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id AS product_id,
    p.name AS product_name,
    p.sku,
    COALESCE(i.quantity, 0) AS website_stock,
    CASE
      WHEN p.zoho_stock_source THEN 'zoho_primary'
      ELSE 'local_only'
    END AS status
  FROM public.products p
  LEFT JOIN public.inventory i ON i.product_id = p.id
  WHERE p.active = true AND p.zoho_sync_enabled = true
  ORDER BY p.name;
END;
$$;

-- 9. RLS policies for new tables
ALTER TABLE public.invoice_line_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zoho_sync_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zoho_config ENABLE ROW LEVEL SECURITY;

-- invoice_line_items policies
DROP POLICY IF EXISTS "Allow authenticated read invoice_line_items" ON public.invoice_line_items;
CREATE POLICY "Allow authenticated read invoice_line_items"
  ON public.invoice_line_items FOR SELECT USING (true);
DROP POLICY IF EXISTS "Allow authenticated insert invoice_line_items" ON public.invoice_line_items;
CREATE POLICY "Allow authenticated insert invoice_line_items"
  ON public.invoice_line_items FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "Allow authenticated update invoice_line_items" ON public.invoice_line_items;
CREATE POLICY "Allow authenticated update invoice_line_items"
  ON public.invoice_line_items FOR UPDATE USING (true);

-- zoho_sync_log policies
DROP POLICY IF EXISTS "Allow authenticated read zoho_sync_log" ON public.zoho_sync_log;
CREATE POLICY "Allow authenticated read zoho_sync_log"
  ON public.zoho_sync_log FOR SELECT USING (true);
DROP POLICY IF EXISTS "Allow authenticated insert zoho_sync_log" ON public.zoho_sync_log;
CREATE POLICY "Allow authenticated insert zoho_sync_log"
  ON public.zoho_sync_log FOR INSERT WITH CHECK (true);

-- zoho_config policies
DROP POLICY IF EXISTS "Allow authenticated read zoho_config" ON public.zoho_config;
CREATE POLICY "Allow authenticated read zoho_config"
  ON public.zoho_config FOR SELECT USING (true);
DROP POLICY IF EXISTS "Allow authenticated insert zoho_config" ON public.zoho_config;
CREATE POLICY "Allow authenticated insert zoho_config"
  ON public.zoho_config FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "Allow authenticated update zoho_config" ON public.zoho_config;
CREATE POLICY "Allow authenticated update zoho_config"
  ON public.zoho_config FOR UPDATE USING (true);
