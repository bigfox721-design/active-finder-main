-- Add missing columns to inventory_logs
ALTER TABLE public.inventory_logs ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.inventory_logs ADD COLUMN IF NOT EXISTS notes TEXT;

-- Add indexes
CREATE INDEX IF NOT EXISTS idx_inventory_logs_branch_id ON public.inventory_logs(branch_id);
