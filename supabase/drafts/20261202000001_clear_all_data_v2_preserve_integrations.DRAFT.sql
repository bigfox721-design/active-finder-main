-- ============================================================================
-- CLEAR ALL DATA V2 - PRESERVE INTEGRATION CONFIGURATION (DRAFT)
-- ============================================================================
-- Revised from: 20261130000001_clear_all_data_v2.DRAFT.sql
--
-- POLICY: Clear historical/operational data from ALL business tables,
--         including integration queues and logs, while preserving
--         integration CONFIGURATION and CONTACT records.
--
-- TABLES CLEARED (59 business + integration history tables):
--   All 55 original business tables PLUS:
--   whatsapp_queue, whatsapp_logs, zoho_webhook_log, zoho_sync_queue,
--   zoho_sync_log, processed_invoices, invoice_line_items
--
-- TABLES PRESERVED (7 configuration/contact tables):
--   users, profiles, smtp_config, whatsapp_config, whatsapp_contacts,
--   zoho_config, system_maintenance
--
-- BRANCH DEPENDENCY:
--   processed_invoices.branch_id has NO ACTION FK to branches.
--   Since processed_invoices is cleared BEFORE branches, no UPDATE needed.
--   invoice_line_items is cleared before processed_invoices (CASCADE FK).
--
-- STORAGE BUCKETS:
--   CLEAR:  incoming-production-orders, bigfox-sales-orders,
--           supplier-invoices, proforma-invoices
--   PRESERVE: avatars, accounts-documents, qc-photos
--
-- ============================================================================

-- ============================================================================
-- CLEAR ALL DATA V2 (DRAFT, NOT APPLIED)
-- Server-side orchestrator owns the durable maintenance lock.
-- This file is for review only. Do not execute without approval.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Durable maintenance lock table
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.system_maintenance_fencing_seq;

CREATE TABLE IF NOT EXISTS public.system_maintenance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation TEXT NOT NULL,
  operation_id UUID NOT NULL UNIQUE,
  owner_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  fencing_token BIGINT NOT NULL DEFAULT nextval('public.system_maintenance_fencing_seq'),
  status TEXT NOT NULL CHECK (status IN ('running', 'storage_pending', 'storage_failed', 'completed', 'failed', 'released')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  database_reset_complete BOOLEAN NOT NULL DEFAULT false,
  database_reset_at TIMESTAMPTZ,
  storage_manifest JSONB NOT NULL DEFAULT '[]'::jsonb,
  failed_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  accepted_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_system_maintenance_operation_status
  ON public.system_maintenance (operation, status, expires_at);

ALTER TABLE public.system_maintenance ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS system_maintenance_manager_all ON public.system_maintenance;
CREATE POLICY system_maintenance_manager_all
  ON public.system_maintenance
  FOR ALL TO authenticated
  USING (public.is_manager())
  WITH CHECK (public.is_manager());

-- ----------------------------------------------------------------------------
-- 2. Maintenance mode helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_not_maintenance()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_maintenance_mode() THEN
    RAISE EXCEPTION 'Maintenance in progress; business mutations are temporarily disabled';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_not_maintenance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_not_maintenance() TO authenticated;
CREATE OR REPLACE FUNCTION public.is_maintenance_mode()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.system_maintenance
    WHERE status IN ('running', 'storage_pending', 'storage_failed')
      AND expires_at > now()
  );
$$;

REVOKE ALL ON FUNCTION public.is_maintenance_mode() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_maintenance_mode() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Lock acquisition / heartbeat / release
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_maintenance_lock(
  p_operation_id UUID,
  p_owner_user_id UUID,
  p_ttl_minutes INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing UUID;
  v_token BIGINT;
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Only managers can acquire the maintenance lock';
  END IF;

  IF p_ttl_minutes < 1 OR p_ttl_minutes > 240 THEN
    RAISE EXCEPTION 'Invalid maintenance lock TTL';
  END IF;

  -- Serialize lock acquisition.
  PERFORM pg_advisory_xact_lock(hashtext('clear_all_data_lock'));

  SELECT operation_id INTO v_existing
  FROM public.system_maintenance
  WHERE operation = 'clear_all_data'
    AND status IN ('running', 'storage_pending', 'storage_failed')
    AND expires_at > now()
  ORDER BY started_at DESC
  LIMIT 1;

  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'locked', 'operation_id', v_existing);
  END IF;

  -- Recover an expired lock if present.
  SELECT operation_id INTO v_existing
  FROM public.system_maintenance
  WHERE operation = 'clear_all_data'
    AND status IN ('running', 'storage_pending', 'storage_failed')
    AND expires_at <= now()
  ORDER BY started_at DESC
  LIMIT 1;

  v_token := nextval('public.system_maintenance_fencing_seq');

  IF v_existing IS NOT NULL THEN
    UPDATE public.system_maintenance
    SET operation_id = p_operation_id,
        owner_user_id = p_owner_user_id,
        fencing_token = v_token,
        status = 'running',
        started_at = now(),
        heartbeat_at = now(),
        expires_at = now() + make_interval(mins => p_ttl_minutes)
    WHERE operation = 'clear_all_data'
      AND operation_id = v_existing;
  ELSE
    INSERT INTO public.system_maintenance (
      operation, operation_id, owner_user_id, fencing_token, status, expires_at
    ) VALUES (
      'clear_all_data', p_operation_id, p_owner_user_id, v_token, 'running', now() + make_interval(mins => p_ttl_minutes)
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'operation_id', p_operation_id, 'fencing_token', v_token, 'recovered', v_existing IS NOT NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.heartbeat_maintenance_lock(
  p_operation_id UUID,
  p_fencing_token BIGINT,
  p_ttl_minutes INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Only managers can heartbeat the maintenance lock';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('clear_all_data_lock'));

  UPDATE public.system_maintenance
  SET heartbeat_at = now(),
      expires_at = now() + make_interval(mins => p_ttl_minutes)
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token
    AND status IN ('running', 'storage_pending', 'storage_failed');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found_or_stale');
  END IF;

  RETURN jsonb_build_object('ok', true, 'operation_id', p_operation_id, 'fencing_token', p_fencing_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_maintenance_lock(
  p_operation_id UUID,
  p_fencing_token BIGINT,
  p_status TEXT,
  p_details JSONB DEFAULT '{}'::jsonb,
  p_failed_paths JSONB DEFAULT NULL,
  p_accepted_by UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Only managers can release the maintenance lock';
  END IF;

  IF p_status NOT IN ('completed', 'failed', 'released', 'storage_failed', 'storage_pending') THEN
    RAISE EXCEPTION 'Invalid maintenance lock release status';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('clear_all_data_lock'));

  UPDATE public.system_maintenance
  SET status = p_status,
      details = COALESCE(details, '{}'::jsonb) || COALESCE(p_details, '{}'::jsonb),
      failed_paths = COALESCE(p_failed_paths, failed_paths),
      accepted_by = COALESCE(p_accepted_by, accepted_by),
      accepted_at = CASE WHEN p_accepted_by IS NOT NULL THEN now() ELSE accepted_at END,
      expires_at = CASE WHEN p_status IN ('completed', 'released') THEN now() ELSE expires_at END
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found_or_stale');
  END IF;

  RETURN jsonb_build_object('ok', true, 'operation_id', p_operation_id, 'status', p_status);
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_maintenance_lock(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.heartbeat_maintenance_lock(UUID, BIGINT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.release_maintenance_lock(UUID, BIGINT, TEXT, JSONB, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquire_maintenance_lock(UUID, UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.heartbeat_maintenance_lock(UUID, BIGINT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_maintenance_lock(UUID, BIGINT, TEXT, JSONB, JSONB, UUID) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Preflight counts
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clear_all_data_preflight()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_counts JSONB := '{}'::jsonb;
  v_tables TEXT[] := ARRAY[
    'incoming_production_orders','incoming_production_order_audit',
    'bigfox_sales_orders','bigfox_sales_order_audit_events',
    'dispatches','stock_movements','delivery_verification_events','payment_documents','cancellation_events','stock_allocations',
    'production_orders','production_entries','production_updates','finished_goods','rejected_stock','approved_stock','quality_checks','rework_orders','material_consumption','manager_exceptions','stock_override_requests','edit_overrides',
    'daily_inventory_snapshot','inventory_logs','material_transfers','raw_material_receipts','raw_material_stock','raw_inventory','inventory','accessory_inventory','stock_entries',
    'weekly_targets','monthly_targets',
    'sub_product_materials','product_materials','sub_products','products','raw_materials','accessories',
    'purchase_bills','purchase_orders','purchase_requests','customer_fulfillments','customer_requirements','customers','suppliers',
    'sales_entries',
    'notifications','activity_logs','status_updates',
    'zoho_webhook_log','zoho_sync_queue','zoho_sync_log','processed_invoices','invoice_line_items',
    'whatsapp_queue','whatsapp_logs',
    'user_branch_selection','branches'
  ];
  v_required TEXT[] := ARRAY[
    'branches','products','notifications','production_orders','inventory','customers','suppliers',
    'user_branch_selection','users','profiles'
  ];
  v_optional TEXT[] := ARRAY[
    'incoming_production_orders','incoming_production_order_audit','incoming_production_order_documents','incoming_production_order_items',
    'bigfox_sales_orders','bigfox_sales_order_lines','bigfox_sales_order_documents','bigfox_sales_order_invoice_links','bigfox_sales_order_audit_events'
  ];
  v_protected TEXT[] := ARRAY[
    'users','profiles','smtp_config','whatsapp_config','whatsapp_contacts','zoho_config','system_maintenance'
  ];
  v_tbl TEXT;
  v_count BIGINT;
  v_status JSONB := '{}'::jsonb;
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Only managers can run preflight';
  END IF;

  -- Required and optional table classification.
  -- Optional modules are reported as NOT_INSTALLED when absent.
  v_counts := v_counts || jsonb_build_object(
    'required_tables', jsonb_build_object(
      'users', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='users') THEN 'INSTALLED' ELSE 'MISSING' END,
      'profiles', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='profiles') THEN 'INSTALLED' ELSE 'MISSING' END,
      'branches', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='branches') THEN 'INSTALLED' ELSE 'MISSING' END,
      'products', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='products') THEN 'INSTALLED' ELSE 'MISSING' END,
      'notifications', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='notifications') THEN 'INSTALLED' ELSE 'MISSING' END
    ),
    'optional_tables', jsonb_build_object(
      'incoming_production_orders', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_orders') THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END,
      'bigfox_sales_orders', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_orders') THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END
    )
  );

  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      v_counts := v_counts || jsonb_build_object(v_tbl, v_count);
    ELSE
      v_counts := v_counts || jsonb_build_object(v_tbl, NULL);
    END IF;
  END LOOP;

  -- Table status reporting.
  FOREACH v_tbl IN ARRAY v_required LOOP
    v_status := v_status || jsonb_build_object(v_tbl,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl)
           THEN 'INSTALLED' ELSE 'MISSING_REQUIRED' END);
  END LOOP;
  FOREACH v_tbl IN ARRAY v_optional LOOP
    v_status := v_status || jsonb_build_object(v_tbl,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl)
           THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END);
  END LOOP;
  FOREACH v_tbl IN ARRAY v_protected LOOP
    v_status := v_status || jsonb_build_object(v_tbl,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl)
           THEN 'INSTALLED' ELSE 'MISSING_PROTECTED' END);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'counts', v_counts,
    'table_status', v_status,
    'maintenance_active', public.is_maintenance_mode()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clear_all_data_preflight() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_all_data_preflight() TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Database reset RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clear_all_data_db(p_operation_id UUID, p_fencing_token BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lock UUID;
  v_storage_targets JSONB := '[]'::jsonb;
  v_required TEXT[] := ARRAY[
    'branches','products','notifications','users','profiles'
  ];
  v_optional TEXT[] := ARRAY[
    'accessories','accessory_inventory','activity_logs','approved_stock','cancellation_events','customer_fulfillments','customer_requirements','customers','daily_inventory_snapshot','delivery_verification_events','dispatches','edit_overrides','finished_goods','inventory','inventory_logs','invoice_line_items','manager_exceptions','material_consumption','material_transfers','monthly_targets','payment_documents','processed_invoices','product_materials','production_entries','production_orders','production_updates','purchase_bills','purchase_orders','purchase_requests','quality_checks','raw_inventory','raw_material_receipts','raw_material_stock','raw_materials','rejected_stock','rework_orders','sales_entries','status_updates','stock_allocations','stock_entries','stock_movements','stock_override_requests','sub_product_materials','sub_products','suppliers','user_branch_selection','weekly_targets','whatsapp_logs','whatsapp_queue','zoho_sync_log','zoho_sync_queue','zoho_webhook_log',
    'incoming_production_orders','incoming_production_order_documents','incoming_production_order_items','incoming_production_order_audit',
    'bigfox_sales_orders','bigfox_sales_order_lines','bigfox_sales_order_documents','bigfox_sales_order_invoice_links','bigfox_sales_order_audit_events'
  ];
  v_tbl TEXT;
  v_count BIGINT;
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Only managers can clear all data';
  END IF;

  SELECT id INTO v_lock
  FROM public.system_maintenance
  WHERE operation_id = p_operation_id
    AND operation = 'clear_all_data'
    AND fencing_token = p_fencing_token
    AND status = 'running'
    AND expires_at > now();

  IF v_lock IS NULL THEN
    RAISE EXCEPTION 'Maintenance lock is not held by this operation';
  END IF;

  -- Required table validation before any destructive statement.
  FOREACH v_tbl IN ARRAY v_required LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl) THEN
      RAISE EXCEPTION 'Required table missing: %', v_tbl;
    END IF;
  END LOOP;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.clear_all_data_storage_targets (
    bucket TEXT,
    path TEXT
  ) ON COMMIT DROP;

  -- Conditional locks for optional tables.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_order_audit') THEN
    EXECUTE 'LOCK TABLE public.incoming_production_order_audit IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_order_documents') THEN
    EXECUTE 'LOCK TABLE public.incoming_production_order_documents IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_order_items') THEN
    EXECUTE 'LOCK TABLE public.incoming_production_order_items IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_orders') THEN
    EXECUTE 'LOCK TABLE public.incoming_production_orders IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_audit_events') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_audit_events IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_links') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_invoice_links IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_documents') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_documents IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_lines') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_lines IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_orders') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_orders IN ACCESS EXCLUSIVE MODE';
  END IF;

  -- Lock required business tables.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='notifications') THEN EXECUTE 'LOCK TABLE public.notifications IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='activity_logs') THEN EXECUTE 'LOCK TABLE public.activity_logs IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='status_updates') THEN EXECUTE 'LOCK TABLE public.status_updates IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='edit_overrides') THEN EXECUTE 'LOCK TABLE public.edit_overrides IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='whatsapp_logs') THEN EXECUTE 'LOCK TABLE public.whatsapp_logs IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='whatsapp_queue') THEN EXECUTE 'LOCK TABLE public.whatsapp_queue IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_webhook_log') THEN EXECUTE 'LOCK TABLE public.zoho_webhook_log IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_sync_queue') THEN EXECUTE 'LOCK TABLE public.zoho_sync_queue IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_sync_log') THEN EXECUTE 'LOCK TABLE public.zoho_sync_log IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='processed_invoices') THEN EXECUTE 'LOCK TABLE public.processed_invoices IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='manager_exceptions') THEN
    EXECUTE 'LOCK TABLE public.manager_exceptions IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_override_requests') THEN EXECUTE 'LOCK TABLE public.stock_override_requests IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_movements') THEN EXECUTE 'LOCK TABLE public.stock_movements IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='delivery_verification_events') THEN EXECUTE 'LOCK TABLE public.delivery_verification_events IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='payment_documents') THEN EXECUTE 'LOCK TABLE public.payment_documents IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='cancellation_events') THEN EXECUTE 'LOCK TABLE public.cancellation_events IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_allocations') THEN EXECUTE 'LOCK TABLE public.stock_allocations IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='dispatches') THEN EXECUTE 'LOCK TABLE public.dispatches IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rework_orders') THEN EXECUTE 'LOCK TABLE public.rework_orders IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_consumption') THEN EXECUTE 'LOCK TABLE public.material_consumption IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='quality_checks') THEN EXECUTE 'LOCK TABLE public.quality_checks IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_updates') THEN EXECUTE 'LOCK TABLE public.production_updates IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sales_entries') THEN EXECUTE 'LOCK TABLE public.sales_entries IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_fulfillments') THEN EXECUTE 'LOCK TABLE public.customer_fulfillments IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rejected_stock') THEN EXECUTE 'LOCK TABLE public.rejected_stock IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='approved_stock') THEN EXECUTE 'LOCK TABLE public.approved_stock IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='finished_goods') THEN EXECUTE 'LOCK TABLE public.finished_goods IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_orders') THEN EXECUTE 'LOCK TABLE public.production_orders IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_entries') THEN EXECUTE 'LOCK TABLE public.production_entries IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='daily_inventory_snapshot') THEN EXECUTE 'LOCK TABLE public.daily_inventory_snapshot IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='inventory_logs') THEN EXECUTE 'LOCK TABLE public.inventory_logs IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_transfers') THEN EXECUTE 'LOCK TABLE public.material_transfers IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_material_receipts') THEN EXECUTE 'LOCK TABLE public.raw_material_receipts IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_material_stock') THEN EXECUTE 'LOCK TABLE public.raw_material_stock IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_inventory') THEN EXECUTE 'LOCK TABLE public.raw_inventory IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='inventory') THEN EXECUTE 'LOCK TABLE public.inventory IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='accessory_inventory') THEN EXECUTE 'LOCK TABLE public.accessory_inventory IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_entries') THEN EXECUTE 'LOCK TABLE public.stock_entries IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='weekly_targets') THEN EXECUTE 'LOCK TABLE public.weekly_targets IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='monthly_targets') THEN EXECUTE 'LOCK TABLE public.monthly_targets IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sub_product_materials') THEN EXECUTE 'LOCK TABLE public.sub_product_materials IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='product_materials') THEN EXECUTE 'LOCK TABLE public.product_materials IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sub_products') THEN EXECUTE 'LOCK TABLE public.sub_products IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='products') THEN EXECUTE 'LOCK TABLE public.products IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_materials') THEN EXECUTE 'LOCK TABLE public.raw_materials IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='accessories') THEN EXECUTE 'LOCK TABLE public.accessories IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_bills') THEN EXECUTE 'LOCK TABLE public.purchase_bills IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders') THEN EXECUTE 'LOCK TABLE public.purchase_orders IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_requests') THEN EXECUTE 'LOCK TABLE public.purchase_requests IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_requirements') THEN EXECUTE 'LOCK TABLE public.customer_requirements IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customers') THEN EXECUTE 'LOCK TABLE public.customers IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='suppliers') THEN EXECUTE 'LOCK TABLE public.suppliers IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='user_branch_selection') THEN EXECUTE 'LOCK TABLE public.user_branch_selection IN ACCESS EXCLUSIVE MODE'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='branches') THEN EXECUTE 'LOCK TABLE public.branches IN ACCESS EXCLUSIVE MODE'; END IF;

  -- Null branch assignments before branch deletion.
  UPDATE public.users SET branch_id = NULL WHERE branch_id IS NOT NULL;

  -- Capture Storage paths before document rows are deleted.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'incoming_production_order_documents') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT storage_bucket, storage_path
    FROM public.incoming_production_order_documents
    WHERE storage_bucket IS NOT NULL AND storage_path IS NOT NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'bigfox_sales_order_documents') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT storage_bucket, storage_path
    FROM public.bigfox_sales_order_documents
    WHERE storage_bucket IS NOT NULL AND storage_path IS NOT NULL;
  END IF;

  -- Persist manifest in the same transaction.
  UPDATE public.system_maintenance
  SET storage_manifest = COALESCE((
        SELECT jsonb_agg(jsonb_build_object('bucket', bucket, 'path', path))
        FROM pg_temp.clear_all_data_storage_targets
      ), '[]'::jsonb),
      status = 'storage_pending',
      database_reset_complete = true,
      database_reset_at = now()
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token;

  -- Required/optional table validation before any deletion.
  -- Required tables must exist.
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='users') THEN
    RAISE EXCEPTION 'Required table missing: users';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='profiles') THEN
    RAISE EXCEPTION 'Required table missing: profiles';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='branches') THEN
    RAISE EXCEPTION 'Required table missing: branches';
  END IF;

  -- Record optional module status.
  UPDATE public.system_maintenance
  SET details = COALESCE(details, '{}'::jsonb) || jsonb_build_object(
    'optional_modules', jsonb_build_object(
      'incoming_production_orders', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_orders') THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END,
      'bigfox_sales_orders', CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_orders') THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END
    )
  )
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token;

  -- Phase 1: logs, queues, notifications
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='notifications') THEN
    EXECUTE 'DELETE FROM public.notifications WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='activity_logs') THEN
    EXECUTE 'DELETE FROM public.activity_logs WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='status_updates') THEN
    EXECUTE 'DELETE FROM public.status_updates WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='edit_overrides') THEN
    EXECUTE 'DELETE FROM public.edit_overrides WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='whatsapp_logs') THEN
    EXECUTE 'DELETE FROM public.whatsapp_logs WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='whatsapp_queue') THEN
    EXECUTE 'DELETE FROM public.whatsapp_queue WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_webhook_log') THEN
    EXECUTE 'DELETE FROM public.zoho_webhook_log WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_sync_queue') THEN
    EXECUTE 'DELETE FROM public.zoho_sync_queue WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_sync_log') THEN
    EXECUTE 'DELETE FROM public.zoho_sync_log WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='processed_invoices') THEN
    EXECUTE 'DELETE FROM public.invoice_line_items WHERE TRUE';
    EXECUTE 'DELETE FROM public.processed_invoices WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='manager_exceptions') THEN
    EXECUTE 'DELETE FROM public.manager_exceptions WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_override_requests') THEN
    EXECUTE 'DELETE FROM public.stock_override_requests WHERE TRUE';
  END IF;

  -- Phase 2: Incoming Production Orders
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_order_audit') THEN
    EXECUTE 'DELETE FROM public.incoming_production_order_audit WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_order_documents') THEN
    EXECUTE 'DELETE FROM public.incoming_production_order_documents WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_order_items') THEN
    EXECUTE 'DELETE FROM public.incoming_production_order_items WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_production_orders') THEN
    EXECUTE 'DELETE FROM public.incoming_production_orders WHERE revision_of IS NOT NULL';
    EXECUTE 'DELETE FROM public.incoming_production_orders WHERE revision_of IS NULL';
  END IF;

  -- Phase 3: BigFox Sales Orders
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_audit_events') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_audit_events WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_links') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_invoice_links WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_documents') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_documents WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_lines') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_lines WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_orders') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_orders WHERE id <> root_order_id';
    EXECUTE 'DELETE FROM public.bigfox_sales_orders WHERE id = root_order_id';
  END IF;

  -- Phase 4: Dispatch and delivery
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_movements') THEN
    EXECUTE 'DELETE FROM public.stock_movements WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='delivery_verification_events') THEN
    EXECUTE 'DELETE FROM public.delivery_verification_events WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='payment_documents') THEN
    EXECUTE 'DELETE FROM public.payment_documents WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='cancellation_events') THEN
    EXECUTE 'DELETE FROM public.cancellation_events WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_allocations') THEN
    EXECUTE 'DELETE FROM public.stock_allocations WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='dispatches') THEN
    EXECUTE 'DELETE FROM public.dispatches WHERE TRUE';
  END IF;

  -- Phase 5: Production, QC, finished goods
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rework_orders') THEN
    EXECUTE 'DELETE FROM public.rework_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_consumption') THEN
    EXECUTE 'DELETE FROM public.material_consumption WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='quality_checks') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_before, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%';
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_after, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%';
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_rejection, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%';
    EXECUTE 'DELETE FROM public.quality_checks WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_updates') THEN
    EXECUTE 'DELETE FROM public.production_updates WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sales_entries') THEN
    EXECUTE 'DELETE FROM public.sales_entries WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_fulfillments') THEN
    EXECUTE 'DELETE FROM public.customer_fulfillments WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rejected_stock') THEN
    EXECUTE 'DELETE FROM public.rejected_stock WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='approved_stock') THEN
    EXECUTE 'DELETE FROM public.approved_stock WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='finished_goods') THEN
    EXECUTE 'DELETE FROM public.finished_goods WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_orders') THEN
    EXECUTE 'DELETE FROM public.production_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_entries') THEN
    EXECUTE 'DELETE FROM public.production_entries WHERE TRUE';
  END IF;

  -- Phase 6: Inventory and stock
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='daily_inventory_snapshot') THEN
    EXECUTE 'DELETE FROM public.daily_inventory_snapshot WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='inventory_logs') THEN
    EXECUTE 'DELETE FROM public.inventory_logs WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_transfers') THEN
    EXECUTE 'DELETE FROM public.material_transfers WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_material_receipts') THEN
    EXECUTE 'DELETE FROM public.raw_material_receipts WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_material_stock') THEN
    EXECUTE 'DELETE FROM public.raw_material_stock WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_inventory') THEN
    EXECUTE 'DELETE FROM public.raw_inventory WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='inventory') THEN
    EXECUTE 'DELETE FROM public.inventory WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='accessory_inventory') THEN
    EXECUTE 'DELETE FROM public.accessory_inventory WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_entries') THEN
    EXECUTE 'DELETE FROM public.stock_entries WHERE TRUE';
  END IF;

  -- Phase 7: Targets
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='weekly_targets') THEN
    EXECUTE 'DELETE FROM public.weekly_targets WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='monthly_targets') THEN
    EXECUTE 'DELETE FROM public.monthly_targets WHERE TRUE';
  END IF;

  -- Phase 8: Products, BOM, materials, accessories
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sub_product_materials') THEN
    EXECUTE 'DELETE FROM public.sub_product_materials WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='product_materials') THEN
    EXECUTE 'DELETE FROM public.product_materials WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sub_products') THEN
    EXECUTE 'DELETE FROM public.sub_products WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='products') THEN
    EXECUTE 'DELETE FROM public.products WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_materials') THEN
    EXECUTE 'DELETE FROM public.raw_materials WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='accessories') THEN
    EXECUTE 'DELETE FROM public.accessories WHERE TRUE';
  END IF;

  -- Phase 9: Purchasing, customers, suppliers
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_bills') THEN
    EXECUTE 'DELETE FROM public.purchase_bills WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders') THEN
    EXECUTE 'DELETE FROM public.purchase_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_requests') THEN
    EXECUTE 'DELETE FROM public.purchase_requests WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_requirements') THEN
    EXECUTE 'DELETE FROM public.customer_requirements WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_fulfillments') THEN
    EXECUTE 'DELETE FROM public.customer_fulfillments WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customers') THEN
    EXECUTE 'DELETE FROM public.customers WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='suppliers') THEN
    EXECUTE 'DELETE FROM public.suppliers WHERE TRUE';
  END IF;

  -- Phase 10: Branch-dependent records and branches
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='user_branch_selection') THEN
    EXECUTE 'DELETE FROM public.user_branch_selection WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='branches') THEN
    EXECUTE 'DELETE FROM public.branches WHERE TRUE';
  END IF;

  -- Post-reset verification: required tables must exist and be empty.
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='users') THEN
    RAISE EXCEPTION 'Required table missing: users';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='profiles') THEN
    RAISE EXCEPTION 'Required table missing: profiles';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='branches') THEN
    RAISE EXCEPTION 'Required table missing: branches';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='notifications') THEN
    RAISE EXCEPTION 'Required table missing: notifications';
  END IF;


  -- Verify every installed required business table is empty.
  FOREACH v_tbl IN ARRAY v_required LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl)
       AND v_tbl NOT IN ('users','profiles') THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      IF v_count > 0 THEN
        RAISE EXCEPTION 'Verification failed: % not empty', v_tbl;
      END IF;
    END IF;
  END LOOP;

  -- Verify every installed optional business table is empty.
  FOREACH v_tbl IN ARRAY v_optional LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      IF v_count > 0 THEN
        RAISE EXCEPTION 'Verification failed: % not empty', v_tbl;
      END IF;
    END IF;
  END LOOP;

  -- Preserve user and config records.
  IF NOT EXISTS (SELECT 1 FROM public.users) THEN RAISE EXCEPTION 'Verification failed: users were removed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles) THEN RAISE EXCEPTION 'Verification failed: profiles were removed'; END IF;

  -- Return storage manifest.
  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Database business data cleared and verified',
    'storage_manifest', (SELECT storage_manifest FROM public.system_maintenance WHERE operation_id = p_operation_id AND fencing_token = p_fencing_token)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clear_all_data_db(UUID, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_all_data_db(UUID, BIGINT) TO authenticated;



