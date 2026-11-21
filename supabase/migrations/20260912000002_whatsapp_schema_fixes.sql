-- WhatsApp Schema Fixes
-- Adds branch_id columns + FK constraints and fixes message_type CHECK.
--
-- The types.ts file showed branch_id on whatsapp_config and whatsapp_contacts,
-- but the actual live DB does not have these columns. This migration adds them.

-- ============================================================
-- 1. whatsapp_config: add branch_id column + FK
-- ============================================================
DO $$
BEGIN
  -- Add column if it doesn't exist
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'whatsapp_config'
      AND column_name = 'branch_id'
  ) THEN
    ALTER TABLE public.whatsapp_config
      ADD COLUMN branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
  END IF;

  -- Add FK constraint if column existed but constraint didn't
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'whatsapp_config_branch_id_fkey'
      AND conrelid = 'public.whatsapp_config'::regclass
  ) THEN
    ALTER TABLE public.whatsapp_config
      ADD CONSTRAINT whatsapp_config_branch_id_fkey
      FOREIGN KEY (branch_id) REFERENCES public.branches(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================
-- 2. whatsapp_contacts: add branch_id column + FK
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'whatsapp_contacts'
      AND column_name = 'branch_id'
  ) THEN
    ALTER TABLE public.whatsapp_contacts
      ADD COLUMN branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'whatsapp_contacts_branch_id_fkey'
      AND conrelid = 'public.whatsapp_contacts'::regclass
  ) THEN
    ALTER TABLE public.whatsapp_contacts
      ADD CONSTRAINT whatsapp_contacts_branch_id_fkey
      FOREIGN KEY (branch_id) REFERENCES public.branches(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================
-- 2b. whatsapp_queue: add branch_id column + index + FK (drift guard)
--     Referenced by the backfill below and by queue RLS; matches the
--     later guard in 20260914000001 (which will no-op after this).
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'whatsapp_queue'
      AND column_name = 'branch_id'
  ) THEN
    ALTER TABLE public.whatsapp_queue
      ADD COLUMN branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
    CREATE INDEX idx_whatsapp_queue_branch ON public.whatsapp_queue(branch_id);
  END IF;
END $$;

-- ============================================================
-- 2c. whatsapp_logs: add branch_id column + FK (drift guard)
--     whatsapp_logs send/fail functions in 20260913000002 insert it.
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'whatsapp_logs'
      AND column_name = 'branch_id'
  ) THEN
    ALTER TABLE public.whatsapp_logs
      ADD COLUMN branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================
-- 3. Backfill NULL branch_id to Main Branch
--    There is exactly one branch seeded: 'Main Branch'.
--    Safe to assign unambiguously.
-- ============================================================
DO $$
DECLARE
  v_main_branch UUID;
BEGIN
  SELECT id INTO v_main_branch
  FROM public.branches
  WHERE name = 'Main Branch'
  LIMIT 1;

  IF v_main_branch IS NULL THEN
    RAISE NOTICE 'No Main Branch found — skipping branch_id backfill';
    RETURN;
  END IF;

  UPDATE public.whatsapp_config
  SET branch_id = v_main_branch
  WHERE branch_id IS NULL;

  UPDATE public.whatsapp_contacts
  SET branch_id = v_main_branch
  WHERE branch_id IS NULL;

  UPDATE public.whatsapp_queue
  SET branch_id = v_main_branch
  WHERE branch_id IS NULL;

  UPDATE public.whatsapp_logs
  SET branch_id = v_main_branch
  WHERE branch_id IS NULL;
END $$;

-- ============================================================
-- 4. whatsapp_queue: replace message_type CHECK to include 'purchase_order'
-- ============================================================
DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  -- Find the existing CHECK constraint on message_type
  SELECT c.conname INTO v_constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON c.conrelid = t.oid
  JOIN pg_namespace n ON t.relnamespace = n.oid
  WHERE n.nspname = 'public'
    AND t.relname = 'whatsapp_queue'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%message_type%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.whatsapp_queue DROP CONSTRAINT %I', v_constraint_name);
  END IF;

  ALTER TABLE public.whatsapp_queue
    ADD CONSTRAINT whatsapp_queue_message_type_check
    CHECK (message_type IN (
      'purchase_request',
      'purchase_approved',
      'qc_alert',
      'daily_summary',
      'custom',
      'purchase_order'
    ));
END $$;
