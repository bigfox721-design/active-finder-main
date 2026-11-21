-- ============================================================================
-- pgTAP regression tests: Zoho RPC least-privilege EXECUTE
-- Run with:  npx supabase test db   (from the project root; requires local stack)
-- Verifies migration 20261015000001_revoke_zoho_stock_rpc_public_exec.sql
-- Asserts, for all eight audited RPCs:
--   * the exact signature exists (guards against silent argument-list drift)
--   * anon and authenticated CANNOT EXECUTE
--   * service_role CAN EXECUTE (the only legitimate caller)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = extensions, public, pg_temp;

BEGIN;
SELECT plan(32);

-- ---------------------------------------------------------------------------
-- 1. Signature existence (8) — a later CREATE OR REPLACE with different
--    arguments would otherwise silently bypass the REVOKE statements.
-- ---------------------------------------------------------------------------
SELECT ok(to_regprocedure('public.zoho_reduce_stock(uuid, integer, text, text, text, text)') IS NOT NULL,
  'zoho_reduce_stock(uuid, integer, text, text, text, text) exists');
SELECT ok(to_regprocedure('public.zoho_restore_stock(uuid, integer, text)') IS NOT NULL,
  'zoho_restore_stock(uuid, integer, text) exists');
SELECT ok(to_regprocedure('public.process_zoho_invoice(text, text, jsonb, text, text, numeric)') IS NOT NULL,
  'process_zoho_invoice(text, text, jsonb, text, text, numeric) exists');
SELECT ok(to_regprocedure('public.reverse_zoho_invoice(text)') IS NOT NULL,
  'reverse_zoho_invoice(text) exists');
SELECT ok(to_regprocedure('public.retry_zoho_webhook(uuid)') IS NOT NULL,
  'retry_zoho_webhook(uuid) exists');
SELECT ok(to_regprocedure('public.mark_invoice_zoho_synced(uuid, text, text)') IS NOT NULL,
  'mark_invoice_zoho_synced(uuid, text, text) exists');
SELECT ok(to_regprocedure('public.mark_invoice_zoho_failed(uuid, text)') IS NOT NULL,
  'mark_invoice_zoho_failed(uuid, text) exists');
SELECT ok(to_regprocedure('public.update_zoho_sync_status(uuid, text, text, text, text)') IS NOT NULL,
  'update_zoho_sync_status(uuid, text, text, text, text) exists');

-- ---------------------------------------------------------------------------
-- 2. anon must NOT execute (8)
-- ---------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('anon', 'public.zoho_reduce_stock(uuid, integer, text, text, text, text)', 'EXECUTE'),
  'anon cannot EXECUTE zoho_reduce_stock');
SELECT ok(NOT has_function_privilege('anon', 'public.zoho_restore_stock(uuid, integer, text)', 'EXECUTE'),
  'anon cannot EXECUTE zoho_restore_stock');
SELECT ok(NOT has_function_privilege('anon', 'public.process_zoho_invoice(text, text, jsonb, text, text, numeric)', 'EXECUTE'),
  'anon cannot EXECUTE process_zoho_invoice');
SELECT ok(NOT has_function_privilege('anon', 'public.reverse_zoho_invoice(text)', 'EXECUTE'),
  'anon cannot EXECUTE reverse_zoho_invoice');
SELECT ok(NOT has_function_privilege('anon', 'public.retry_zoho_webhook(uuid)', 'EXECUTE'),
  'anon cannot EXECUTE retry_zoho_webhook');
SELECT ok(NOT has_function_privilege('anon', 'public.mark_invoice_zoho_synced(uuid, text, text)', 'EXECUTE'),
  'anon cannot EXECUTE mark_invoice_zoho_synced');
SELECT ok(NOT has_function_privilege('anon', 'public.mark_invoice_zoho_failed(uuid, text)', 'EXECUTE'),
  'anon cannot EXECUTE mark_invoice_zoho_failed');
SELECT ok(NOT has_function_privilege('anon', 'public.update_zoho_sync_status(uuid, text, text, text, text)', 'EXECUTE'),
  'anon cannot EXECUTE update_zoho_sync_status');

-- ---------------------------------------------------------------------------
-- 3. authenticated must NOT execute (8)
-- ---------------------------------------------------------------------------
SELECT ok(NOT has_function_privilege('authenticated', 'public.zoho_reduce_stock(uuid, integer, text, text, text, text)', 'EXECUTE'),
  'authenticated cannot EXECUTE zoho_reduce_stock');
SELECT ok(NOT has_function_privilege('authenticated', 'public.zoho_restore_stock(uuid, integer, text)', 'EXECUTE'),
  'authenticated cannot EXECUTE zoho_restore_stock');
SELECT ok(NOT has_function_privilege('authenticated', 'public.process_zoho_invoice(text, text, jsonb, text, text, numeric)', 'EXECUTE'),
  'authenticated cannot EXECUTE process_zoho_invoice');
SELECT ok(NOT has_function_privilege('authenticated', 'public.reverse_zoho_invoice(text)', 'EXECUTE'),
  'authenticated cannot EXECUTE reverse_zoho_invoice');
SELECT ok(NOT has_function_privilege('authenticated', 'public.retry_zoho_webhook(uuid)', 'EXECUTE'),
  'authenticated cannot EXECUTE retry_zoho_webhook');
SELECT ok(NOT has_function_privilege('authenticated', 'public.mark_invoice_zoho_synced(uuid, text, text)', 'EXECUTE'),
  'authenticated cannot EXECUTE mark_invoice_zoho_synced');
SELECT ok(NOT has_function_privilege('authenticated', 'public.mark_invoice_zoho_failed(uuid, text)', 'EXECUTE'),
  'authenticated cannot EXECUTE mark_invoice_zoho_failed');
SELECT ok(NOT has_function_privilege('authenticated', 'public.update_zoho_sync_status(uuid, text, text, text, text)', 'EXECUTE'),
  'authenticated cannot EXECUTE update_zoho_sync_status');

-- ---------------------------------------------------------------------------
-- 4. service_role CAN execute (8) — the sole legitimate caller
-- ---------------------------------------------------------------------------
SELECT ok(has_function_privilege('service_role', 'public.zoho_reduce_stock(uuid, integer, text, text, text, text)', 'EXECUTE'),
  'service_role can EXECUTE zoho_reduce_stock');
SELECT ok(has_function_privilege('service_role', 'public.zoho_restore_stock(uuid, integer, text)', 'EXECUTE'),
  'service_role can EXECUTE zoho_restore_stock');
SELECT ok(has_function_privilege('service_role', 'public.process_zoho_invoice(text, text, jsonb, text, text, numeric)', 'EXECUTE'),
  'service_role can EXECUTE process_zoho_invoice');
SELECT ok(has_function_privilege('service_role', 'public.reverse_zoho_invoice(text)', 'EXECUTE'),
  'service_role can EXECUTE reverse_zoho_invoice');
SELECT ok(has_function_privilege('service_role', 'public.retry_zoho_webhook(uuid)', 'EXECUTE'),
  'service_role can EXECUTE retry_zoho_webhook');
SELECT ok(has_function_privilege('service_role', 'public.mark_invoice_zoho_synced(uuid, text, text)', 'EXECUTE'),
  'service_role can EXECUTE mark_invoice_zoho_synced');
SELECT ok(has_function_privilege('service_role', 'public.mark_invoice_zoho_failed(uuid, text)', 'EXECUTE'),
  'service_role can EXECUTE mark_invoice_zoho_failed');
SELECT ok(has_function_privilege('service_role', 'public.update_zoho_sync_status(uuid, text, text, text, text)', 'EXECUTE'),
  'service_role can EXECUTE update_zoho_sync_status');

-- ---------------------------------------------------------------------------
-- Finish
-- ---------------------------------------------------------------------------
SELECT * FROM finish();
ROLLBACK;
