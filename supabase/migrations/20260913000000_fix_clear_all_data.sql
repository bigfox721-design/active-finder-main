CREATE OR REPLACE FUNCTION public.clear_all_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_user_id UUID;
  v_is_manager BOOLEAN;
  v_tables TEXT[] := ARRAY[
    -- Communication (first — no FK dependencies)
    'whatsapp_queue',
    'whatsapp_logs',
    'notifications',
    'activity_logs',
    'status_updates',
    'edit_overrides',
    -- Zoho
    'zoho_webhook_log',
    'zoho_sync_queue',
    'zoho_sync_log',
    'processed_invoices',
    'invoice_line_items',
    -- Approvals
    'manager_exceptions',
    'stock_override_requests',
    -- Production & Manufacturing
    'rework_orders',
    'material_consumption',
    'production_orders',
    'production_entries',
    'finished_goods',
    -- Quality
    'rejected_stock',
    'approved_stock',
    'quality_checks',
    -- Purchasing
    'purchase_bills',
    'purchase_orders',
    'purchase_requests',
    -- Sales & Customers
    'customer_fulfillments',
    'customer_requirements',
    'sales_entries',
    -- Inventory
    'daily_inventory_snapshot',
    'inventory_logs',
    'material_transfers',
    'raw_material_receipts',
    'raw_material_stock',
    'raw_inventory',
    'inventory',
    'accessory_inventory',
    'stock_entries',
    -- Planning
    'weekly_targets',
    'monthly_targets',
    -- Master / Config (delete last — parent tables)
    'sub_product_materials',
    'product_materials',
    'sub_products',
    'products',
    'raw_materials',
    'accessories',
    'customers',
    'suppliers',
    'branches'
  ];
  v_cleared TEXT[] := ARRAY[]::TEXT[];
  v_tbl TEXT;
BEGIN
  v_user_id := auth.uid();

  SELECT EXISTS (
    SELECT 1 FROM public.users WHERE id = v_user_id AND role = 'manager'
  ) INTO v_is_manager;

  IF NOT v_is_manager THEN
    RAISE EXCEPTION 'Only managers can clear all data';
  END IF;

  -- Nullify branch references in public.users so branches can be deleted
  UPDATE public.users SET branch_id = NULL WHERE branch_id IS NOT NULL;

  FOREACH v_tbl IN ARRAY v_tables
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = v_tbl) THEN
      EXECUTE format('DELETE FROM public.%I', v_tbl);
      v_cleared := array_append(v_cleared, v_tbl);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'message', 'All data cleared. Users, profiles, and config preserved.',
    'tables_cleared', to_jsonb(v_cleared)
  );
END;
$$;
