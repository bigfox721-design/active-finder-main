-- ============================================================================
-- Phase 2.35 — Clear All Data: HISTORY-ONLY reset (D1–D8)
-- Draft only. Do not apply without the Phase 2.35 pre-application gates.
--
-- Scope:
--   * Delete historical / transaction / operational data (47 tables).
--   * Preserve master, config, planning and current-balance tables (17).
--   * D3 = ZERO: set the preserved stock quantities to zero:
--       inventory.quantity
--       accessory_inventory.stock_qty
--       raw_inventory.quantity
--       raw_material_stock.quantity
--   * No DDL. No trigger/RLS/function redesign. B1 retained.
--   * QC live types (confirmed): photo_before TEXT, photo_after TEXT,
--     photo_rejection JSONB. The Phase 2.32 CASE block is retained verbatim.
--   * Every storage path is captured BEFORE storage_manifest persistence.
--   * accounts-documents and avatars are preserved (never deleted).
--
-- B1: prevent_old_sale_update() is retained (transaction-bound DELETE bypass).
-- B2: not applicable in history-only scope because raw_materials is preserved.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.clear_all_data_db(p_operation_id UUID, p_fencing_token BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lock UUID;

  -- Historical / transaction tables. Order is FK-safe and is also used for
  -- locking and post-reset emptiness verification.
  v_delete TEXT[] := ARRAY[
    'notifications','activity_logs','status_updates','edit_overrides',
    'whatsapp_logs','whatsapp_queue',
    'zoho_webhook_log','zoho_sync_queue','zoho_sync_log',
    'invoice_line_items','processed_invoices','manager_exceptions','stock_override_requests',
    'incoming_production_order_audit','incoming_production_order_documents','incoming_production_order_items','incoming_production_orders',
    'bigfox_sales_order_audit_events','bigfox_sales_order_invoice_links','bigfox_sales_order_documents','bigfox_sales_order_lines','bigfox_sales_orders',
    'stock_movements','delivery_verification_events','payment_documents','cancellation_events','stock_allocations','dispatches',
    'rework_orders','material_consumption','quality_checks','production_updates','sales_entries','customer_fulfillments',
    'rejected_stock','approved_stock','finished_goods','production_orders','production_entries',
    'daily_inventory_snapshot','inventory_logs','material_transfers','raw_material_receipts',
    'stock_entries',
    'purchase_bills','purchase_orders','purchase_requests'
  ];

  -- Preserved tables. Presence and row-count stability are verified.
  v_preserve TEXT[] := ARRAY[
    'branches','products','sub_products','accessories','raw_materials','suppliers','customers',
    'product_materials','sub_product_materials','user_branch_selection',
    'inventory','accessory_inventory','raw_inventory','raw_material_stock',
    'weekly_targets','monthly_targets','customer_requirements'
  ];

  -- These must exist. users/profiles must remain non-empty.
  v_present TEXT[] := ARRAY['users','profiles','branches','products'];

  v_tbl TEXT;
  v_count BIGINT;
  v_before BIGINT;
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

  -- Bind the maintenance bypass to THIS database transaction before the first
  -- business write. The helper honours only the current transaction id.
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
  FOREACH v_tbl IN ARRAY v_present LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      RAISE EXCEPTION 'Required table missing: %', v_tbl;
    END IF;
  END LOOP;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.clear_all_data_storage_targets (
    bucket TEXT NOT NULL,
    path   TEXT NOT NULL,
    PRIMARY KEY (bucket, path)
  ) ON COMMIT DROP;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.clear_all_data_preserved_counts (
    table_name TEXT PRIMARY KEY,
    row_count  BIGINT NOT NULL
  ) ON COMMIT DROP;

  -- Lock every table this transaction will read, zero, or delete.
  FOREACH v_tbl IN ARRAY v_delete LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', v_tbl);
    END IF;
  END LOOP;

  FOREACH v_tbl IN ARRAY v_preserve LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', v_tbl);
    END IF;
  END LOOP;

  -- Capture preserved row counts before any zeroing/deletion.
  FOREACH v_tbl IN ARRAY v_preserve LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      INSERT INTO pg_temp.clear_all_data_preserved_counts (table_name, row_count)
      VALUES (v_tbl, v_count);
    END IF;
  END LOOP;

  -- ==========================================================================
  -- Storage capture — MUST complete before storage_manifest is persisted.
  -- Only exact objects owned by the records being deleted are captured.
  -- ==========================================================================

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'incoming_production_order_documents'
  ) THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT storage_bucket, storage_path
    FROM public.incoming_production_order_documents
    WHERE storage_bucket = 'incoming-production-orders'
      AND storage_path IS NOT NULL
      AND btrim(storage_path) <> ''
      AND storage_path !~ '(^|/)\.\.(/|$)'
      AND storage_path !~ '[?#]'
    ON CONFLICT DO NOTHING;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'bigfox_sales_order_documents'
  ) THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT storage_bucket, storage_path
    FROM public.bigfox_sales_order_documents
    WHERE storage_bucket = 'bigfox-sales-orders'
      AND storage_path IS NOT NULL
      AND btrim(storage_path) <> ''
      AND storage_path !~ '(^|/)\.\.(/|$)'
      AND storage_path !~ '[?#]'
    ON CONFLICT DO NOTHING;
  END IF;

  -- QC photos. Live column types (confirmed): photo_before TEXT,
  -- photo_after TEXT, photo_rejection JSONB. The Phase 2.32 CASE is retained
  -- verbatim. No TEXT/JSONB COALESCE is used for photo_before/photo_after.
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'quality_checks'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'quality_checks' AND column_name = 'photo_before'
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'quality_checks' AND column_name = 'photo_after'
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'quality_checks' AND column_name = 'photo_rejection'
    ) THEN
      RAISE EXCEPTION 'Required QC photo columns missing on public.quality_checks';
    END IF;

    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(
           CASE
             WHEN photo_before IS NULL OR btrim(photo_before) = '' THEN '[]'::jsonb
             WHEN btrim(photo_before) LIKE '[%' THEN photo_before::jsonb
             ELSE jsonb_build_array(photo_before)
           END
         ) AS u
    WHERE u LIKE '%/qc-photos/%'
    ON CONFLICT DO NOTHING;

    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(
           CASE
             WHEN photo_after IS NULL OR btrim(photo_after) = '' THEN '[]'::jsonb
             WHEN btrim(photo_after) LIKE '[%' THEN photo_after::jsonb
             ELSE jsonb_build_array(photo_after)
           END
         ) AS u
    WHERE u LIKE '%/qc-photos/%'
    ON CONFLICT DO NOTHING;

    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_rejection, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%'
    ON CONFLICT DO NOTHING;
  END IF;

  -- Supplier invoice files. Stored value may be a full storage URL or, as a
  -- fallback, a raw object key. Upload path includes the bucket name as a
  -- folder, e.g. supplier-invoices/<purchase_order_id>/<file>.
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'purchase_bills'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'purchase_bills' AND column_name = 'invoice_document_url'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'purchase_orders'
  ) THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'supplier-invoices', s.path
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
      AND EXISTS (SELECT 1 FROM public.purchase_orders po WHERE po.id = s.purchase_order_id)
    ON CONFLICT DO NOTHING;
  END IF;

  -- Proforma invoice files. Object key shape:
  -- proforma-invoices/<purchase_order_id>/pi-<file>.
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'purchase_orders'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'purchase_orders' AND column_name = 'proforma_invoice_url'
  ) THEN
    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'proforma-invoices', s.path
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
      AND s.path !~ '(^|/)\.\.(/|$)'
    ON CONFLICT DO NOTHING;
  END IF;

  -- Persist the manifest only after every capture above has completed.
  UPDATE public.system_maintenance
  SET storage_manifest = COALESCE((
        SELECT jsonb_agg(jsonb_build_object('bucket', bucket, 'path', path))
        FROM (
          SELECT DISTINCT bucket, path
          FROM pg_temp.clear_all_data_storage_targets
        ) d
      ), '[]'::jsonb),
      status = 'storage_pending',
      database_reset_complete = true,
      database_reset_at = now()
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token;

  -- Record optional module status (unchanged architecture).
  UPDATE public.system_maintenance
  SET details = COALESCE(details, '{}'::jsonb) || jsonb_build_object(
    'optional_modules', jsonb_build_object(
      'incoming_production_orders', CASE WHEN EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'incoming_production_orders'
      ) THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END,
      'bigfox_sales_orders', CASE WHEN EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'bigfox_sales_orders'
      ) THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END
    )
  )
  WHERE operation_id = p_operation_id
    AND fencing_token = p_fencing_token;

  -- ==========================================================================
  -- D3 = ZERO. Preserve the balance tables and their rows; zero the stock
  -- quantity columns. This runs before inventory_logs is deleted so that any
  -- log rows produced by the inventory UPDATE trigger are removed below.
  -- ==========================================================================

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'inventory'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'inventory' AND column_name = 'quantity'
    ) THEN
      RAISE EXCEPTION 'Required column missing: inventory.quantity';
    END IF;
    EXECUTE 'UPDATE public.inventory SET quantity = 0 WHERE quantity IS DISTINCT FROM 0';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'accessory_inventory'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'accessory_inventory' AND column_name = 'stock_qty'
    ) THEN
      RAISE EXCEPTION 'Required column missing: accessory_inventory.stock_qty';
    END IF;
    EXECUTE 'UPDATE public.accessory_inventory SET stock_qty = 0 WHERE stock_qty IS DISTINCT FROM 0';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'raw_inventory'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'raw_inventory' AND column_name = 'quantity'
    ) THEN
      RAISE EXCEPTION 'Required column missing: raw_inventory.quantity';
    END IF;
    EXECUTE 'UPDATE public.raw_inventory SET quantity = 0 WHERE quantity IS DISTINCT FROM 0';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'raw_material_stock'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'raw_material_stock' AND column_name = 'quantity'
    ) THEN
      RAISE EXCEPTION 'Required column missing: raw_material_stock.quantity';
    END IF;
    EXECUTE 'UPDATE public.raw_material_stock SET quantity = 0 WHERE quantity IS DISTINCT FROM 0';
  END IF;

  -- ==========================================================================
  -- Deletion phases. Only historical/transaction tables are touched.
  -- ==========================================================================

  -- Phase 1: logs, queues, notifications.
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

  -- Phase 2: invoice processing and approval history.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='invoice_line_items') THEN
    EXECUTE 'DELETE FROM public.invoice_line_items WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='processed_invoices') THEN
    EXECUTE 'DELETE FROM public.processed_invoices WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='manager_exceptions') THEN
    EXECUTE 'DELETE FROM public.manager_exceptions WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_override_requests') THEN
    EXECUTE 'DELETE FROM public.stock_override_requests WHERE TRUE';
  END IF;

  -- Phase 3: incoming production orders (children first, revisions before roots).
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

  -- Phase 4: BigFox sales orders (children first, non-roots before roots).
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

  -- Phase 5: dispatch, delivery, payment and allocation history.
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

  -- Phase 6: production, QC, sales and finished-goods history.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rework_orders') THEN
    EXECUTE 'DELETE FROM public.rework_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='material_consumption') THEN
    EXECUTE 'DELETE FROM public.material_consumption WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='quality_checks') THEN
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

  -- Phase 7: inventory movement history.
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

  -- Phase 8: daily stock entries.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='stock_entries') THEN
    EXECUTE 'DELETE FROM public.stock_entries WHERE TRUE';
  END IF;

  -- Phase 9: purchasing transactions (bills before POs before requests).
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_bills') THEN
    EXECUTE 'DELETE FROM public.purchase_bills WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders') THEN
    EXECUTE 'DELETE FROM public.purchase_orders WHERE TRUE';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_requests') THEN
    EXECUTE 'DELETE FROM public.purchase_requests WHERE TRUE';
  END IF;

  -- ==========================================================================
  -- Post-reset verification.
  -- ==========================================================================

  -- Historical tables must be empty.
  FOREACH v_tbl IN ARRAY v_delete LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      IF v_count > 0 THEN
        RAISE EXCEPTION 'Verification failed: % not empty', v_tbl;
      END IF;
    END IF;
  END LOOP;

  -- Preserved tables must still exist with unchanged row counts.
  FOREACH v_tbl IN ARRAY v_preserve LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      SELECT row_count INTO v_before
      FROM pg_temp.clear_all_data_preserved_counts
      WHERE table_name = v_tbl;
      IF v_before IS NULL THEN
        RAISE EXCEPTION 'Verification failed: missing pre-count for preserved table %', v_tbl;
      END IF;
      IF v_count <> v_before THEN
        RAISE EXCEPTION 'Verification failed: % row count changed from % to %', v_tbl, v_before, v_count;
      END IF;
    END IF;
  END LOOP;

  -- D3: preserved balance quantities must be zero.
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'inventory'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.inventory WHERE quantity IS DISTINCT FROM 0' INTO v_count;
    IF v_count > 0 THEN
      RAISE EXCEPTION 'Verification failed: inventory.quantity is not zero for % row(s)', v_count;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'accessory_inventory'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.accessory_inventory WHERE stock_qty IS DISTINCT FROM 0' INTO v_count;
    IF v_count > 0 THEN
      RAISE EXCEPTION 'Verification failed: accessory_inventory.stock_qty is not zero for % row(s)', v_count;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'raw_inventory'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.raw_inventory WHERE quantity IS DISTINCT FROM 0' INTO v_count;
    IF v_count > 0 THEN
      RAISE EXCEPTION 'Verification failed: raw_inventory.quantity is not zero for % row(s)', v_count;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'raw_material_stock'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.raw_material_stock WHERE quantity IS DISTINCT FROM 0' INTO v_count;
    IF v_count > 0 THEN
      RAISE EXCEPTION 'Verification failed: raw_material_stock.quantity is not zero for % row(s)', v_count;
    END IF;
  END IF;

  -- Preserve user and profile records.
  IF NOT EXISTS (SELECT 1 FROM public.users) THEN
    RAISE EXCEPTION 'Verification failed: users were removed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles) THEN
    RAISE EXCEPTION 'Verification failed: profiles were removed';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Historical business data cleared; master data and current balances preserved with quantities zeroed',
    'storage_manifest', (
      SELECT storage_manifest
      FROM public.system_maintenance
      WHERE operation_id = p_operation_id
        AND fencing_token = p_fencing_token
    )
  );
END;
$$;

-- ============================================================================
-- B1 (Phase 2.32) — retained unchanged.
--
-- Ordinary operations keep the original 24-hour protection for both DELETE
-- and UPDATE. Only a DELETE performed while
-- public.is_reset_transaction_authorized() is true (the current transaction
-- owns the live reset lock) may bypass the 24-hour DELETE restriction.
-- The UPDATE branch is unchanged and the trigger remains enabled.
-- ============================================================================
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
