-- ============================================================================
-- MAINTENANCE TRIGGERS FOR ALL BUSINESS TABLES (DRAFT, NOT APPLIED)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.block_business_write_during_maintenance()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_maintenance_mode() THEN
    RAISE EXCEPTION 'Maintenance in progress; business mutations are temporarily disabled';
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$;

-- Helper: create trigger only if table exists.
-- Usage: SELECT public.create_maintenance_trigger_if_table_exists('table_name');
CREATE OR REPLACE FUNCTION public.create_maintenance_trigger_if_table_exists(p_table TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = p_table) THEN
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trg_' || p_table || '_maintenance', p_table);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.block_business_write_during_maintenance()', 'trg_' || p_table || '_maintenance', p_table);
  END IF;
END;
$$;

-- Core business tables (always expected to exist)
SELECT public.create_maintenance_trigger_if_table_exists('accessories');
SELECT public.create_maintenance_trigger_if_table_exists('accessory_inventory');
SELECT public.create_maintenance_trigger_if_table_exists('activity_logs');
SELECT public.create_maintenance_trigger_if_table_exists('approved_stock');
SELECT public.create_maintenance_trigger_if_table_exists('branches');
SELECT public.create_maintenance_trigger_if_table_exists('cancellation_events');
SELECT public.create_maintenance_trigger_if_table_exists('customer_fulfillments');
SELECT public.create_maintenance_trigger_if_table_exists('customer_requirements');
SELECT public.create_maintenance_trigger_if_table_exists('customers');
SELECT public.create_maintenance_trigger_if_table_exists('daily_inventory_snapshot');
SELECT public.create_maintenance_trigger_if_table_exists('delivery_verification_events');
SELECT public.create_maintenance_trigger_if_table_exists('dispatches');
SELECT public.create_maintenance_trigger_if_table_exists('edit_overrides');
SELECT public.create_maintenance_trigger_if_table_exists('finished_goods');
SELECT public.create_maintenance_trigger_if_table_exists('inventory');
SELECT public.create_maintenance_trigger_if_table_exists('inventory_logs');
SELECT public.create_maintenance_trigger_if_table_exists('invoice_line_items');
SELECT public.create_maintenance_trigger_if_table_exists('manager_exceptions');
SELECT public.create_maintenance_trigger_if_table_exists('material_consumption');
SELECT public.create_maintenance_trigger_if_table_exists('material_transfers');
SELECT public.create_maintenance_trigger_if_table_exists('monthly_targets');
SELECT public.create_maintenance_trigger_if_table_exists('notifications');
SELECT public.create_maintenance_trigger_if_table_exists('payment_documents');
SELECT public.create_maintenance_trigger_if_table_exists('processed_invoices');
SELECT public.create_maintenance_trigger_if_table_exists('product_materials');
SELECT public.create_maintenance_trigger_if_table_exists('production_entries');
SELECT public.create_maintenance_trigger_if_table_exists('production_orders');
SELECT public.create_maintenance_trigger_if_table_exists('production_updates');
SELECT public.create_maintenance_trigger_if_table_exists('products');
SELECT public.create_maintenance_trigger_if_table_exists('purchase_bills');
SELECT public.create_maintenance_trigger_if_table_exists('purchase_orders');
SELECT public.create_maintenance_trigger_if_table_exists('purchase_requests');
SELECT public.create_maintenance_trigger_if_table_exists('quality_checks');
SELECT public.create_maintenance_trigger_if_table_exists('raw_inventory');
SELECT public.create_maintenance_trigger_if_table_exists('raw_material_receipts');
SELECT public.create_maintenance_trigger_if_table_exists('raw_material_stock');
SELECT public.create_maintenance_trigger_if_table_exists('raw_materials');
SELECT public.create_maintenance_trigger_if_table_exists('rejected_stock');
SELECT public.create_maintenance_trigger_if_table_exists('rework_orders');
SELECT public.create_maintenance_trigger_if_table_exists('sales_entries');
SELECT public.create_maintenance_trigger_if_table_exists('status_updates');
SELECT public.create_maintenance_trigger_if_table_exists('stock_allocations');
SELECT public.create_maintenance_trigger_if_table_exists('stock_entries');
SELECT public.create_maintenance_trigger_if_table_exists('stock_movements');
SELECT public.create_maintenance_trigger_if_table_exists('stock_override_requests');
SELECT public.create_maintenance_trigger_if_table_exists('sub_product_materials');
SELECT public.create_maintenance_trigger_if_table_exists('sub_products');
SELECT public.create_maintenance_trigger_if_table_exists('suppliers');
SELECT public.create_maintenance_trigger_if_table_exists('user_branch_selection');
SELECT public.create_maintenance_trigger_if_table_exists('weekly_targets');
SELECT public.create_maintenance_trigger_if_table_exists('whatsapp_logs');
SELECT public.create_maintenance_trigger_if_table_exists('whatsapp_queue');
SELECT public.create_maintenance_trigger_if_table_exists('zoho_sync_log');
SELECT public.create_maintenance_trigger_if_table_exists('zoho_sync_queue');
SELECT public.create_maintenance_trigger_if_table_exists('zoho_webhook_log');

-- Optional module tables (only if installed)
SELECT public.create_maintenance_trigger_if_table_exists('incoming_production_orders');
SELECT public.create_maintenance_trigger_if_table_exists('incoming_production_order_documents');
SELECT public.create_maintenance_trigger_if_table_exists('incoming_production_order_items');
SELECT public.create_maintenance_trigger_if_table_exists('incoming_production_order_audit');
SELECT public.create_maintenance_trigger_if_table_exists('bigfox_sales_orders');
SELECT public.create_maintenance_trigger_if_table_exists('bigfox_sales_order_lines');
SELECT public.create_maintenance_trigger_if_table_exists('bigfox_sales_order_documents');
SELECT public.create_maintenance_trigger_if_table_exists('bigfox_sales_order_invoice_links');
SELECT public.create_maintenance_trigger_if_table_exists('bigfox_sales_order_audit_events');

-- Note: This function-based approach avoids errors when optional tables are not installed.
-- Copy/move behavior depends on Supabase Storage implementation and must be tested separately.