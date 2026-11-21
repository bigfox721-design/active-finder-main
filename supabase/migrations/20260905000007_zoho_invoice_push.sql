-- Process 11: Accounts Invoice → Zoho Books Synchronization (Outbound)
-- Adds Zoho sync tracking to sales_entries, creates outbound push RPC.

-- 1. Add Zoho sync columns to sales_entries
ALTER TABLE public.sales_entries
  ADD COLUMN IF NOT EXISTS zoho_invoice_id TEXT,
  ADD COLUMN IF NOT EXISTS zoho_sync_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (zoho_sync_status IN ('pending', 'synced', 'failed')),
  ADD COLUMN IF NOT EXISTS zoho_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS zoho_sync_error TEXT;

CREATE INDEX IF NOT EXISTS idx_sales_entries_zoho_status ON public.sales_entries(zoho_sync_status);

-- 2. RPC: Push a confirmed invoice to Zoho Books
--    Creates customer (if needed) + invoice with line items.
--    Updates sales_entries with zoho_invoice_id on success.
CREATE OR REPLACE FUNCTION public.push_invoice_to_zoho(
  p_sale_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale RECORD;
  v_product RECORD;
  v_config RECORD;
  v_access_token TEXT;
  v_customer_id TEXT;
  v_zoho_invoice_id TEXT;
  v_zoho_invoice_number TEXT;
  v_org_id TEXT;
  v_domain TEXT;
  v_base_url TEXT;
  v_response JSONB;
  v_customer_response JSONB;
  v_invoice_response JSONB;
  v_start TIMESTAMPTZ := clock_timestamp();
BEGIN
  -- 1. Load the sale
  SELECT * INTO v_sale
  FROM public.sales_entries
  WHERE id = p_sale_id
    AND status = 'confirmed'
    AND zoho_sync_status != 'synced'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found, not confirmed, or already synced to Zoho (id: %)', p_sale_id;
  END IF;

  -- 2. Load the product
  SELECT * INTO v_product
  FROM public.products
  WHERE id = v_sale.product_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found for this invoice';
  END IF;

  -- 3. Load Zoho credentials
  SELECT * INTO v_config
  FROM public.zoho_config
  LIMIT 1;

  IF NOT FOUND OR v_config.client_id IS NULL OR v_config.refresh_token IS NULL THEN
    RAISE EXCEPTION 'Zoho credentials not configured';
  END IF;

  IF NOT v_config.is_active THEN
    RAISE EXCEPTION 'Zoho integration is not active. Test connection first.';
  END IF;

  v_org_id := v_config.organization_id;
  v_domain := COALESCE(v_config.zoho_domain, 'com');
  v_base_url := 'https://www.zohoapis.' || v_domain;

  -- 4. Get access token
  SELECT access_token INTO v_access_token
  FROM public.zoho_config
  LIMIT 1;

  IF v_access_token IS NULL THEN
    RAISE EXCEPTION 'No access token available. Test Zoho connection first.';
  END IF;

  -- 5. Customer lookup is handled by the application layer (zoho.functions.ts)
  --    PL/pgSQL cannot make HTTP calls; the server function handles OAuth + customer resolution.
  v_customer_id := NULL;

  -- 6. Mark as syncing
  UPDATE public.sales_entries
  SET zoho_sync_status = 'pending'
  WHERE id = p_sale_id;

  -- 7. Log the attempt
  INSERT INTO public.zoho_sync_log (sync_type, status, invoices_processed, errors, details, started_at, completed_at)
  VALUES (
    'invoice_push',
    'processing',
    1,
    '[]',
    jsonb_build_object(
      'sale_id', p_sale_id,
      'product_name', v_product.name,
      'quantity', v_sale.quantity,
      'reference_no', v_sale.reference_no
    ),
    v_start,
    clock_timestamp()
  );

  -- Since PL/pgSQL cannot make HTTP calls directly in Supabase,
  -- we prepare the payload and mark for application-layer push.
  -- The actual Zoho API call is made by the server function in zoho.functions.ts
  -- This RPC just validates and prepares the data.

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'product_name', v_product.name,
    'product_id', v_product.id,
    'quantity', v_sale.quantity,
    'sale_date', v_sale.sale_date,
    'reference_no', v_sale.reference_no,
    'branch_id', v_sale.branch_id,
    'customer_name', 'Branch',
    'sku', v_product.sku,
    'zoho_item_id', v_product.zoho_item_id,
    'status', 'ready_for_push',
    'message', 'Invoice validated and ready for Zoho push. Use application layer for API call.'
  );
END;
$$;

-- 3. RPC: Mark invoice as synced to Zoho (called after successful API push)
CREATE OR REPLACE FUNCTION public.mark_invoice_zoho_synced(
  p_sale_id UUID,
  p_zoho_invoice_id TEXT,
  p_zoho_invoice_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.sales_entries
  SET zoho_invoice_id = p_zoho_invoice_id,
      zoho_sync_status = 'synced',
      zoho_synced_at = NOW(),
      zoho_sync_error = NULL
  WHERE id = p_sale_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found (id: %)', p_sale_id;
  END IF;

  -- Log success
  INSERT INTO public.zoho_sync_log (sync_type, status, invoices_processed, errors, details, started_at, completed_at)
  VALUES (
    'invoice_push',
    'success',
    1,
    '[]',
    jsonb_build_object(
      'sale_id', p_sale_id,
      'zoho_invoice_id', p_zoho_invoice_id,
      'zoho_invoice_number', p_zoho_invoice_number
    ),
    NOW(),
    NOW()
  );

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'zoho_invoice_id', p_zoho_invoice_id,
    'status', 'synced'
  );
END;
$$;

-- 4. RPC: Mark invoice sync as failed (called after failed API push)
CREATE OR REPLACE FUNCTION public.mark_invoice_zoho_failed(
  p_sale_id UUID,
  p_error_message TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.sales_entries
  SET zoho_sync_status = 'failed',
      zoho_sync_error = p_error_message
  WHERE id = p_sale_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found (id: %)', p_sale_id;
  END IF;

  -- Log failure
  INSERT INTO public.zoho_sync_log (sync_type, status, invoices_processed, errors, details, started_at, completed_at)
  VALUES (
    'invoice_push',
    'error',
    1,
    jsonb_build_array(p_error_message),
    jsonb_build_object('sale_id', p_sale_id),
    NOW(),
    NOW()
  );

  RETURN jsonb_build_object(
    'success', true,
    'sale_id', p_sale_id,
    'status', 'failed',
    'error', p_error_message
  );
END;
$$;

-- 5. View: Outbound invoices with sync status
CREATE OR REPLACE VIEW public.outbound_invoices AS
SELECT
  se.id,
  se.branch_id,
  se.product_id,
  se.quantity,
  se.sale_date,
  se.reference_no,
  se.status AS invoice_status,
  se.zoho_invoice_id,
  se.zoho_sync_status,
  se.zoho_synced_at,
  se.zoho_sync_error,
  se.created_by,
  se.created_at,
  p.name AS product_name,
  p.sku,
  p.zoho_item_id
FROM public.sales_entries se
JOIN public.products p ON p.id = se.product_id
WHERE se.status = 'confirmed'
ORDER BY se.created_at DESC;
