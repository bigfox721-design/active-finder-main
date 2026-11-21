-- Add customer_requirement column to monthly_targets for Process 2: Customer Requirement → Production Quantity
-- Production Required = max(0, customer_requirement - existing_finished_stock)

ALTER TABLE public.monthly_targets
ADD COLUMN IF NOT EXISTS customer_requirement INT NOT NULL DEFAULT 0;
