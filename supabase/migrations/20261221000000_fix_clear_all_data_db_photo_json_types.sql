-- ============================================================================
-- Clear All Data database reset: full business-table coverage, FK-safe
-- deletion order, and TEXT/JSONB-safe Storage manifest capture.
--
-- Replaces only public.clear_all_data_db(p_operation_id UUID, p_fencing_token BIGINT).
-- Preserves:
--   * RETURNS JSONB, LANGUAGE plpgsql, SECURITY DEFINER, SET search_path = public
--   * manager + system_maintenance lock/fencing validation and transaction-bound
--     reset marker (reset_xact_id)
--   * storage manifest persistence, database_reset_complete = true, and the
--     ok/message/storage_manifest JSON response
--   * protected tables (users, profiles, config tables) untouched
--
-- Inventory alignment:
--   * v_required matches CLEAR_ALL_DATA_REQUIRED_BUSINESS_TABLES (55 tables).
--   * v_optional matches CLEAR_ALL_DATA_OPTIONAL_MODULE_TABLES (15 tables),
--     including the BigFox invoice/batch tables and incoming_po_deletion_jobs.
--   * user_branch_selection is listed as required by the TypeScript inventory
--     but is not created by any executable migration (draft-only incoming-PO
--     module). Its absence is tolerated and it is deleted when installed.
--   * manager_exceptions is listed as required by the TypeScript inventory and
--     created by 20260905000015, but that migration has not run on every
--     deployment. Its absence is tolerated for the same reason and it is
--     deleted when installed.
--   * bigfox_workflow_settings is configuration and is protected/not deleted.
--
-- Storage capture:
--   * Every Storage target is captured before storage_manifest is persisted.
--   * QC photo values may be TEXT or JSONB and can contain raw paths, URLs,
--     JSON array text, JSONB arrays, JSONB scalar strings, or percent-encoded
--     URL paths. Normalization mirrors extractQcPhotoPath() in
--     src/lib/clear-all-data.functions.ts.
--   * BigFox invoice documents, incoming-PO deletion outbox paths, incoming-PO
--     baseline/final document paths, and BigFox original PDF paths are captured.
--   * purchase_bills.invoice_document_url -> supplier-invoices and
--     purchase_orders.proforma_invoice_url -> proforma-invoices are captured
--     (both buckets are already in BUSINESS_BUCKETS).
--   * Not captured: dispatches.invoice_document_url,
--     dispatches.eway_bill_document_url, dispatches.signed_triplicate_invoice_url
--     and payment_documents.document_url. No Storage bucket for them exists
--     anywhere in this codebase, so there is no bucket to capture them into;
--     their objects are therefore reported as preservedUnknown, not deleted.
--
-- Note: maintenance lock/heartbeat/release functions, the reset-marker helpers,
-- clear_all_data_preflight, and the sales_entries delete bypass are separate
-- executable-migration prerequisites and are not created by this migration.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.clear_all_data_db(p_operation_id UUID, p_fencing_token BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lock UUID;
  v_required TEXT[] := ARRAY[
    'accessories','accessory_inventory','activity_logs','approved_stock','branches','cancellation_events','customer_fulfillments','customer_requirements','customers','daily_inventory_snapshot','delivery_verification_events','dispatches','edit_overrides','finished_goods','inventory','inventory_logs','invoice_line_items','manager_exceptions','material_consumption','material_transfers','monthly_targets','notifications','payment_documents','processed_invoices','product_materials','production_entries','production_orders','production_updates','products','purchase_bills','purchase_orders','purchase_requests','quality_checks','raw_inventory','raw_material_receipts','raw_material_stock','raw_materials','rejected_stock','rework_orders','sales_entries','status_updates','stock_allocations','stock_entries','stock_movements','stock_override_requests','sub_product_materials','sub_products','suppliers','user_branch_selection','weekly_targets','whatsapp_logs','whatsapp_queue','zoho_sync_log','zoho_sync_queue','zoho_webhook_log'
  ];
  v_optional TEXT[] := ARRAY[
    'incoming_production_orders','incoming_production_order_documents','incoming_production_order_items','incoming_production_order_audit',
    'bigfox_sales_orders','bigfox_sales_order_lines','bigfox_sales_order_documents','bigfox_sales_order_invoice_links','bigfox_sales_order_audit_events',
    'bigfox_sales_order_line_batches','bigfox_sales_order_invoices','bigfox_sales_order_invoice_documents','bigfox_sales_order_invoice_receipts','bigfox_sales_order_stock_movements',
    'incoming_po_deletion_jobs'
  ];
  v_tbl TEXT;
  v_count BIGINT;
  v_qc_candidate RECORD;
  v_qc_value TEXT;
  v_qc_path TEXT;
  v_qc_encoded TEXT;
  v_qc_bytes BYTEA;
  v_qc_pos INT;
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

  -- Bind the maintenance bypass to THIS database transaction.
  -- The trigger helper only honours a marker that equals the current
  -- transaction id, so the value cannot be replayed by a later transaction
  -- and cannot be supplied by a client. Runs before the first business write.
  UPDATE public.system_maintenance
  SET reset_xact_id = pg_current_xact_id()::text
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token
    AND status = 'running'
    AND expires_at > now();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Maintenance lock is not held by this operation';
  END IF;

  -- Required table validation before any destructive statement.
  -- user_branch_selection is required by the TS inventory but is only created
  -- by a draft migration; tolerate its absence until an executable migration
  -- creates it, and delete it conditionally when installed.
  -- manager_exceptions is required by the TS inventory and created by
  -- 20260905000015, which has not run on every deployment; tolerate its
  -- absence so the reset can proceed when there is nothing to delete. Its
  -- LOCK, DELETE and post-reset emptiness checks are all IF EXISTS guarded,
  -- so it is still handled normally whenever it is installed.
  FOREACH v_tbl IN ARRAY v_required LOOP
    IF v_tbl IN ('user_branch_selection', 'manager_exceptions') THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl) THEN
      RAISE EXCEPTION 'Required table missing: %', v_tbl;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='users') THEN
    RAISE EXCEPTION 'Required table missing: users';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='profiles') THEN
    RAISE EXCEPTION 'Required table missing: profiles';
  END IF;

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
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_po_deletion_jobs') THEN
    EXECUTE 'LOCK TABLE public.incoming_po_deletion_jobs IN ACCESS EXCLUSIVE MODE';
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
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_line_batches') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_line_batches IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoices') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_invoices IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_documents') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_invoice_documents IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_receipts') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_invoice_receipts IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_stock_movements') THEN
    EXECUTE 'LOCK TABLE public.bigfox_sales_order_stock_movements IN ACCESS EXCLUSIVE MODE';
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
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='invoice_line_items') THEN EXECUTE 'LOCK TABLE public.invoice_line_items IN ACCESS EXCLUSIVE MODE'; END IF;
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

  -- ==========================================================================
  -- Capture Storage paths BEFORE any rows are deleted and BEFORE the manifest
  -- is persisted. All sources are deduplicated when the manifest is built.
  -- ==========================================================================
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'incoming_production_order_documents') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT btrim(storage_bucket), btrim(storage_path)
    FROM public.incoming_production_order_documents
    WHERE storage_bucket IS NOT NULL
      AND btrim(storage_bucket) <> ''
      AND storage_path IS NOT NULL
      AND btrim(storage_path) <> '';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'incoming_production_orders')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'incoming_production_orders' AND column_name = 'baseline_storage_path') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT 'incoming-production-orders', btrim(baseline_storage_path)
    FROM public.incoming_production_orders
    WHERE baseline_storage_path IS NOT NULL
      AND btrim(baseline_storage_path) <> '';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'incoming_po_deletion_jobs') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT btrim(j.bucket), btrim(p.value)
    FROM public.incoming_po_deletion_jobs j
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE
        WHEN j.paths IS NULL OR btrim(j.paths::text) = '' THEN '[]'::jsonb
        WHEN left(btrim(j.paths::text), 1) = '[' THEN btrim(j.paths::text)::jsonb
        WHEN left(btrim(j.paths::text), 1) = '"' AND right(btrim(j.paths::text), 1) = '"'
          THEN jsonb_build_array(trim(both '"' from btrim(j.paths::text)))
        ELSE jsonb_build_array(btrim(j.paths::text))
      END
    ) AS p(value)
    WHERE j.bucket IS NOT NULL
      AND btrim(j.bucket) <> ''
      AND p.value IS NOT NULL
      AND btrim(p.value) <> '';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'bigfox_sales_order_documents') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT btrim(storage_bucket), btrim(storage_path)
    FROM public.bigfox_sales_order_documents
    WHERE storage_bucket IS NOT NULL
      AND btrim(storage_bucket) <> ''
      AND storage_path IS NOT NULL
      AND btrim(storage_path) <> '';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'bigfox_sales_orders')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bigfox_sales_orders' AND column_name = 'original_pdf_bucket')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bigfox_sales_orders' AND column_name = 'original_pdf_path') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT
      COALESCE(NULLIF(btrim(original_pdf_bucket), ''), 'bigfox-sales-orders'),
      btrim(original_pdf_path)
    FROM public.bigfox_sales_orders
    WHERE original_pdf_path IS NOT NULL
      AND btrim(original_pdf_path) <> '';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'bigfox_sales_order_invoice_documents') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT btrim(storage_bucket), btrim(storage_path)
    FROM public.bigfox_sales_order_invoice_documents
    WHERE storage_bucket IS NOT NULL
      AND btrim(storage_bucket) <> ''
      AND storage_path IS NOT NULL
      AND btrim(storage_path) <> '';
  END IF;

  -- QC photos. Live columns may be TEXT or JSONB. Normalize every value to a
  -- text candidate, mirroring extractQcPhotoPath():
  --   * raw path (non-URL): requires '/' and a 2-5 char extension; no decode
  --   * URL: requires /storage/v1/object/public/qc-photos/<path>; path is
  --     percent-decoded (decodeURIComponent equivalent) before the checks
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'quality_checks') THEN
    FOR v_qc_candidate IN
      SELECT btrim(expanded.value) AS photo_value
      FROM public.quality_checks q
      CROSS JOIN LATERAL (
        SELECT btrim(q.photo_before::text) AS v
        UNION ALL
        SELECT btrim(q.photo_after::text) AS v
        UNION ALL
        SELECT btrim(q.photo_rejection::text) AS v
      ) raw
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE
          WHEN raw.v IS NULL OR raw.v = '' THEN '[]'::jsonb
          WHEN left(raw.v, 1) = '[' THEN raw.v::jsonb
          WHEN left(raw.v, 1) = '"' AND right(raw.v, 1) = '"'
            THEN jsonb_build_array(trim(both '"' from raw.v))
          ELSE jsonb_build_array(raw.v)
        END
      ) AS expanded(value)
      WHERE expanded.value IS NOT NULL
        AND btrim(expanded.value) <> ''
    LOOP
      v_qc_value := v_qc_candidate.photo_value;
      v_qc_path := NULL;

      IF v_qc_value ~ '^https?://' THEN
        v_qc_encoded := substring(
          regexp_replace(v_qc_value, '[?#].*$', '')
          FROM '/storage/v1/object/public/qc-photos/(.+)$'
        );
        IF v_qc_encoded IS NOT NULL THEN
          BEGIN
            v_qc_pos := 1;
            v_qc_bytes := ''::bytea;
            WHILE v_qc_pos <= length(v_qc_encoded) LOOP
              IF substr(v_qc_encoded, v_qc_pos, 1) = '%' THEN
                IF substr(v_qc_encoded, v_qc_pos + 1, 2) ~ '^[0-9A-Fa-f]{2}$' THEN
                  v_qc_bytes := v_qc_bytes || decode(substr(v_qc_encoded, v_qc_pos + 1, 2), 'hex');
                  v_qc_pos := v_qc_pos + 3;
                ELSE
                  RAISE EXCEPTION 'Invalid percent-encoding';
                END IF;
              ELSE
                v_qc_bytes := v_qc_bytes || convert_to(substr(v_qc_encoded, v_qc_pos, 1), 'UTF8');
                v_qc_pos := v_qc_pos + 1;
              END IF;
            END LOOP;
            v_qc_path := convert_from(v_qc_bytes, 'UTF8');
          EXCEPTION WHEN others THEN
            v_qc_path := NULL;
          END;
        END IF;
      ELSE
        v_qc_path := v_qc_value;
      END IF;

      IF v_qc_path IS NOT NULL
         AND position('/' in v_qc_path) > 0
         AND v_qc_path ~ '\.\w{2,5}$' THEN
        INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
        VALUES ('qc-photos', v_qc_path);
      END IF;
    END LOOP;
  END IF;

  -- Supplier invoice documents. The stored value may be a full public URL or a
  -- raw object key. Upload path is supplier-invoices/<purchase_order_id>/<file>
  -- and that same string is the object key inside the bucket, so the captured
  -- path keeps the bucket-name prefix: listAllObjects('supplier-invoices')
  -- returns it exactly that way, which is what the cleanup matches against.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_bills')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='purchase_bills' AND column_name='invoice_document_url')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT 'supplier-invoices', s.path
    FROM (
      SELECT
        b.purchase_order_id,
        CASE
          WHEN btrim(b.invoice_document_url) ~* '^https?://'
            THEN (regexp_match(
                   split_part(btrim(b.invoice_document_url), '?', 1),
                   '/storage/v1/object/(public|sign)/supplier-invoices/(.+)$'
                 ))[2]
          ELSE btrim(b.invoice_document_url)
        END AS path
      FROM public.purchase_bills b
      WHERE b.invoice_document_url IS NOT NULL
        AND btrim(b.invoice_document_url) <> ''
    ) s
    WHERE s.path ~ '^supplier-invoices/[0-9a-fA-F-]{36}/[^/?#]+$'
      AND split_part(s.path, '/', 2) = s.purchase_order_id::text
      AND s.path !~ '(^|/)\.\.(/|$)'
      AND EXISTS (SELECT 1 FROM public.purchase_orders po WHERE po.id = s.purchase_order_id);
  END IF;

  -- Proforma invoice documents. Object key shape:
  -- proforma-invoices/<purchase_order_id>/pi-<file>.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='purchase_orders' AND column_name='proforma_invoice_url') THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT DISTINCT 'proforma-invoices', s.path
    FROM (
      SELECT
        po.id AS purchase_order_id,
        CASE
          WHEN btrim(po.proforma_invoice_url) ~* '^https?://'
            THEN (regexp_match(
                   split_part(btrim(po.proforma_invoice_url), '?', 1),
                   '/storage/v1/object/(public|sign)/proforma-invoices/(.+)$'
                 ))[2]
          ELSE btrim(po.proforma_invoice_url)
        END AS path
      FROM public.purchase_orders po
      WHERE po.proforma_invoice_url IS NOT NULL
        AND btrim(po.proforma_invoice_url) <> ''
    ) s
    WHERE s.path ~ '^proforma-invoices/[0-9a-fA-F-]{36}/pi-[^/?#]+$'
      AND split_part(s.path, '/', 2) = s.purchase_order_id::text
      AND s.path !~ '(^|/)\.\.(/|$)';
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

  -- Persist manifest in the same transaction, after every capture completes.
  UPDATE public.system_maintenance
  SET storage_manifest = COALESCE((
        SELECT jsonb_agg(jsonb_build_object('bucket', bucket, 'path', path))
        FROM (
          SELECT DISTINCT bucket, path
          FROM pg_temp.clear_all_data_storage_targets
          WHERE bucket IS NOT NULL
            AND btrim(bucket) <> ''
            AND path IS NOT NULL
            AND btrim(path) <> ''
        ) d
      ), '[]'::jsonb),
      status = 'storage_pending',
      database_reset_complete = true,
      database_reset_at = now()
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
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'invoice_line_items'
  ) THEN
    EXECUTE 'DELETE FROM public.invoice_line_items WHERE TRUE';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'processed_invoices'
  ) THEN
    EXECUTE 'DELETE FROM public.processed_invoices WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='manager_exceptions') THEN
    EXECUTE 'DELETE FROM public.manager_exceptions WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_override_requests') THEN
    EXECUTE 'DELETE FROM public.stock_override_requests WHERE TRUE';
  END IF;

  -- Phase 2: Incoming Production Orders (must run before BigFox invoice/receipt
  -- deletes so the BigFox sync triggers see no linked incoming order).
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
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='incoming_po_deletion_jobs') THEN
    EXECUTE 'DELETE FROM public.incoming_po_deletion_jobs WHERE TRUE';
  END IF;

  -- Phase 3: BigFox Sales Orders, invoices, documents, receipts, stock movements
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_audit_events') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_audit_events WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_stock_movements') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_stock_movements WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_receipts') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_invoice_receipts WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_documents') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_invoice_documents WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoices') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_invoices WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_invoice_links') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_invoice_links WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='bigfox_sales_order_line_batches') THEN
    EXECUTE 'DELETE FROM public.bigfox_sales_order_line_batches WHERE TRUE';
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

  -- Phase 5: Production, QC, finished goods, sales
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rework_orders') THEN
    EXECUTE 'DELETE FROM public.rework_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_consumption') THEN
    EXECUTE 'DELETE FROM public.material_consumption WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_fulfillments') THEN
    EXECUTE 'DELETE FROM public.customer_fulfillments WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_updates') THEN
    EXECUTE 'DELETE FROM public.production_updates WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sales_entries') THEN
    EXECUTE 'DELETE FROM public.sales_entries WHERE TRUE';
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
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='quality_checks') THEN
    EXECUTE 'DELETE FROM public.quality_checks WHERE TRUE';
  END IF;

  -- Phase 6: Inventory and purchasing
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='daily_inventory_snapshot') THEN
    EXECUTE 'DELETE FROM public.daily_inventory_snapshot WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='inventory_logs') THEN
    EXECUTE 'DELETE FROM public.inventory_logs WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_transfers') THEN
    EXECUTE 'DELETE FROM public.material_transfers WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_bills') THEN
    EXECUTE 'DELETE FROM public.purchase_bills WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='raw_material_receipts') THEN
    EXECUTE 'DELETE FROM public.raw_material_receipts WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders') THEN
    EXECUTE 'DELETE FROM public.purchase_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_requests') THEN
    EXECUTE 'DELETE FROM public.purchase_requests WHERE TRUE';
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

  -- Phase 8: Customer requirements, products, BOM, materials, accessories
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_requirements') THEN
    EXECUTE 'DELETE FROM public.customer_requirements WHERE TRUE';
  END IF;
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

  -- Phase 9: Customers and suppliers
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

  -- Post-reset verification: protected/user-visible required tables must exist.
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
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=v_tbl) THEN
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
