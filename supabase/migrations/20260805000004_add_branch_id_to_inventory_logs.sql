-- Add branch_id to inventory_logs
ALTER TABLE public.inventory_logs ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL;

-- Add index for branch_id
CREATE INDEX IF NOT EXISTS idx_inventory_logs_branch_id ON public.inventory_logs(branch_id);
