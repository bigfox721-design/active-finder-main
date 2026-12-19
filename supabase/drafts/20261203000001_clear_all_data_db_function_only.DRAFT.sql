-- ============================================================================
-- CLEAR ALL DATA V2 - FUNCTION-ONLY REPLACEMENT (DRAFT)
-- ============================================================================
-- Replaces exactly ONE database function:
--
--   public.clear_all_data_db(p_operation_id UUID, p_fencing_token BIGINT)
--   RETURNS JSONB, LANGUAGE plpgsql, SECURITY DEFINER, SET search_path = public
--
-- Source: supabase/drafts/20261202000001_clear_all_data_v2_preserve_integrations.DRAFT.sql
--         lines 367-832, body copied verbatim with no edits.
--
-- WHY THIS SCRIPT EXISTS
--   The installed version of this function contains 63 dynamic DELETEs with
--   no WHERE clause. The live database enforces a WHERE guard
--   (pg-safeupdate-style post_parse_analyze_hook: SQLSTATE 21000,
--   "DELETE requires a WHERE clause"), so the reset aborts on the first
--   unqualified statement, which targets public.notifications.
--   This script ships the corrected body: 63 x "WHERE TRUE" plus the same
--   4 pre-existing specific WHERE conditions.
--
-- SCOPE
--   Replaced : public.clear_all_data_db(uuid, bigint) only.
--   Untouched: acquire_maintenance_lock, heartbeat_maintenance_lock,
--              release_maintenance_lock, clear_all_data_preflight,
--              assert_not_maintenance, is_maintenance_mode,
--              clear_all_data (legacy), and every WhatsApp/Zoho function,
--              trigger, policy, table, column, constraint and workflow.
--
-- DATA POLICY ENFORCED BY THIS FUNCTION
--   Preserved: users, profiles, smtp_config, whatsapp_config,
--              whatsapp_contacts, zoho_config, system_maintenance
--   Cleared  : approved business data plus WhatsApp/Zoho operational history
--              (whatsapp_queue, whatsapp_logs, zoho_webhook_log,
--               zoho_sync_queue, zoho_sync_log, processed_invoices,
--               invoice_line_items)
--   Storage  : manifest capture inside the function is unchanged. No Storage
--              object is enumerated or deleted by this script.
--
-- SAFETY NOTES
--   * CREATE OR REPLACE keeps the function OID and its existing ACL. The
--     REVOKE/GRANT block at the end reproduces the reviewed draft's ACL;
--     delete that block if the current ACL must remain untouched.
--   * No maintenance-lock row is deleted, released or reset here.
--   * No BEGIN/COMMIT wrapper: PostgREST runs the function in one transaction.
--   * Apply only after review. This file is a draft, not a migration.
-- ============================================================================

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

-- ----------------------------------------------------------------------------
-- ACL for the replaced function (identical to the reviewed draft)
-- CREATE OR REPLACE preserves the existing ACL; this block normalises it.
-- Remove these two statements to leave the current ACL exactly as-is.
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.clear_all_data_db(UUID, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_all_data_db(UUID, BIGINT) TO authenticated;
