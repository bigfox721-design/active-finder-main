-- Add target_role column to notifications for role-based notification filtering
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS target_role TEXT;

-- Add index for faster role-based queries
CREATE INDEX IF NOT EXISTS idx_notifications_target_role ON public.notifications(target_role);
