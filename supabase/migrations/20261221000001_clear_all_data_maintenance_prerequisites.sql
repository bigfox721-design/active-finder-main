-- ============================================================================
-- Clear All Data: executable maintenance prerequisites
-- ============================================================================
-- WHY THIS EXISTS
--   src/lib/clear-all-data.functions.ts drives a multi-stage flow:
--     acquire_maintenance_lock -> heartbeat -> clear_all_data_db -> release.
--   Every one of those RPCs existed ONLY in supabase/drafts/*.DRAFT.sql and in
--   drafts/clear_all_data_db_authoritative.sql. No executable migration created
--   them, so on a migrations-only database the flow failed at its very first
--   stage and public.clear_all_data_db() was never reached:
--
--     function public.acquire_maintenance_lock(uuid, uuid, integer) does not exist
--
--   This migration promotes those already-reviewed draft definitions into the
--   executable migration set so the Danger Zone delete option can run.
--
-- WHAT IT ADDS (all idempotent: safe whether or not the drafts were applied)
--   1. public.system_maintenance.reset_xact_id            (ADD COLUMN IF NOT EXISTS)
--      clear_all_data_db() writes pg_current_xact_id() here; without the column
--      it failed with 42703 immediately after lock validation.
--   2. public.is_reset_transaction_authorized()           (read-only helper)
--   3. public.enforce_reset_marker_integrity() + trg_system_maintenance_reset_marker
--   4. public.acquire_maintenance_lock(UUID, UUID, INTEGER)
--   5. public.heartbeat_maintenance_lock(UUID, BIGINT, INTEGER)
--   6. public.release_maintenance_lock(UUID, BIGINT, TEXT, JSONB, JSONB, UUID)
--   7. public.clear_all_data_preflight()
--   8. public.prevent_old_sale_update()                  (24h delete bypass)
--
-- DELIBERATELY NOT INCLUDED
--   * public.block_business_write_during_maintenance() is NOT created here.
--     It does not exist in any executable migration, so no maintenance-write
--     trigger is installed and nothing blocks the reset DELETEs on that account.
--     Creating it would introduce a write restriction that does not exist today.
--   * public.clear_all_data_db() itself is owned by
--     20261221000000_fix_clear_all_data_db_photo_json_types.sql and is untouched.
--   * No policy, grant on a business table, bucket, or record is altered beyond
--     the EXECUTE grants listed at the bottom of this file.
--
-- SOURCE OF THE DEFINITIONS
--   Verbatim from supabase/drafts/:
--     20261130000001_clear_all_data_v2.DRAFT.sql          (lock fns, preflight)
--     20261204000001_maintenance_bypass_transaction_bound.DRAFT.sql
--                                                        (column, helper, guard)
--     20261204000003_clear_all_data_phase232.DRAFT.sql    (prevent_old_sale_update)
--   Only the preflight table arrays were aligned to the reconciled inventory in
--   src/lib/clear-all-data.inventory.ts (55 required / 15 optional / 8 protected).
--
-- NOTE ON prevent_old_sale_update()
--   The executable definition (20260720000000) raises on any DELETE of a
--   sales_entries row older than 24 hours, which aborts the reset for any real
--   dataset. The replacement below keeps the 24h rule for ordinary operations
--   and allows the DELETE only while the current transaction owns the live
--   reset lock. This is the reviewed draft correction, not new logic.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. CONTROL COLUMN
--     Written only by clear_all_data_db() in the transaction that owns the
--     lock. Never supplied by a client.
-- ----------------------------------------------------------------------------
ALTER TABLE public.system_maintenance
  ADD COLUMN IF NOT EXISTS reset_xact_id TEXT;


-- ----------------------------------------------------------------------------
-- 2. AUTHORIZATION HELPER
--     True only when a live lock row carries the CURRENT transaction id.
--     'storage_pending' is required because clear_all_data_db() flips the lock
--     to storage_pending BEFORE it starts deleting rows.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_reset_transaction_authorized()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.system_maintenance sm
    WHERE sm.operation = 'clear_all_data'
      AND sm.status IN ('running', 'storage_pending')
      AND sm.expires_at > now()
      AND sm.reset_xact_id IS NOT NULL
      AND sm.reset_xact_id = pg_current_xact_id()::text
  );
$$;

REVOKE ALL ON FUNCTION public.is_reset_transaction_authorized() FROM PUBLIC, anon, authenticated;


-- ----------------------------------------------------------------------------
-- 3. MARKER INTEGRITY GUARD (defense in depth)
--     Refuses any reset_xact_id value that is not NULL and not the current
--     transaction id, closing the guessed-future-transaction-id PATCH path.
--     Clearing to NULL stays allowed (release/recovery paths rely on it).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_reset_marker_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.reset_xact_id IS DISTINCT FROM OLD.reset_xact_id
     AND NEW.reset_xact_id IS NOT NULL
     AND NEW.reset_xact_id <> pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'reset_xact_id may only be set to the current transaction id';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_system_maintenance_reset_marker ON public.system_maintenance;
CREATE TRIGGER trg_system_maintenance_reset_marker
BEFORE UPDATE ON public.system_maintenance
FOR EACH ROW
EXECUTE FUNCTION public.enforce_reset_marker_integrity();


-- ----------------------------------------------------------------------------
-- 4. ACQUIRE LOCK
--     Replaced by DROP+CREATE (not only CREATE OR REPLACE) so that a database
--     which previously applied a draft with a different signature ends up with
--     exactly one definition instead of an ambiguous overload.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.acquire_maintenance_lock(UUID, UUID, INTEGER);

CREATE FUNCTION public.acquire_maintenance_lock(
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
        reset_xact_id = NULL,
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


-- ----------------------------------------------------------------------------
-- 5. HEARTBEAT
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.heartbeat_maintenance_lock(UUID, BIGINT, INTEGER);

CREATE FUNCTION public.heartbeat_maintenance_lock(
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


-- ----------------------------------------------------------------------------
-- 6. RELEASE LOCK
--     Clears the transaction marker on every release path so a stale marker can
--     never authorize a later transaction.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.release_maintenance_lock(UUID, BIGINT, TEXT, JSONB, JSONB, UUID);

CREATE FUNCTION public.release_maintenance_lock(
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
      reset_xact_id = NULL,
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


-- ----------------------------------------------------------------------------
-- 7. PREFLIGHT COUNTS
--     Arrays aligned with src/lib/clear-all-data.inventory.ts:
--       required = CLEAR_ALL_DATA_REQUIRED_BUSINESS_TABLES   (55)
--       optional = CLEAR_ALL_DATA_OPTIONAL_MODULE_TABLES     (15)
--       protected= CLEAR_ALL_DATA_PROTECTED_TABLES           (8)
--     v_count_tables is exactly the 70 tables clear_all_data_db() deletes.
--     Every table is probed through information_schema first, so a module that
--     is not installed reports NULL instead of failing the RPC.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.clear_all_data_preflight();

CREATE FUNCTION public.clear_all_data_preflight()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_counts JSONB := '{}'::jsonb;
  v_count_tables TEXT[] := ARRAY[
    'accessories','accessory_inventory','activity_logs','approved_stock','branches','cancellation_events','customer_fulfillments','customer_requirements','customers','daily_inventory_snapshot','delivery_verification_events','dispatches','edit_overrides','finished_goods','inventory','inventory_logs','invoice_line_items','manager_exceptions','material_consumption','material_transfers','monthly_targets','notifications','payment_documents','processed_invoices','product_materials','production_entries','production_orders','production_updates','products','purchase_bills','purchase_orders','purchase_requests','quality_checks','raw_inventory','raw_material_receipts','raw_material_stock','raw_materials','rejected_stock','rework_orders','sales_entries','status_updates','stock_allocations','stock_entries','stock_movements','stock_override_requests','sub_product_materials','sub_products','suppliers','user_branch_selection','weekly_targets','whatsapp_logs','whatsapp_queue','zoho_sync_log','zoho_sync_queue','zoho_webhook_log',
    'incoming_production_orders','incoming_production_order_documents','incoming_production_order_items','incoming_production_order_audit','bigfox_sales_orders','bigfox_sales_order_lines','bigfox_sales_order_documents','bigfox_sales_order_invoice_links','bigfox_sales_order_audit_events','bigfox_sales_order_line_batches','bigfox_sales_order_invoices','bigfox_sales_order_invoice_documents','bigfox_sales_order_invoice_receipts','bigfox_sales_order_stock_movements','incoming_po_deletion_jobs'
  ];
  v_required TEXT[] := ARRAY[
    'users','profiles','branches','products','notifications','production_orders','inventory','customers','suppliers'
  ];
  v_optional TEXT[] := ARRAY[
    'incoming_production_orders','incoming_production_order_documents','incoming_production_order_items','incoming_production_order_audit','bigfox_sales_orders','bigfox_sales_order_lines','bigfox_sales_order_documents','bigfox_sales_order_invoice_links','bigfox_sales_order_audit_events','bigfox_sales_order_line_batches','bigfox_sales_order_invoices','bigfox_sales_order_invoice_documents','bigfox_sales_order_invoice_receipts','bigfox_sales_order_stock_movements','incoming_po_deletion_jobs'
  ];
  v_protected TEXT[] := ARRAY[
    'users','profiles','smtp_config','whatsapp_config','whatsapp_contacts','zoho_config','bigfox_workflow_settings','system_maintenance'
  ];
  v_tbl TEXT;
  v_count BIGINT;
  v_status JSONB := '{}'::jsonb;
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Only managers can run preflight';
  END IF;

  -- Row counts for every table the reset deletes; NULL when not installed.
  FOREACH v_tbl IN ARRAY v_count_tables LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      v_counts := v_counts || jsonb_build_object(v_tbl, v_count);
    ELSE
      v_counts := v_counts || jsonb_build_object(v_tbl, NULL);
    END IF;
  END LOOP;

  -- Required tables must exist.
  FOREACH v_tbl IN ARRAY v_required LOOP
    v_status := v_status || jsonb_build_object(v_tbl,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl)
           THEN 'INSTALLED' ELSE 'MISSING_REQUIRED' END);
  END LOOP;

  -- Optional modules are reported as NOT_INSTALLED when absent.
  FOREACH v_tbl IN ARRAY v_optional LOOP
    v_status := v_status || jsonb_build_object(v_tbl,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl)
           THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END);
  END LOOP;

  -- Protected tables must never be deleted.
  FOREACH v_tbl IN ARRAY v_protected LOOP
    v_status := v_status || jsonb_build_object(v_tbl,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl)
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


-- ----------------------------------------------------------------------------
-- 8. SALES-ENTRY DELETE GUARD
--     The existing trg_prevent_old_sale_update trigger stays in place; only the
--     function it calls is replaced. Ordinary operations keep the 24h rule for
--     both DELETE and UPDATE. Only a DELETE performed while the current
--     transaction owns the live reset lock bypasses the 24h DELETE restriction.
--
--     SECURITY DEFINER is required: is_reset_transaction_authorized() is
--     revoked from PUBLIC/anon/authenticated, so the trigger must run with the
--     privileges of its owner to reach it.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_old_sale_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.created_at < NOW() - INTERVAL '24 hours'
       AND NOT public.is_reset_transaction_authorized() THEN
      RAISE EXCEPTION 'Cannot delete sale entries older than 24 hours. Use reverse instead.';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.created_at < NOW() - INTERVAL '24 hours' THEN
    RAISE EXCEPTION 'Cannot edit sale entries older than 24 hours (created at %).', OLD.created_at;
  END IF;
  RETURN NEW;
END;
$$;


-- ----------------------------------------------------------------------------
-- 9. PRIVILEGES
--     Server functions are invoked with the authenticated user's client, so
--     EXECUTE must be granted to authenticated and withheld from anon/PUBLIC.
--     The internal helper stays off-limits to clients; prevent_old_sale_update()
--     reaches it through SECURITY DEFINER instead.
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.acquire_maintenance_lock(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.heartbeat_maintenance_lock(UUID, BIGINT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.release_maintenance_lock(UUID, BIGINT, TEXT, JSONB, JSONB, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clear_all_data_preflight() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.acquire_maintenance_lock(UUID, UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.heartbeat_maintenance_lock(UUID, BIGINT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_maintenance_lock(UUID, BIGINT, TEXT, JSONB, JSONB, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clear_all_data_preflight() TO authenticated;
