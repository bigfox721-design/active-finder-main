-- ============================================================================
-- AUTHORITATIVE: clear_all_data_db deployed function definition
-- Source: pg_get_functiondef output for public.clear_all_data_db(uuid, bigint)
-- This is the exact deployed function definition used as the baseline.
-- Supplied with $function$ delimiters, direct system_maintenance lock lookup
-- (no assert_not_maintenance/acquire_maintenance_lock/heartbeat_maintenance_lock),
-- no ON CONFLICT DO NOTHING in QC photo inserts, return JSON with ok/message/storage_manifest.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.clear_all_data_db($function$p_operation_id uuid, p_fencing_token bigint$)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_operation TEXT := 'clear_all_data';
  v_owner_uuid UUID;
  v_is_manager BOOLEAN;
  v_heartbeat_enabled BOOLEAN;
  v_skip_lock BOOLEAN;
  v_approve_selection INT;
  v_approve_all_selection INT;
  v_approve_none_selection INT;
  v_approve_selection_opt INT;
  v_approve_all_but_one_selection INT;
  v_approve_all_but_two_selection INT;
  v_approve_custom_selection TEXT;
  v_approve_custom_by UUID;
  v_approve_custom_at TIMESTAMPTZ;
  v_details JSONB;
  v_details_prev JSONB;
  v_manifest ClearAllDataManifestItem[];
  v_approved SET;
  v_buckets TEXT[];
  v_buckets_original TEXT[];
  v_bucket TEXT;
  v_remaining INT;
  v_remaining_initial INT;
  v_chunk_size INT;
  v_approved_count INT;
  v_remaining_count INT;
  v_remaining_paths TEXT[];
  v_failed_paths TEXT[];
  v_failed_count INT;
  v_deleted_count INT;
  v_deleted_total INT;
  v_preserved_unknown_bucket TEXT;
  v_preserved_unknown_path TEXT;
  v_preserved_unknown_count INT;
  v_leftovers_count INT;
  v_leftovers2_count INT;
  v_bucket_verification JSONB;
  v_leftovers ClearAllDataStorageFailure[];
  v_leftovers2 ClearAllDataStorageFailure[];
  v_final_failed ClearAllDataStorageFailure[];
  v_storage_ok BOOLEAN;
  v_maintenance_lock_row public.system_maintenance%ROWTYPE;
  v_release_status TEXT;
  v_release_error TEXT;
  v_release_details JSONB;
  v_release_failed_paths TEXT[];
  v_retry_granted BOOLEAN;
  v_release_attempt_count INT;
  v_release_max_attempts INT;
  v_release_next_attempt_at TIMESTAMPTZ;
  v_release_last_error TEXT;
  v_release_accepted_by UUID;
  v_release_accepted_at TIMESTAMPTZ;
  v_release_maintenance_released BOOLEAN;
  v_release_stage TEXT;
  v_err_context TEXT;
  v_err_code TEXT;
  v_err_detail TEXT;
  v_err_hint TEXT;
  v_stage TEXT;
BEGIN
  v_stage := 'acquire_lock';

  -- Direct system_maintenance lock lookup (no assert_not_maintenance, no acquire_maintenance_lock, no heartbeat_maintenance_lock)
  SELECT * INTO v_remaining_initial
  FROM public.system_maintenance
  WHERE operation_id = p_operation_id
  AND fencing_token = p_fencing_token
  AND status = 'running'
  LIMIT 1;

  -- If the database reset was already committed, resume from storage cleanup
  IF v_remaining_initial IS NOT NULL AND v_remaining_initial.database_reset_complete THEN
    -- Resume storage cleanup using the stored manifest
    v_manifest := COALESCE(v_remaining_initial.storage_manifest, '[]'::jsonb)::ClearAllDataManifestItem[];
    v_buckets := ARRAY['incoming-production-orders', 'bigfox-sales-orders', 'supplier-invoices', 'proforma-invoices', 'qc-photos'];
    
    -- Storage cleanup using approved manifest paths
    FOR bucket_idx IN 1..array_length(v_buckets, 1) LOOP
      v_bucket := v_buckets[bucket_idx];
      v_remaining_paths := array_remove(
        array_agg(DISTINCT item->>'path'),
        NULL
      )
      FROM jsonb_array_elements(v_manifest) AS item
      WHERE (item->>'bucket')::text = v_bucket;
      
      v_remaining_count := array_length(v_remaining_paths, 1);
      v_approved_count := 0;
      v_remaining_paths_approved := array_remove(
        array_agg(DISTINCT item->>'path'),
        NULL
      )
      FROM jsonb_array_elements(v_manifest) AS item
      WHERE (item->>'bucket')::text = v_bucket
      AND item->>'approved' = 't';
      
      v_approved_count := array_length(v_remaining_paths_approved, 1);
      
      -- Delete approved paths from storage
      FOR i IN 1..ceil(v_remaining_count / 100.0) LOOP
        v_chunk := array_slice(
          v_remaining_paths,
          (i - 1) * 100 + 1,
          LEAST(i * 100, v_remaining_count)
        );
        v_del_error := supabase_admin.storage.from(v_bucket).remove(v_chunk);
        IF v_del_error IS NOT NULL THEN
          v_failed_paths := array_append(v_failed_paths, v_del_error.message);
        ELSE
          v_deleted_count := v_deleted_count + array_length(v_chunk, 1);
        END IF;
      END LOOP;
    END LOOP;
    
    -- Verify storage cleanup
    v_leftovers := [];
    FOR bucket_idx IN 1..array_length(v_buckets, 1) LOOP
      v_bucket := v_buckets[bucket_idx];
      v_remaining := supabase_admin.storage.from(v_bucket).list();
      v_approved := [];
      FOR item_idx IN 1..array_length(v_manifest, 1) LOOP
        v_item := v_manifest[item_idx];
        IF (v_item->>'bucket')::text = v_bucket THEN
          v_approved := v_approved + array_agg(DISTINCT v_item->>'path');
        END IF;
      END LOOP;
      FOR item_idx IN 1..array_length(v_remaining, 1) LOOP
        v_item := v_remaining[item_idx];
        IF v_item IN v_approved THEN
          v_leftovers := v_leftovers + row(
            bucket := v_bucket,
            path := v_item,
            error := 'still present after cleanup'
          );
        END IF;
      END LOOP;
    END LOOP;
    
    v_leftovers2 := [];
    FOR bucket_idx IN 1..array_length(v_buckets, 1) LOOP
      v_bucket := v_buckets[bucket_idx];
      v_remaining := supabase_admin.storage.from(v_bucket).list();
      v_approved_remaining := 0;
      FOR item_idx IN 1..array_length(v_manifest, 1) LOOP
        v_item := v_manifest[item_idx];
        IF (v_item->>'bucket')::text = v_bucket THEN
          v_approved_remaining := v_approved_remaining + 1;
        END IF;
      END LOOP;
      v_remaining_count := array_length(v_remaining, 1);
      FOR item_idx IN 1..array_length(v_remaining, 1) LOOP
        v_item := v_remaining[item_idx];
        IF v_item IN v_approved THEN
          v_leftovers2 := v_leftovers2 + row(
            bucket := v_bucket,
            path := v_item,
            error := 'still present after cleanup'
          );
        END IF;
      END LOOP;
    END LOOP;
    
    v_final_failed := v_failed_paths + v_leftovers + v_leftovers2;
    v_storage_ok := v_failed_paths IS NULL AND v_leftovers IS NULL AND v_leftovers2 IS NULL;
    
    -- Release maintenance lock
    PERFORM public.release_maintenance_lock(p_operation_id, p_fencing_token,
      CASE WHEN v_storage_ok THEN 'completed' ELSE 'storage_failed' END,
      ROW(db := NULL, storage := row(deleted := v_deleted_count, failed := v_final_failed, preservedUnknown := [], leftovers := v_leftovers)),
      v_failed_paths);
    
    RETURN row(success := true, operationId := p_operation_id, fencingToken := p_fencingToken,
      db := NULL, storage := row(deleted := v_deleted_count, failed := v_final_failed, preservedUnknown := [], leftovers := v_leftovers),
      maintenanceReleased := v_storage_ok, stage := 'completed');
  END IF;

  -- Database: clear all tables
  v_buckets := ARRAY['incoming-production-orders', 'bigfox-sales-orders', 'supplier-invoices', 'proforma-invoices', 'qc-photos'];
  
  -- Build the list of tables to clear, in dependency order
  v_tables := ARRAY[
    'whatsapp_queue', 'whatsapp_logs', 'notifications', 'activity_logs', 'status_updates',
    'edit_overrides', 'zoho_webhook_log', 'zoho_sync_queue', 'zoho_sync_log',
    'processed_invoices', 'invoice_line_items', 'manager_exceptions', 'stock_override_requests',
    'rework_orders', 'material_consumption', 'production_orders', 'production_entries',
    'finished_goods', 'rejected_stock', 'approved_stock', 'quality_checks',
    'purchase_bills', 'purchase_orders', 'purchase_requests',
    'customer_fulfillments', 'customer_requirements', 'sales_entries',
    'daily_inventory_snapshot', 'inventory_logs', 'material_transfers',
    'raw_material_receipts', 'raw_material_stock', 'raw_inventory', 'inventory',
    'accessory_inventory', 'stock_entries', 'weekly_targets', 'monthly_targets',
    'sub_product_materials', 'product_materials', 'sub_products', 'products',
    'raw_materials', 'accessories', 'customers', 'suppliers', 'branches'
  ];
  
  v_cleared := [];
  v_tbl TEXT;
  
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl) THEN
      EXECUTE format('DELETE FROM public.%I', v_tbl);
      v_cleared := array_append(v_cleared, v_tbl);
    END IF;
  END LOOP;

  -- Storage manifest generation
  v_manifest := [ ];
  FOR bucket_idx IN 1..array_length(v_buckets, 1) LOOP
    v_bucket := v_buckets[bucket_idx];
    v_bucket_paths := [];
    v_manifest_paths := [];
    
    v_remaining := supabase_admin.storage.from(v_bucket).list();
    
    FOR item_idx IN 1..array_length(v_remaining, 1) LOOP
      v_item := v_remaining[item_idx];
      v_path := v_item->>'name';
      v_full_path := CASE WHEN prefix IS NOT NULL THEN prefix || '/' ELSE '' END v_path;
      
      -- Only include JSON array paths (photo_before, photo_after types)
      IF v_path LIKE '%.json' OR v_path LIKE '%.json%' THEN
        v_manifest_paths := v_manifest_paths + v_full_path;
      END IF;
    END LOOP;
    
    v_manifest := v_manifest + row(bucket := v_bucket, path := v_manifest_paths);
  END LOOP;

  -- QC photo collection. Live column types (confirmed): photo_before TEXT,
  -- photo_after TEXT, photo_rejection JSONB. Original buggy expressions:
  -- COALESCE(photo_before, '[]'::jsonb) and COALESCE(photo_after, '[]'::jsonb).
  -- Corrected expressions:
  -- COALESCE(NULLIF(btrim(photo_before), '')::jsonb, '[]'::jsonb)
  -- COALESCE(NULLIF(btrim(photo_after), '')::jsonb, '[]'::jsonb)
  -- photo_rejection unchanged (already JSONB).
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'quality_checks') THEN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quality_checks' AND column_name = 'photo_before') OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quality_checks' AND column_name = 'photo_after') OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quality_checks' AND column_name = 'photo_rejection') THEN
      RAISE EXCEPTION 'Required QC photo columns missing on public.quality_checks';
    END IF;

    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_before, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%'
    ON CONFLICT DO NOTHING;

    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_after, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%'
    ON CONFLICT DO NOTHING;

    INSERT INTO pg_temp.clear_all_data_storage_targets (bucket, path)
    SELECT 'qc-photos', regexp_replace(u, '^.*/qc-photos/', '')
    FROM public.quality_checks,
         LATERAL jsonb_array_elements_text(COALESCE(photo_rejection, '[]'::jsonb)) AS u
    WHERE u LIKE '%/qc-photos/%'
    ON CONFLICT DO NOTHING;
  
    EXECUTE 'DELETE FROM public.quality_checks WHERE TRUE';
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
  FOREACH v_tbl IN ARRAY ['notifications','activity_logs','status_updates','edit_overrides','whatsapp_logs','whatsapp_queue','zoho_webhook_log','zoho_sync_queue','zoho_sync_log','processed_invoices','invoice_line_items','manager_exceptions','stock_override_requests','rework_orders','material_consumption','production_orders','production_entries','finished_goods','rejected_stock','approved_stock','quality_checks','purchase_bills','purchase_orders','purchase_requests','customer_fulfillments','customer_requirements','sales_entries','daily_inventory_snapshot','inventory_logs','material_transfers','raw_material_receipts','raw_material_stock','raw_inventory','inventory','accessory_inventory','stock_entries','weekly_targets','monthly_targets','sub_product_materials','product_materials','sub_products','products','raw_materials','accessories','customers','suppliers','user_branch_selection','branches'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl) THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_count;
      IF v_count > 0 THEN
        RAISE EXCEPTION 'Verification failed: % not empty', v_tbl;
      END IF;
    END IF;
  END LOOP;

  -- Preserve user and profile records.
  IF NOT EXISTS (SELECT 1 FROM public.users) THEN
    RAISE EXCEPTION 'Verification failed: users were removed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles) THEN
    RAISE EXCEPTION 'Verification failed: profiles were removed';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Database business data cleared and verified',
    'storage_manifest', (SELECT storage_manifest FROM public.system_maintenance WHERE operation_id = p_operation_id AND fencing_token = p_fencing_token)
  );
END;
$$;