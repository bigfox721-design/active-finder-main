CREATE SEQUENCE IF NOT EXISTS public.system_maintenance_fencing_seq;

CREATE TABLE IF NOT EXISTS public.system_maintenance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation TEXT NOT NULL,
  operation_id UUID NOT NULL UNIQUE,
  owner_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  fencing_token BIGINT NOT NULL DEFAULT nextval('public.system_maintenance_fencing_seq'),
  status TEXT NOT NULL CHECK (status IN ('running', 'storage_pending', 'storage_failed', 'completed', 'failed', 'released')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  database_reset_complete BOOLEAN NOT NULL DEFAULT false,
  database_reset_at TIMESTAMPTZ,
  storage_manifest JSONB NOT NULL DEFAULT '[]'::jsonb,
  failed_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  accepted_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_system_maintenance_operation_status
  ON public.system_maintenance (operation, status, expires_at);

ALTER TABLE public.system_maintenance ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS system_maintenance_manager_all ON public.system_maintenance;
CREATE POLICY system_maintenance_manager_all
  ON public.system_maintenance
  FOR ALL TO authenticated
  USING (public.is_manager())
  WITH CHECK (public.is_manager());

-- ----------------------------------------------------------------------------
-- 2. Maintenance mode helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_not_maintenance()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_maintenance_mode() THEN
    RAISE EXCEPTION 'Maintenance in progress; business mutations are temporarily disabled';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_not_maintenance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_not_maintenance() TO authenticated;
CREATE OR REPLACE FUNCTION public.is_maintenance_mode()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.system_maintenance
    WHERE status IN ('running', 'storage_pending', 'storage_failed')
      AND expires_at > now()
  );
$$;

REVOKE ALL ON FUNCTION public.is_maintenance_mode() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_maintenance_mode() TO authenticated;
