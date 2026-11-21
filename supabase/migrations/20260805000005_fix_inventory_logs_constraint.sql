-- Fix inventory_logs constraint to include all change types used by triggers
ALTER TABLE public.inventory_logs DROP CONSTRAINT IF EXISTS inventory_logs_change_type_check;
ALTER TABLE public.inventory_logs ADD CONSTRAINT inventory_logs_change_type_check
  CHECK (change_type IN (
    'sale', 'production', 'manual', 'transfer',
    'PRODUCTION_ADD', 'PRODUCTION_REDUCE', 'RETURN', 'ADJUSTMENT',
    'QC_PASS', 'QC_REJECT'
  ));
