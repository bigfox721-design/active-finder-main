-- Phase 4: WhatsApp Notification System
-- Send alerts via WhatsApp for purchase requests, QC, and daily summaries

-- ──────────────────────────────────────
-- 1. whatsapp_config table (store API credentials)
-- ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.whatsapp_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL DEFAULT 'twilio'
    CHECK (provider IN ('twilio', 'meta', '360dialog', 'wati')),
  api_key TEXT NOT NULL,
  api_secret TEXT,
  phone_number_id TEXT NOT NULL,
  business_account_id TEXT,
  webhook_url TEXT,
  is_active BOOLEAN DEFAULT true,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.whatsapp_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "manager whatsapp_config" ON public.whatsapp_config;
CREATE POLICY "manager whatsapp_config" ON public.whatsapp_config
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'manager'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'manager'));

-- Auto-update updated_at trigger
DROP TRIGGER IF EXISTS trg_whatsapp_config_updated_at ON public.whatsapp_config;
CREATE TRIGGER trg_whatsapp_config_updated_at
  BEFORE UPDATE ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ──────────────────────────────────────
-- 2. whatsapp_contacts table (team phone numbers)
-- ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.whatsapp_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  phone_number TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('purchase', 'quality', 'manager', 'production', 'all')),
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.whatsapp_contacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all whatsapp_contacts" ON public.whatsapp_contacts;
CREATE POLICY "auth all whatsapp_contacts" ON public.whatsapp_contacts
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ──────────────────────────────────────
-- 3. whatsapp_queue table (message queue)
-- ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.whatsapp_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_phone TEXT NOT NULL,
  recipient_name TEXT,
  message_type TEXT NOT NULL
    CHECK (message_type IN ('purchase_request', 'purchase_approved', 'qc_alert', 'daily_summary', 'custom')),
  message_content TEXT NOT NULL,
  template_name TEXT,
  template_params JSONB,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'delivered', 'read', 'failed')),
  error_message TEXT,
  external_id TEXT,
  attempts INT DEFAULT 0,
  max_attempts INT DEFAULT 3,
  scheduled_at TIMESTAMPTZ DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_whatsapp_queue_status ON public.whatsapp_queue(status);
CREATE INDEX IF NOT EXISTS idx_whatsapp_queue_scheduled ON public.whatsapp_queue(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_whatsapp_queue_type ON public.whatsapp_queue(message_type);

ALTER TABLE public.whatsapp_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all whatsapp_queue" ON public.whatsapp_queue;
CREATE POLICY "auth all whatsapp_queue" ON public.whatsapp_queue
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ──────────────────────────────────────
-- 4. whatsapp_logs table (sent message history)
-- ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.whatsapp_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id UUID REFERENCES public.whatsapp_queue(id) ON DELETE SET NULL,
  recipient_phone TEXT NOT NULL,
  recipient_name TEXT,
  message_type TEXT NOT NULL,
  message_content TEXT NOT NULL,
  status TEXT NOT NULL,
  external_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_created ON public.whatsapp_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_type ON public.whatsapp_logs(message_type);

ALTER TABLE public.whatsapp_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "auth all whatsapp_logs" ON public.whatsapp_logs;
CREATE POLICY "auth all whatsapp_logs" ON public.whatsapp_logs
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ──────────────────────────────────────
-- 5. Function: Queue purchase request notification
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_purchase_request_via_whatsapp(
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_request RECORD;
  v_contact RECORD;
  v_message TEXT;
  v_created_count INT := 0;
BEGIN
  -- Fetch request details
  SELECT pr.*, rm.name as material_name, p.name as product_name
  INTO v_request
  FROM public.purchase_requests pr
  JOIN public.raw_materials rm ON pr.raw_material_id = rm.id
  LEFT JOIN public.products p ON pr.product_id = p.id
  WHERE pr.id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  -- Build message
  v_message := '🏭 *Purchase Request Alert*' || E'\n\n' ||
    'Branch: ' || (SELECT name FROM public.branches WHERE id = v_request.branch_id) || E'\n' ||
    'Material: ' || v_request.material_name || E'\n' ||
    'Quantity: ' || v_request.quantity::TEXT || ' ' || v_request.unit || E'\n' ||
    'Required By: ' || v_request.week_end::TEXT || E'\n' ||
    'Priority: ' || UPPER(v_request.priority) || E'\n\n' ||
    'Reply *APPROVE* or contact manager.';

  -- Queue message for each purchase team contact
  FOR v_contact IN
    SELECT * FROM public.whatsapp_contacts
    WHERE role IN ('purchase', 'all')
      AND is_active = true
  LOOP
    INSERT INTO public.whatsapp_queue (
      recipient_phone, recipient_name, message_type,
      message_content, template_name, template_params
    ) VALUES (
      v_contact.phone_number,
      v_contact.name,
      'purchase_request',
      v_message,
      'purchase_request_alert',
      jsonb_build_object(
        'request_id', p_request_id,
        'material', v_request.material_name,
        'quantity', v_request.quantity
      )
    );
    v_created_count := v_created_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'messages_queued', v_created_count
  );
END;
$$;

-- ──────────────────────────────────────
-- 6. Function: Queue QC alert notification
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_qc_via_whatsapp(
  p_entry_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_entry RECORD;
  v_contact RECORD;
  v_message TEXT;
  v_created_count INT := 0;
BEGIN
  -- Fetch entry details
  SELECT pe.*, p.name as product_name
  INTO v_entry
  FROM public.production_entries pe
  JOIN public.products p ON pe.product_id = p.id
  WHERE pe.id = p_entry_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entry not found';
  END IF;

  -- Build message
  v_message := '✅ *Quality Check Required*' || E'\n\n' ||
    'Product: ' || v_entry.product_name || E'\n' ||
    'Quantity: ' || v_entry.completed_qty::TEXT || ' pcs' || E'\n' ||
    'Date: ' || v_entry.entry_date::TEXT || E'\n\n' ||
    'Please inspect and update status.';

  -- Queue message for each quality team contact
  FOR v_contact IN
    SELECT * FROM public.whatsapp_contacts
    WHERE role IN ('quality', 'all')
      AND is_active = true
  LOOP
    INSERT INTO public.whatsapp_queue (
      recipient_phone, recipient_name, message_type,
      message_content, template_name, template_params
    ) VALUES (
      v_contact.phone_number,
      v_contact.name,
      'qc_alert',
      v_message,
      'qc_alert_notification',
      jsonb_build_object(
        'entry_id', p_entry_id,
        'product', v_entry.product_name,
        'quantity', v_entry.completed_qty
      )
    );
    v_created_count := v_created_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'messages_queued', v_created_count
  );
END;
$$;

-- ──────────────────────────────────────
-- 7. Function: Queue daily summary notification
-- ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_daily_summary_via_whatsapp(
  p_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_summary RECORD;
  v_contact RECORD;
  v_message TEXT;
  v_created_count INT := 0;
  v_total_target INT := 0;
  v_total_completed INT := 0;
BEGIN
  -- Build summary from production entries
  SELECT 
    COALESCE(SUM(target_qty), 0) as total_target,
    COALESCE(SUM(completed_qty), 0) as total_completed
  INTO v_total_target, v_total_completed
  FROM public.production_entries
  WHERE entry_date = p_date;

  -- Build message
  v_message := '📊 *Daily Production Summary*' || E'\n' ||
    'Date: ' || p_date::TEXT || E'\n' ||
    'Target: ' || v_total_target::TEXT || E'\n' ||
    'Completed: ' || v_total_completed::TEXT || E'\n' ||
    'Achievement: ' || 
    CASE WHEN v_total_target > 0 
      THEN ROUND((v_total_completed::NUMERIC / v_total_target * 100))::TEXT || '%'
      ELSE '0%'
    END || E'\n\n' ||
    CASE WHEN v_total_completed >= v_total_target
      THEN '✅ Target achieved!'
      ELSE '⚠️ Target pending: ' || (v_total_target - v_total_completed)::TEXT || ' remaining'
    END;

  -- Queue message for managers
  FOR v_contact IN
    SELECT * FROM public.whatsapp_contacts
    WHERE role IN ('manager', 'all')
      AND is_active = true
  LOOP
    INSERT INTO public.whatsapp_queue (
      recipient_phone, recipient_name, message_type,
      message_content, template_name, template_params
    ) VALUES (
      v_contact.phone_number,
      v_contact.name,
      'daily_summary',
      v_message,
      'daily_summary_notification',
      jsonb_build_object(
        'date', p_date,
        'target', v_total_target,
        'completed', v_total_completed
      )
    );
    v_created_count := v_created_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'messages_queued', v_created_count,
    'date', p_date
  );
END;
$$;
