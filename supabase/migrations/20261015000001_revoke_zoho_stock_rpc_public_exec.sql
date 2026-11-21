-- =============================================================================
-- Zoho stock/invoice RPCs — least-privilege EXECUTE: service_role only
-- Forward-only. Callers audited repo-wide (2026-10-15): every RPC below is
-- invoked exclusively by service-role code — TanStack server functions in
-- src/lib/zoho.functions.ts (getSupabaseAdmin) and the zoho-webhook Edge
-- Function (SUPABASE_SERVICE_ROLE_KEY). No browser (anon/authenticated),
-- trigger, SQL, cron, or pg_net caller exists.
--   zoho_reduce_stock         -> syncZohoInvoices
--   zoho_restore_stock        -> syncZohoInvoices, handleInvoiceVoid
--   process_zoho_invoice      -> processZohoInvoiceManual, supabase/functions/zoho-webhook
--   reverse_zoho_invoice      -> reverseZohoInvoice, supabase/functions/zoho-webhook
--   retry_zoho_webhook        -> retryZohoWebhook
--   mark_invoice_zoho_synced  -> pushInvoiceToZoho
--   mark_invoice_zoho_failed  -> pushInvoiceToZoho
--   update_zoho_sync_status   -> pushInvoiceToZoho, retryZohoSync
--
-- All except zoho_reduce_stock/zoho_restore_stock are SECURITY DEFINER and
-- were directly callable by anon via PostgREST (public schema, default PUBLIC
-- EXECUTE) before this migration — bypassing both server-function middleware
-- and the Edge Function token check. zoho_reduce_stock/zoho_restore_stock are
-- SECURITY INVOKER (RLS already blocked anon writes) and are revoked here for
-- defense in depth.
--
-- Statements are self-validating: a wrong argument list raises
-- "function ... does not exist" and fails the migration loudly.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Stock mutators (SECURITY INVOKER)
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.zoho_reduce_stock(uuid, integer, text, text, text, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.zoho_restore_stock(uuid, integer, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.zoho_reduce_stock(uuid, integer, text, text, text, text)
  TO service_role;

GRANT EXECUTE ON FUNCTION public.zoho_restore_stock(uuid, integer, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Webhook stock/invoice mutators (SECURITY DEFINER)
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.process_zoho_invoice(text, text, jsonb, text, text, numeric)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.reverse_zoho_invoice(text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.retry_zoho_webhook(uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.process_zoho_invoice(text, text, jsonb, text, text, numeric)
  TO service_role;

GRANT EXECUTE ON FUNCTION public.reverse_zoho_invoice(text)
  TO service_role;

GRANT EXECUTE ON FUNCTION public.retry_zoho_webhook(uuid)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Sales/sync-queue status mutators (SECURITY DEFINER)
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.mark_invoice_zoho_synced(uuid, text, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.mark_invoice_zoho_failed(uuid, text)
  FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.update_zoho_sync_status(uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mark_invoice_zoho_synced(uuid, text, text)
  TO service_role;

GRANT EXECUTE ON FUNCTION public.mark_invoice_zoho_failed(uuid, text)
  TO service_role;

GRANT EXECUTE ON FUNCTION public.update_zoho_sync_status(uuid, text, text, text, text)
  TO service_role;

-- -----------------------------------------------------------------------------
-- Read-only verification (run manually; NOT executed by this migration):
--
-- SELECT fn.oid::regprocedure AS function, r.rolname,
--        has_function_privilege(r.rolname, fn.oid, 'EXECUTE') AS can_execute
-- FROM pg_proc fn
-- JOIN pg_namespace n ON n.oid = fn.pronamespace
-- CROSS JOIN (VALUES ('anon'),('authenticated'),('service_role'),('postgres')) AS r(rolname)
-- WHERE n.nspname = 'public'
--   AND fn.proname IN ('zoho_reduce_stock','zoho_restore_stock','process_zoho_invoice',
--                      'reverse_zoho_invoice','retry_zoho_webhook','mark_invoice_zoho_synced',
--                      'mark_invoice_zoho_failed','update_zoho_sync_status')
-- ORDER BY 1, 2;
--
-- Expected: postgres/service_role = true; anon/authenticated = false.
--
-- Automated assertions: supabase/tests/zoho_rpc_acl_test.sql (pgTAP).
--
-- Rollback (commented out — this migration is forward-only):
-- GRANT EXECUTE ON FUNCTION public.zoho_reduce_stock(uuid, integer, text, text, text, text) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.zoho_restore_stock(uuid, integer, text) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.process_zoho_invoice(text, text, jsonb, text, text, numeric) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.reverse_zoho_invoice(text) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.retry_zoho_webhook(uuid) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.mark_invoice_zoho_synced(uuid, text, text) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.mark_invoice_zoho_failed(uuid, text) TO PUBLIC;
-- GRANT EXECUTE ON FUNCTION public.update_zoho_sync_status(uuid, text, text, text, text) TO PUBLIC;
