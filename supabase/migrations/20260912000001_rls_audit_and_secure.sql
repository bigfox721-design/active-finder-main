-- Step 3: Audit and Secure Supabase RLS
-- Replaces permissive USING(true)/WITH CHECK(true) policies with role-based policies.
-- RPCs with SECURITY DEFINER bypass RLS, so table policies are the safety net
-- against direct client-side writes bypassing UI controls.
-- Uses a helper function to safely skip tables that don't exist yet.

-- ============================================================
-- HELPER: get_current_user_role() — already exists (SECURITY DEFINER)
-- ============================================================

-- ============================================================
-- HELPER: safely apply RLS to a table if it exists
-- ============================================================
CREATE OR REPLACE FUNCTION public._apply_rls_if_table_exists(
  p_table_name TEXT,
  p_sql TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_tables
    WHERE schemaname = 'public' AND tablename = p_table_name
  ) THEN
    EXECUTE p_sql;
  END IF;
END;
$$;

-- ============================================================
-- HELPER: drop policy safely (skips if table missing)
-- ============================================================
CREATE OR REPLACE FUNCTION public._drop_policy_if_exists(
  p_table_name TEXT,
  p_policy_name TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_tables
    WHERE schemaname = 'public' AND tablename = p_table_name
  ) THEN
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p_policy_name, p_table_name);
  END IF;
END;
$$;

-- ============================================================
-- 1. ENABLE RLS on tables that lack it
-- ============================================================
SELECT public._apply_rls_if_table_exists(
  'zoho_webhook_log',
  'ALTER TABLE public.zoho_webhook_log ENABLE ROW LEVEL SECURITY'
);

-- ============================================================
-- 2. DROP overly permissive policies
-- ============================================================

-- branches
SELECT public._drop_policy_if_exists('branches', 'auth all branches');
SELECT public._drop_policy_if_exists('branches', 'anon read branches');

-- products
SELECT public._drop_policy_if_exists('products', 'auth all products');
SELECT public._drop_policy_if_exists('products', 'anon read products');

-- sub_products
SELECT public._drop_policy_if_exists('sub_products', 'auth all sub_products');
SELECT public._drop_policy_if_exists('sub_products', 'anon read sub_products');

-- product_materials
SELECT public._drop_policy_if_exists('product_materials', 'auth all product_materials');
SELECT public._drop_policy_if_exists('product_materials', 'anon read product_materials');

-- sub_product_materials
SELECT public._drop_policy_if_exists('sub_product_materials', 'auth all sub_product_materials');
SELECT public._drop_policy_if_exists('sub_product_materials', 'anon read sub_product_materials');

-- raw_materials
SELECT public._drop_policy_if_exists('raw_materials', 'All authenticated can read raw materials');
SELECT public._drop_policy_if_exists('raw_materials', 'All authenticated can insert raw materials');
SELECT public._drop_policy_if_exists('raw_materials', 'All authenticated can update raw materials');

-- raw_material_stock
SELECT public._drop_policy_if_exists('raw_material_stock', 'auth all raw_material_stock');
SELECT public._drop_policy_if_exists('raw_material_stock', 'anon read raw_material_stock');

-- raw_inventory
SELECT public._drop_policy_if_exists('raw_inventory', 'All authenticated can read raw inventory');
SELECT public._drop_policy_if_exists('raw_inventory', 'All authenticated can insert raw inventory');
SELECT public._drop_policy_if_exists('raw_inventory', 'All authenticated can update raw inventory');

-- production_entries
SELECT public._drop_policy_if_exists('production_entries', 'auth all entries');
SELECT public._drop_policy_if_exists('production_entries', 'anon read entries');

-- production_orders
SELECT public._drop_policy_if_exists('production_orders', 'auth all production_orders');

-- material_consumption
SELECT public._drop_policy_if_exists('material_consumption', 'auth all material_consumption');

-- finished_goods
SELECT public._drop_policy_if_exists('finished_goods', 'auth all finished_goods');

-- quality_checks
SELECT public._drop_policy_if_exists('quality_checks', 'Allow all authenticated read quality_checks');
SELECT public._drop_policy_if_exists('quality_checks', 'Allow all authenticated insert quality_checks');
SELECT public._drop_policy_if_exists('quality_checks', 'Allow all authenticated update quality_checks');
SELECT public._drop_policy_if_exists('quality_checks', 'Allow all authenticated delete quality_checks');

-- approved_stock
SELECT public._drop_policy_if_exists('approved_stock', 'auth all approved_stock');

-- rejected_stock
SELECT public._drop_policy_if_exists('rejected_stock', 'auth all rejected_stock');

-- rework_orders
SELECT public._drop_policy_if_exists('rework_orders', 'auth all rework_orders');

-- inventory
SELECT public._drop_policy_if_exists('inventory', 'Allow all authenticated read inventory');
SELECT public._drop_policy_if_exists('inventory', 'Allow all authenticated write inventory');

-- inventory_logs
SELECT public._drop_policy_if_exists('inventory_logs', 'Allow all authenticated read inventory_logs');
SELECT public._drop_policy_if_exists('inventory_logs', 'Allow all authenticated insert inventory_logs');

-- purchase_requests
SELECT public._drop_policy_if_exists('purchase_requests', 'auth all purchase_requests');

-- purchase_orders
SELECT public._drop_policy_if_exists('purchase_orders', 'auth all purchase_orders');

-- raw_material_receipts
SELECT public._drop_policy_if_exists('raw_material_receipts', 'auth all raw_material_receipts');

-- purchase_bills
SELECT public._drop_policy_if_exists('purchase_bills', 'Accounts full access on purchase_bills');
SELECT public._drop_policy_if_exists('purchase_bills', 'Manager read access on purchase_bills');
SELECT public._drop_policy_if_exists('purchase_bills', 'Purchase read access on purchase_bills');

-- sales_entries
SELECT public._drop_policy_if_exists('sales_entries', 'Allow all authenticated read sales_entries');
SELECT public._drop_policy_if_exists('sales_entries', 'Allow all authenticated insert sales_entries');

-- notifications
SELECT public._drop_policy_if_exists('notifications', 'Users can read notifications for their branch');
SELECT public._drop_policy_if_exists('notifications', 'Users can update notifications for their branch');
SELECT public._drop_policy_if_exists('notifications', 'Users can delete notifications for their branch');
SELECT public._drop_policy_if_exists('notifications', 'Users can insert notifications for their branch');

-- activity_logs
SELECT public._drop_policy_if_exists('activity_logs', 'Allow all authenticated read');
SELECT public._drop_policy_if_exists('activity_logs', 'Allow all authenticated insert');

-- weekly_targets
SELECT public._drop_policy_if_exists('weekly_targets', 'auth all weekly_targets');
SELECT public._drop_policy_if_exists('weekly_targets', 'anon read weekly_targets');

-- monthly_targets
SELECT public._drop_policy_if_exists('monthly_targets', 'auth all monthly_targets');
SELECT public._drop_policy_if_exists('monthly_targets', 'anon read monthly_targets');

-- customers
SELECT public._drop_policy_if_exists('customers', 'auth all customers');

-- customer_requirements
SELECT public._drop_policy_if_exists('customer_requirements', 'auth all customer_requirements');

-- customer_fulfillments
SELECT public._drop_policy_if_exists('customer_fulfillments', 'auth all customer_fulfillments');

-- suppliers
SELECT public._drop_policy_if_exists('suppliers', 'auth all suppliers');

-- manager_exceptions
SELECT public._drop_policy_if_exists('manager_exceptions', 'manager_all_exceptions');
SELECT public._drop_policy_if_exists('manager_exceptions', 'auth_read_exceptions');
SELECT public._drop_policy_if_exists('manager_exceptions', 'auth_insert_exceptions');

-- whatsapp_queue
SELECT public._drop_policy_if_exists('whatsapp_queue', 'auth all whatsapp_queue');

-- whatsapp_logs
SELECT public._drop_policy_if_exists('whatsapp_logs', 'auth all whatsapp_logs');

-- whatsapp_contacts
SELECT public._drop_policy_if_exists('whatsapp_contacts', 'auth all whatsapp_contacts');

-- zoho_sync_queue
SELECT public._drop_policy_if_exists('zoho_sync_queue', 'auth all zoho_sync_queue');

-- zoho_config
SELECT public._drop_policy_if_exists('zoho_config', 'Allow authenticated read zoho_config');
SELECT public._drop_policy_if_exists('zoho_config', 'Allow authenticated insert zoho_config');
SELECT public._drop_policy_if_exists('zoho_config', 'Allow authenticated update zoho_config');

-- zoho_sync_log
SELECT public._drop_policy_if_exists('zoho_sync_log', 'Allow authenticated read zoho_sync_log');
SELECT public._drop_policy_if_exists('zoho_sync_log', 'Allow authenticated insert zoho_sync_log');

-- stock_entries (legacy)
SELECT public._drop_policy_if_exists('stock_entries', 'Allow all authenticated read stock_entries');
SELECT public._drop_policy_if_exists('stock_entries', 'Allow all authenticated insert stock_entries');
SELECT public._drop_policy_if_exists('stock_entries', 'Allow all authenticated update stock_entries');
SELECT public._drop_policy_if_exists('stock_entries', 'Allow all authenticated delete stock_entries');

-- daily_inventory_snapshot
SELECT public._drop_policy_if_exists('daily_inventory_snapshot', 'Allow all authenticated read daily_snapshot');
SELECT public._drop_policy_if_exists('daily_inventory_snapshot', 'Allow all authenticated insert daily_snapshot');

-- accessories (legacy)
SELECT public._drop_policy_if_exists('accessories', 'Allow all authenticated read accessories');
SELECT public._drop_policy_if_exists('accessories', 'Allow all authenticated manage accessories');
SELECT public._drop_policy_if_exists('accessories', 'Allow all authenticated update accessories');
SELECT public._drop_policy_if_exists('accessories', 'Allow all authenticated delete accessories');

-- accessory_inventory (legacy)
SELECT public._drop_policy_if_exists('accessory_inventory', 'Allow all authenticated read accessory_inventory');
SELECT public._drop_policy_if_exists('accessory_inventory', 'Allow all authenticated insert accessory_inventory');
SELECT public._drop_policy_if_exists('accessory_inventory', 'Allow all authenticated update accessory_inventory');
SELECT public._drop_policy_if_exists('accessory_inventory', 'Allow all authenticated delete accessory_inventory');

-- status_updates (legacy)
SELECT public._drop_policy_if_exists('status_updates', 'Allow all authenticated read updates');
SELECT public._drop_policy_if_exists('status_updates', 'Allow all authenticated insert updates');

-- material_transfers
SELECT public._drop_policy_if_exists('material_transfers', 'Allow all authenticated read transfers');
SELECT public._drop_policy_if_exists('material_transfers', 'Allow all authenticated insert transfer');
SELECT public._drop_policy_if_exists('material_transfers', 'Allow all authenticated update transfer');

-- invoice_line_items
SELECT public._drop_policy_if_exists('invoice_line_items', 'Allow authenticated read invoice_line_items');
SELECT public._drop_policy_if_exists('invoice_line_items', 'Allow authenticated insert invoice_line_items');
SELECT public._drop_policy_if_exists('invoice_line_items', 'Allow authenticated update invoice_line_items');

-- processed_invoices
SELECT public._drop_policy_if_exists('processed_invoices', 'Allow all authenticated read processed_invoices');
SELECT public._drop_policy_if_exists('processed_invoices', 'Allow all authenticated insert processed_invoices');
SELECT public._drop_policy_if_exists('processed_invoices', 'Allow all authenticated update processed_invoices');
SELECT public._drop_policy_if_exists('processed_invoices', 'Allow all authenticated delete processed_invoices');

-- ============================================================
-- 3. CREATE new role-based policies
-- ============================================================
-- All CREATE POLICY statements wrapped in table-existence checks.

-- ============================================================
-- GROUP A: Global catalog tables (no branch_id)
-- SELECT: all authenticated | WRITE: manager only
-- ============================================================

-- branches
SELECT public._apply_rls_if_table_exists('branches', $p$
  CREATE POLICY "branches_select_auth" ON public.branches
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "branches_insert_manager" ON public.branches
    FOR INSERT TO authenticated WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "branches_delete_manager" ON public.branches
    FOR DELETE TO authenticated USING (get_current_user_role() = 'manager');
$p$);

-- products
SELECT public._apply_rls_if_table_exists('products', $p$
  CREATE POLICY "products_select_auth" ON public.products
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "products_insert_manager" ON public.products
    FOR INSERT TO authenticated WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "products_update_manager" ON public.products
    FOR UPDATE TO authenticated USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "products_delete_manager" ON public.products
    FOR DELETE TO authenticated USING (get_current_user_role() = 'manager');
$p$);

-- sub_products
SELECT public._apply_rls_if_table_exists('sub_products', $p$
  CREATE POLICY "sub_products_select_auth" ON public.sub_products
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "sub_products_insert_manager" ON public.sub_products
    FOR INSERT TO authenticated WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "sub_products_delete_manager" ON public.sub_products
    FOR DELETE TO authenticated USING (get_current_user_role() = 'manager');
$p$);

-- raw_materials
SELECT public._apply_rls_if_table_exists('raw_materials', $p$
  CREATE POLICY "raw_materials_select_auth" ON public.raw_materials
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "raw_materials_insert_manager" ON public.raw_materials
    FOR INSERT TO authenticated WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "raw_materials_update_manager" ON public.raw_materials
    FOR UPDATE TO authenticated USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- product_materials (BOM — manager only writes)
SELECT public._apply_rls_if_table_exists('product_materials', $p$
  CREATE POLICY "product_materials_select_auth" ON public.product_materials
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "product_materials_insert_manager" ON public.product_materials
    FOR INSERT TO authenticated WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "product_materials_delete_manager" ON public.product_materials
    FOR DELETE TO authenticated USING (get_current_user_role() = 'manager');
$p$);

-- sub_product_materials (BOM — manager only writes)
SELECT public._apply_rls_if_table_exists('sub_product_materials', $p$
  CREATE POLICY "sub_product_materials_select_auth" ON public.sub_product_materials
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "sub_product_materials_insert_manager" ON public.sub_product_materials
    FOR INSERT TO authenticated WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "sub_product_materials_delete_manager" ON public.sub_product_materials
    FOR DELETE TO authenticated USING (get_current_user_role() = 'manager');
$p$);

-- suppliers
SELECT public._apply_rls_if_table_exists('suppliers', $p$
  CREATE POLICY "suppliers_select_auth" ON public.suppliers
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "suppliers_insert_manager_purchase" ON public.suppliers
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('manager', 'purchase'));
$p$);

-- ============================================================
-- GROUP B: users table — read all, write self-only, role changes manager-only
-- ============================================================
SELECT public._apply_rls_if_table_exists('users', $p$
  CREATE POLICY "users_select_all" ON public.users
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "users_insert_own" ON public.users
    FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);
  CREATE POLICY "users_update_own" ON public.users
    FOR UPDATE TO authenticated USING (auth.uid() = id)
    WITH CHECK (
      auth.uid() = id
      AND (
        (role IS NOT DISTINCT FROM (SELECT u.role FROM public.users u WHERE u.id = auth.uid()))
        OR get_current_user_role() = 'manager'
      )
    );
$p$);

-- ============================================================
-- GROUP C: Branch-scoped tables — SELECT all, WRITE manager/user
-- ============================================================

-- production_entries
SELECT public._apply_rls_if_table_exists('production_entries', $p$
  CREATE POLICY "production_entries_select_auth" ON public.production_entries
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "production_entries_insert_manager_user" ON public.production_entries
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('manager', 'user'));
  CREATE POLICY "production_entries_update_manager_user" ON public.production_entries
    FOR UPDATE TO authenticated
    USING (get_current_user_role() IN ('manager', 'user'))
    WITH CHECK (get_current_user_role() IN ('manager', 'user'));
$p$);

-- production_orders
SELECT public._apply_rls_if_table_exists('production_orders', $p$
  CREATE POLICY "production_orders_select_auth" ON public.production_orders
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "production_orders_insert_manager_user" ON public.production_orders
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('manager', 'user'));
$p$);

-- material_consumption (read-only for clients; writes via RPCs)
SELECT public._apply_rls_if_table_exists('material_consumption', $p$
  CREATE POLICY "material_consumption_select_auth" ON public.material_consumption
    FOR SELECT TO authenticated USING (true);
$p$);

-- finished_goods (read-only for clients; writes via RPCs)
SELECT public._apply_rls_if_table_exists('finished_goods', $p$
  CREATE POLICY "finished_goods_select_auth" ON public.finished_goods
    FOR SELECT TO authenticated USING (true);
$p$);

-- rework_orders (read-only for clients; writes via RPCs)
SELECT public._apply_rls_if_table_exists('rework_orders', $p$
  CREATE POLICY "rework_orders_select_auth" ON public.rework_orders
    FOR SELECT TO authenticated USING (true);
$p$);

-- ============================================================
-- GROUP D: Quality tables — read all, WRITE quality/manager only
-- ============================================================

-- quality_checks
SELECT public._apply_rls_if_table_exists('quality_checks', $p$
  CREATE POLICY "quality_checks_select_auth" ON public.quality_checks
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "quality_checks_insert_quality_manager" ON public.quality_checks
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('quality', 'manager'));
  CREATE POLICY "quality_checks_update_quality_manager" ON public.quality_checks
    FOR UPDATE TO authenticated
    USING (get_current_user_role() IN ('quality', 'manager'))
    WITH CHECK (get_current_user_role() IN ('quality', 'manager'));
  CREATE POLICY "quality_checks_delete_quality_manager" ON public.quality_checks
    FOR DELETE TO authenticated
    USING (get_current_user_role() IN ('quality', 'manager'));
$p$);

-- approved_stock (read-only for clients; writes via RPCs)
SELECT public._apply_rls_if_table_exists('approved_stock', $p$
  CREATE POLICY "approved_stock_select_auth" ON public.approved_stock
    FOR SELECT TO authenticated USING (true);
$p$);

-- rejected_stock (read-only for clients; writes via RPCs)
SELECT public._apply_rls_if_table_exists('rejected_stock', $p$
  CREATE POLICY "rejected_stock_select_auth" ON public.rejected_stock
    FOR SELECT TO authenticated USING (true);
$p$);

-- ============================================================
-- GROUP E: Purchase workflow — role-based access
-- ============================================================

-- purchase_requests
SELECT public._apply_rls_if_table_exists('purchase_requests', $p$
  CREATE POLICY "purchase_requests_select_auth" ON public.purchase_requests
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "purchase_requests_insert_purchase_manager" ON public.purchase_requests
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('purchase', 'manager'));
  CREATE POLICY "purchase_requests_update_purchase_manager" ON public.purchase_requests
    FOR UPDATE TO authenticated
    USING (get_current_user_role() IN ('purchase', 'manager'))
    WITH CHECK (get_current_user_role() IN ('purchase', 'manager'));
$p$);

-- purchase_orders
SELECT public._apply_rls_if_table_exists('purchase_orders', $p$
  CREATE POLICY "purchase_orders_select_auth" ON public.purchase_orders
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "purchase_orders_insert_purchase_manager" ON public.purchase_orders
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('purchase', 'manager'));
  CREATE POLICY "purchase_orders_update_purchase_manager_accounts" ON public.purchase_orders
    FOR UPDATE TO authenticated
    USING (get_current_user_role() IN ('purchase', 'manager', 'accounts'))
    WITH CHECK (get_current_user_role() IN ('purchase', 'manager', 'accounts'));
$p$);

-- raw_material_receipts
SELECT public._apply_rls_if_table_exists('raw_material_receipts', $p$
  CREATE POLICY "raw_material_receipts_select_auth" ON public.raw_material_receipts
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "raw_material_receipts_insert_purchase_manager" ON public.raw_material_receipts
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() IN ('purchase', 'manager'));
  CREATE POLICY "raw_material_receipts_update_purchase_manager" ON public.raw_material_receipts
    FOR UPDATE TO authenticated
    USING (get_current_user_role() IN ('purchase', 'manager'))
    WITH CHECK (get_current_user_role() IN ('purchase', 'manager'));
$p$);

-- purchase_bills
SELECT public._apply_rls_if_table_exists('purchase_bills', $p$
  CREATE POLICY "purchase_bills_select_accounts_manager_purchase" ON public.purchase_bills
    FOR SELECT TO authenticated
    USING (get_current_user_role() IN ('accounts', 'manager', 'purchase'));
  CREATE POLICY "purchase_bills_insert_accounts" ON public.purchase_bills
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'accounts');
  CREATE POLICY "purchase_bills_update_accounts" ON public.purchase_bills
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'accounts')
    WITH CHECK (get_current_user_role() = 'accounts');
$p$);

-- ============================================================
-- GROUP F: Stock tables — read all, write restricted
-- ============================================================

-- raw_material_stock
SELECT public._apply_rls_if_table_exists('raw_material_stock', $p$
  CREATE POLICY "raw_material_stock_select_auth" ON public.raw_material_stock
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "raw_material_stock_update_manager" ON public.raw_material_stock
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- raw_inventory (legacy — read only; writes via RPCs)
SELECT public._apply_rls_if_table_exists('raw_inventory', $p$
  CREATE POLICY "raw_inventory_select_auth" ON public.raw_inventory
    FOR SELECT TO authenticated USING (true);
$p$);

-- inventory
SELECT public._apply_rls_if_table_exists('inventory', $p$
  CREATE POLICY "inventory_select_auth" ON public.inventory
    FOR SELECT TO authenticated USING (true);
$p$);

-- inventory_logs (audit ledger — read-only; writes via RPCs)
SELECT public._apply_rls_if_table_exists('inventory_logs', $p$
  CREATE POLICY "inventory_logs_select_auth" ON public.inventory_logs
    FOR SELECT TO authenticated USING (true);
$p$);

-- stock_entries (legacy — read-only)
SELECT public._apply_rls_if_table_exists('stock_entries', $p$
  CREATE POLICY "stock_entries_select_auth" ON public.stock_entries
    FOR SELECT TO authenticated USING (true);
$p$);

-- daily_inventory_snapshot
SELECT public._apply_rls_if_table_exists('daily_inventory_snapshot', $p$
  CREATE POLICY "daily_inventory_snapshot_select_auth" ON public.daily_inventory_snapshot
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "daily_inventory_snapshot_insert_manager" ON public.daily_inventory_snapshot
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- ============================================================
-- GROUP G: Billing / Sales
-- ============================================================

-- sales_entries
SELECT public._apply_rls_if_table_exists('sales_entries', $p$
  CREATE POLICY "sales_entries_select_auth" ON public.sales_entries
    FOR SELECT TO authenticated USING (true);
$p$);

-- ============================================================
-- GROUP H: Targets — manager only writes
-- ============================================================

-- monthly_targets
SELECT public._apply_rls_if_table_exists('monthly_targets', $p$
  CREATE POLICY "monthly_targets_select_auth" ON public.monthly_targets
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "monthly_targets_insert_manager" ON public.monthly_targets
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "monthly_targets_update_manager" ON public.monthly_targets
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- weekly_targets
SELECT public._apply_rls_if_table_exists('weekly_targets', $p$
  CREATE POLICY "weekly_targets_select_auth" ON public.weekly_targets
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "weekly_targets_insert_manager" ON public.weekly_targets
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "weekly_targets_upsert_manager" ON public.weekly_targets
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- ============================================================
-- GROUP I: Notifications / Activity Logs — all authenticated
-- ============================================================

-- notifications
SELECT public._apply_rls_if_table_exists('notifications', $p$
  CREATE POLICY "notifications_select_auth" ON public.notifications
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "notifications_insert_auth" ON public.notifications
    FOR INSERT TO authenticated WITH CHECK (true);
  CREATE POLICY "notifications_update_auth" ON public.notifications
    FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
  CREATE POLICY "notifications_delete_auth" ON public.notifications
    FOR DELETE TO authenticated USING (true);
$p$);

-- activity_logs
SELECT public._apply_rls_if_table_exists('activity_logs', $p$
  CREATE POLICY "activity_logs_select_auth" ON public.activity_logs
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "activity_logs_insert_auth" ON public.activity_logs
    FOR INSERT TO authenticated WITH CHECK (true);
$p$);

-- ============================================================
-- GROUP J: Customers / Fulfillments
-- ============================================================

-- customers
SELECT public._apply_rls_if_table_exists('customers', $p$
  CREATE POLICY "customers_select_auth" ON public.customers
    FOR SELECT TO authenticated USING (true);
$p$);

-- customer_requirements
SELECT public._apply_rls_if_table_exists('customer_requirements', $p$
  CREATE POLICY "customer_requirements_select_auth" ON public.customer_requirements
    FOR SELECT TO authenticated USING (true);
$p$);

-- customer_fulfillments
SELECT public._apply_rls_if_table_exists('customer_fulfillments', $p$
  CREATE POLICY "customer_fulfillments_select_auth" ON public.customer_fulfillments
    FOR SELECT TO authenticated USING (true);
$p$);

-- ============================================================
-- GROUP K: Integration / Config — admin only writes
-- ============================================================

-- whatsapp_queue (client-side processor needs read/write)
SELECT public._apply_rls_if_table_exists('whatsapp_queue', $p$
  CREATE POLICY "whatsapp_queue_select_auth" ON public.whatsapp_queue
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "whatsapp_queue_insert_auth" ON public.whatsapp_queue
    FOR INSERT TO authenticated WITH CHECK (true);
  CREATE POLICY "whatsapp_queue_update_auth" ON public.whatsapp_queue
    FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
$p$);

-- whatsapp_logs
SELECT public._apply_rls_if_table_exists('whatsapp_logs', $p$
  CREATE POLICY "whatsapp_logs_select_auth" ON public.whatsapp_logs
    FOR SELECT TO authenticated USING (true);
$p$);

-- whatsapp_contacts
SELECT public._apply_rls_if_table_exists('whatsapp_contacts', $p$
  CREATE POLICY "whatsapp_contacts_select_auth" ON public.whatsapp_contacts
    FOR SELECT TO authenticated USING (true);
$p$);

-- zoho_config (manager only writes)
SELECT public._apply_rls_if_table_exists('zoho_config', $p$
  CREATE POLICY "zoho_config_select_auth" ON public.zoho_config
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "zoho_config_insert_manager" ON public.zoho_config
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "zoho_config_update_manager" ON public.zoho_config
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- zoho_sync_log
SELECT public._apply_rls_if_table_exists('zoho_sync_log', $p$
  CREATE POLICY "zoho_sync_log_select_auth" ON public.zoho_sync_log
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "zoho_sync_log_insert_manager" ON public.zoho_sync_log
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- zoho_sync_queue
SELECT public._apply_rls_if_table_exists('zoho_sync_queue', $p$
  CREATE POLICY "zoho_sync_queue_select_auth" ON public.zoho_sync_queue
    FOR SELECT TO authenticated USING (true);
$p$);

-- zoho_webhook_log (server-side only — no client access)
SELECT public._apply_rls_if_table_exists('zoho_webhook_log', $p$
  CREATE POLICY "zoho_webhook_log_no_client_access" ON public.zoho_webhook_log
    FOR ALL TO authenticated USING (false) WITH CHECK (false);
$p$);

-- ============================================================
-- GROUP L: manager_exceptions
-- ============================================================
SELECT public._apply_rls_if_table_exists('manager_exceptions', $p$
  CREATE POLICY "manager_exceptions_select_auth" ON public.manager_exceptions
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "manager_exceptions_insert_manager" ON public.manager_exceptions
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- ============================================================
-- GROUP M: edit_overrides — manager CRUD, user read-only
-- ============================================================
SELECT public._apply_rls_if_table_exists('edit_overrides', $p$
  CREATE POLICY "edit_overrides_select_auth" ON public.edit_overrides
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "edit_overrides_insert_manager" ON public.edit_overrides
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "edit_overrides_delete_manager" ON public.edit_overrides
    FOR DELETE TO authenticated
    USING (get_current_user_role() = 'manager');
$p$);

-- ============================================================
-- GROUP N: Legacy tables
-- ============================================================

-- accessories
SELECT public._apply_rls_if_table_exists('accessories', $p$
  CREATE POLICY "accessories_select_auth" ON public.accessories
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "accessories_insert_manager" ON public.accessories
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "accessories_update_manager" ON public.accessories
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "accessories_delete_manager" ON public.accessories
    FOR DELETE TO authenticated
    USING (get_current_user_role() = 'manager');
$p$);

-- accessory_inventory
SELECT public._apply_rls_if_table_exists('accessory_inventory', $p$
  CREATE POLICY "accessory_inventory_select_auth" ON public.accessory_inventory
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "accessory_inventory_insert_manager" ON public.accessory_inventory
    FOR INSERT TO authenticated
    WITH CHECK (get_current_user_role() = 'manager');
  CREATE POLICY "accessory_inventory_update_manager" ON public.accessory_inventory
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- status_updates
SELECT public._apply_rls_if_table_exists('status_updates', $p$
  CREATE POLICY "status_updates_select_auth" ON public.status_updates
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "status_updates_insert_auth" ON public.status_updates
    FOR INSERT TO authenticated WITH CHECK (true);
$p$);

-- material_transfers
SELECT public._apply_rls_if_table_exists('material_transfers', $p$
  CREATE POLICY "material_transfers_select_auth" ON public.material_transfers
    FOR SELECT TO authenticated USING (true);
$p$);

-- invoice_line_items
SELECT public._apply_rls_if_table_exists('invoice_line_items', $p$
  CREATE POLICY "invoice_line_items_select_auth" ON public.invoice_line_items
    FOR SELECT TO authenticated USING (true);
$p$);

-- processed_invoices
SELECT public._apply_rls_if_table_exists('processed_invoices', $p$
  CREATE POLICY "processed_invoices_select_auth" ON public.processed_invoices
    FOR SELECT TO authenticated USING (true);
$p$);

-- stock_override_requests
SELECT public._apply_rls_if_table_exists('stock_override_requests', $p$
  CREATE POLICY "stock_override_requests_select_auth" ON public.stock_override_requests
    FOR SELECT TO authenticated USING (true);
  CREATE POLICY "stock_override_requests_insert_auth" ON public.stock_override_requests
    FOR INSERT TO authenticated WITH CHECK (true);
  CREATE POLICY "stock_override_requests_update_manager" ON public.stock_override_requests
    FOR UPDATE TO authenticated
    USING (get_current_user_role() = 'manager')
    WITH CHECK (get_current_user_role() = 'manager');
$p$);

-- ============================================================
-- Clean up helper functions
-- ============================================================
DROP FUNCTION IF EXISTS public._apply_rls_if_table_exists(TEXT, TEXT);
DROP FUNCTION IF EXISTS public._drop_policy_if_exists(TEXT, TEXT);
