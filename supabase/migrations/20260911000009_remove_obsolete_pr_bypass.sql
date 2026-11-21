-- ============================================================
-- Step 9: Remove Obsolete Purchase Request Bypass Functions
-- ============================================================
-- The mark_purchased and mark_received functions are obsolete:
--
-- mark_purchased: PR status transitions to 'purchased' via
--   update_po_status when PO is confirmed. No callers remain.
--
-- mark_received: Changed PR status from 'purchased' to
--   'received' WITHOUT updating received_qty. This bypassed
--   the Goods Receipt workflow and created status inconsistencies.
--   The legitimate confirm_receipt function handles PR status
--   transitions properly (updates received_qty + sets status
--   to 'received' only when fully received).
--
-- Both functions are dropped to prevent accidental use.
-- ============================================================

DROP FUNCTION IF EXISTS public.mark_purchased(UUID);
DROP FUNCTION IF EXISTS public.mark_received(UUID);
