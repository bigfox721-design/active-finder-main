-- ============================================================================
-- HOTFIX (standalone, columns only)
--
-- Purpose:
--   Add only the new column definitions so that the frontend can connect
--   to a database where the lifecycle migration has not yet been applied.
--   The frontend uses a query-fallback (base columns only) to keep orders
--   visible while the additive DDL is pending.
--
-- What it does:
--   Adds ONLY the new columns, with ADD COLUMN IF NOT EXISTS, so it is
--   idempotent and safe to re-run. No data is inserted, updated, deleted,
--   no constraints are created or changed and no rows are modified.
--
-- Ordering / prerequisites (important):
--   This file is intentionally NOT placed in supabase/migrations, so
--   `supabase db push` does not apply it automatically. It is a stopgap
--   that makes the current frontend read succeed while the full lifecycle
--   migration is pending.
--
--   The full lifecycle migration 20261215000001 depends on the prerequisite
--   migrations (they add the invoice/receipt tables and triggers the lifecycle
--   migration's SQL function bodies reference):
--     1. 20261205000001_incoming_po_document_versioning_retention.sql
--     2. 20261205000002_incoming_po_lifecycle_retention.sql
--     3. 20261205000003_incoming_po_deletion_outlet.sql
--     4. 20261211000001_bigfox_invoice_workflow.sql
--   Because those are pending in the same project, running
--   20261215000001 alone fails (SQL function bodies reference missing
--   invoice tables). Apply the prerequisites first, then
--   20261215000001, or apply this columns-only hotfix first to unblock the
--   UI, then apply the full chain.
--
-- CRITICAL: Adding these columns does NOT by itself activate any of the
-- following features. They require the full migration (20261215000001) plus
-- the prerequisite chain listed above:
--
--   • Sent-status derivation (PO status becomes 'sent'/'draft' based on
--     triplicate receipt completeness via bfso_triplicates_complete()).
--
--   • Triplicate receipt synchronization (triggers bfso_receipts_sync_incoming_po
--     and bfso_invoices_sync_incoming_po calling refresh_incoming_po_status()).
--
--   • Automatic PO linking (trigger bfso_resolve_incoming_po() on
--     bigfox_sales_orders INSERT/UPDATE linking by customer_po_number).
--
--   • Lifecycle audit triggers (bfso_order_sync_incoming_po(), etc.) that
--     maintain PO status in step with sales order changes.
--
--   • Any RPCs or data changes (invoice creation, triplicate receipt, etc.).
--
--   PO status is derived by database functions/triggers, never hand-edited.
--   The columns-only hotfix only makes the schema match the frontend's
--   expected column list; it does not install any of the derivation logic.
-- ============================================================================

-- Sales orders: customer PO reference, normalized PO number key, and the
-- link back to the incoming production order (strict 1:1 once the full
-- migration is applied; the unique index itself is intentionally omitted).
ALTER TABLE public.bigfox_sales_orders
  ADD COLUMN IF NOT EXISTS customer_po_number TEXT,
  ADD COLUMN IF NOT EXISTS po_number_key TEXT,
  ADD COLUMN IF NOT EXISTS incoming_order_id UUID
    REFERENCES public.incoming_production_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sent_reopened_at TIMESTAMPTZ;

-- Incoming production orders: sent lifecycle plus denormalized link to the
-- single sales order that supersedes the PO.
ALTER TABLE public.incoming_production_orders
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sales_order_id UUID
    REFERENCES public.bigfox_sales_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sales_order_number TEXT;
