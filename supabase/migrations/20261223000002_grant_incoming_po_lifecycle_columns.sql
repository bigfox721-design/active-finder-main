-- ============================================================================
-- FIX: Incoming Production Orders detail page: permission denied for table
--      incoming_production_orders
--
-- Root cause:
--   Production applies least-privilege column-level SELECT grants to the
--   `authenticated` role for incoming_production_orders (not table-level
--   SELECT). Migration 20261215000001_incoming_po_sent_lifecycle added the
--   lifecycle columns sent_at, sent_by, sales_order_id and sales_order_number,
--   but did not extend those column grants. The app queries
--   INCOMING_PO_ORDER_COLUMNS (which includes the new columns), so Postgres
--   rejects the query with `permission denied for table
--   incoming_production_orders`. The client fallback only handles missing
--   columns (42703), not permission denied (42501).
--
-- Fix:
--   Extend the least-privilege column SELECT grant to the four lifecycle
--   columns only. No table-level privilege, no data change, and no RLS policy
--   change. RLS policy incoming_po_select still restricts rows by role/branch.
-- ============================================================================

GRANT SELECT (
  sent_at,
  sent_by,
  sales_order_id,
  sales_order_number
) ON TABLE public.incoming_production_orders TO authenticated;
