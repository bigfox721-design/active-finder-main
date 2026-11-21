-- =============================================================
-- Add credential storage columns to zoho_config
-- Migration: 20260831000001
-- =============================================================

-- Add credential columns (encrypted at rest by Supabase if configured)
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS client_secret TEXT;
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS refresh_token TEXT;
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS access_token TEXT;
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS access_token_expires_at TIMESTAMPTZ;
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS redirect_uri TEXT;
ALTER TABLE public.zoho_config ADD COLUMN IF NOT EXISTS zoho_domain TEXT NOT NULL DEFAULT 'com';

-- Add stock on hand column to products for reconciliation
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS zoho_stock_on_hand INTEGER;
