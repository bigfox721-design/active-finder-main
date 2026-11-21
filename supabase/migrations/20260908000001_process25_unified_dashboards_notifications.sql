-- Process 25: Unified Role Dashboards and Workflow Notifications
-- Add priority column to notifications, add module column, enhance notification system

-- ============================================================
-- 1. Add priority column to notifications
-- ============================================================
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'INFO'
  CHECK (priority IN ('INFO', 'WARNING', 'URGENT', 'SUCCESS'));
CREATE INDEX IF NOT EXISTS idx_notifications_priority ON public.notifications(priority);

-- Add module column for cross-module navigation
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS module TEXT;
CREATE INDEX IF NOT EXISTS idx_notifications_module ON public.notifications(module);

-- ============================================================
-- 2. Function: create_notification (dedup-safe)
-- ============================================================
CREATE OR REPLACE FUNCTION public.create_notification(
  p_branch_id UUID,
  p_type TEXT,
  p_title TEXT,
  p_message TEXT,
  p_reference_id UUID DEFAULT NULL,
  p_target_role TEXT DEFAULT NULL,
  p_priority TEXT DEFAULT 'INFO',
  p_module TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_exists BOOLEAN;
BEGIN
  -- Dedup: check if same type+reference_id+target_role exists in last 5 minutes
  SELECT EXISTS(
    SELECT 1 FROM public.notifications
    WHERE branch_id = p_branch_id
      AND type = p_type
      AND reference_id IS NOT DISTINCT FROM p_reference_id
      AND target_role IS NOT DISTINCT FROM p_target_role
      AND created_at > NOW() - INTERVAL '5 minutes'
  ) INTO v_exists;

  IF v_exists THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.notifications (branch_id, type, title, message, reference_id, target_role, priority, module)
  VALUES (p_branch_id, p_type, p_title, p_message, p_reference_id, p_target_role, p_priority, p_module)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- ============================================================
-- 3. Dashboard summary view: workflow_stats (dynamic)
--    Builds the view SQL based on which tables exist,
--    so the migration always succeeds even if prior migrations
--    haven't been run yet.
-- ============================================================
DO $$
DECLARE
  v_sql TEXT;
  v_base TEXT := 'SELECT branch_id';
  v_from TEXT;
  v_has BOOLEAN;
BEGIN
  -- Customer Requirements (Process 24)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_requirements') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.customer_requirements cr WHERE cr.branch_id = ws.branch_id AND cr.status NOT IN (''fulfilled'',''cancelled'')) AS pending_requirements';
    v_base := v_base || E',\n  (SELECT COALESCE(SUM(cr.production_required),0) FROM public.customer_requirements cr WHERE cr.branch_id = ws.branch_id AND cr.status NOT IN (''fulfilled'',''cancelled'')) AS production_required';
  ELSE
    v_base := v_base || E',\n  0 AS pending_requirements';
    v_base := v_base || E',\n  0 AS production_required';
  END IF;

  -- Production Orders (Process 6)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_orders') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.production_orders po WHERE po.branch_id = ws.branch_id AND po.production_status = ''in_production'') AS production_in_progress';
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.production_orders po WHERE po.branch_id = ws.branch_id AND po.production_status = ''planned'' AND po.material_status IN (''fully_issued'',''partially_issued'')) AS production_orders_ready';
  ELSE
    v_base := v_base || E',\n  0 AS production_in_progress';
    v_base := v_base || E',\n  0 AS production_orders_ready';
  END IF;

  -- Finished Goods / QA (Process 7)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='finished_goods') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.finished_goods fg WHERE fg.branch_id = ws.branch_id AND fg.qa_status = ''pending'') AS qa_pending';
    v_base := v_base || E',\n  (SELECT COALESCE(SUM(fg.quantity),0) FROM public.finished_goods fg WHERE fg.branch_id = ws.branch_id AND fg.qa_status = ''pending'') AS qa_pending_qty';
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.finished_goods fg WHERE fg.branch_id = ws.branch_id AND fg.qa_status = ''rejected'') AS qa_rejected';
    v_base := v_base || E',\n  (SELECT COALESCE(SUM(fg.quantity),0) FROM public.finished_goods fg WHERE fg.branch_id = ws.branch_id AND fg.qa_status = ''rejected'') AS qa_rejected_qty';
  ELSE
    v_base := v_base || E',\n  0 AS qa_pending, 0 AS qa_pending_qty, 0 AS qa_rejected, 0 AS qa_rejected_qty';
  END IF;

  -- Rework Orders (Process 12)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rework_orders') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.rework_orders ro WHERE ro.branch_id = ws.branch_id AND ro.status IN (''pending'',''in_progress'')) AS rework_pending';
    v_base := v_base || E',\n  (SELECT COALESCE(SUM(ro.rework_qty),0) FROM public.rework_orders ro WHERE ro.branch_id = ws.branch_id AND ro.status IN (''pending'',''in_progress'')) AS rework_pending_qty';
  ELSE
    v_base := v_base || E',\n  0 AS rework_pending, 0 AS rework_pending_qty';
  END IF;

  -- Rejected Stock (Process 19)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='rejected_stock') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COALESCE(SUM(rs.quantity),0) FROM public.rejected_stock rs WHERE rs.branch_id = ws.branch_id AND rs.status = ''pending'') AS rejected_stock_pending';
  ELSE
    v_base := v_base || E',\n  0 AS rejected_stock_pending';
  END IF;

  -- Billing: query base tables directly (Process 22 approved_stock)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='approved_stock') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.finished_goods fg LEFT JOIN public.approved_stock a ON a.finished_goods_id = fg.id WHERE fg.branch_id = ws.branch_id AND fg.billable = TRUE AND COALESCE(fg.quantity, 0) - COALESCE(a.quantity, 0) > 0) AS billing_ready_count';
    v_base := v_base || E',\n  (SELECT COALESCE(SUM(COALESCE(fg.quantity, 0) - COALESCE(a.quantity, 0)), 0) FROM public.finished_goods fg LEFT JOIN public.approved_stock a ON a.finished_goods_id = fg.id WHERE fg.branch_id = ws.branch_id AND fg.billable = TRUE AND COALESCE(fg.quantity, 0) - COALESCE(a.quantity, 0) > 0) AS billing_ready_qty';
  ELSE
    v_base := v_base || E',\n  0 AS billing_ready_count, 0 AS billing_ready_qty';
  END IF;

  -- Sales Entries (Process 10)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sales_entries') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.sales_entries se WHERE se.branch_id = ws.branch_id AND se.status = ''draft'') AS draft_invoices';
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.sales_entries se WHERE se.branch_id = ws.branch_id AND se.status = ''confirmed'') AS confirmed_invoices';
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.sales_entries se WHERE se.branch_id = ws.branch_id AND se.status = ''cancelled'') AS cancelled_invoices';
  ELSE
    v_base := v_base || E',\n  0 AS draft_invoices, 0 AS confirmed_invoices, 0 AS cancelled_invoices';
  END IF;

  -- Billing blocked (billable=FALSE finished goods)
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.finished_goods fg WHERE fg.branch_id = ws.branch_id AND fg.billable = FALSE AND COALESCE(fg.quantity, 0) > 0) AS billing_blocked_count';
  ELSE
    v_base := v_base || E',\n  0 AS billing_blocked_count';
  END IF;

  -- Manager Exceptions (Process 21)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='manager_exceptions') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.manager_exceptions me WHERE me.branch_id = ws.branch_id AND me.status = ''pending'') AS pending_approvals';
  ELSE
    v_base := v_base || E',\n  0 AS pending_approvals';
  END IF;

  -- Zoho Sync Queue (Process 23)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='zoho_sync_queue') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.zoho_sync_queue zsq WHERE zsq.branch_id = ws.branch_id AND zsq.status = ''pending'') AS zoho_pending';
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.zoho_sync_queue zsq WHERE zsq.branch_id = ws.branch_id AND zsq.status = ''failed'') AS zoho_failed';
  ELSE
    v_base := v_base || E',\n  0 AS zoho_pending, 0 AS zoho_failed';
  END IF;

  -- Purchase Requests (Process 5)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_requests') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.purchase_requests pr WHERE pr.branch_id = ws.branch_id AND pr.status = ''pending'') AS pending_pr';
  ELSE
    v_base := v_base || E',\n  0 AS pending_pr';
  END IF;

  -- Purchase Orders (Process 15)
  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='purchase_orders') INTO v_has;
  IF v_has THEN
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.purchase_orders po2 WHERE po2.branch_id = ws.branch_id AND po2.status IN (''draft'',''sent'',''confirmed'')) AS active_pos';
    v_base := v_base || E',\n  (SELECT COUNT(*) FROM public.purchase_orders po2 WHERE po2.branch_id = ws.branch_id AND po2.status = ''partially_received'') AS partially_received_pos';
  ELSE
    v_base := v_base || E',\n  0 AS active_pos, 0 AS partially_received_pos';
  END IF;

  -- Build FROM clause from tables that exist
  v_from := E'\nFROM (\n  SELECT DISTINCT id AS branch_id FROM public.branches';

  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='production_orders') INTO v_has;
  IF v_has THEN v_from := v_from || E'\n  UNION SELECT DISTINCT branch_id FROM public.production_orders'; END IF;

  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='finished_goods') INTO v_has;
  IF v_has THEN v_from := v_from || E'\n  UNION SELECT DISTINCT branch_id FROM public.finished_goods'; END IF;

  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='sales_entries') INTO v_has;
  IF v_has THEN v_from := v_from || E'\n  UNION SELECT DISTINCT branch_id FROM public.sales_entries'; END IF;

  SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='customer_requirements') INTO v_has;
  IF v_has THEN v_from := v_from || E'\n  UNION SELECT DISTINCT branch_id FROM public.customer_requirements'; END IF;

  v_from := v_from || E'\n) ws';

  -- Final SQL
  v_sql := 'CREATE OR REPLACE VIEW public.workflow_stats_view AS ' || v_base || v_from;

  EXECUTE v_sql;

  RAISE NOTICE 'workflow_stats_view created successfully';
END;
$$;

-- ============================================================
-- Done
-- ============================================================
