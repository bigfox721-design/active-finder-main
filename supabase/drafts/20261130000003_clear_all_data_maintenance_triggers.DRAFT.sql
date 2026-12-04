-- ============================================================================
-- MAINTENANCE TRIGGERS (DRAFT, NOT APPLIED)
-- Blocks business writes during Clear All Data maintenance mode.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.block_business_write_during_maintenance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_maintenance_mode() THEN
    RAISE EXCEPTION 'Maintenance in progress; business mutations are temporarily disabled';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Example triggers (repeat for every business table):
-- DROP TRIGGER IF EXISTS trg_products_maintenance ON public.products;
-- CREATE TRIGGER trg_products_maintenance
-- BEFORE INSERT OR UPDATE OR DELETE ON public.products
-- FOR EACH ROW EXECUTE FUNCTION public.block_business_write_during_maintenance();

-- Note: This does not block Storage uploads; Storage policies are required for that.
-- Reset and recovery operations must run with maintenance mode active.
