-- ============================================================================
-- FIX: BIGFOX Sales Orders branch access for Managers
--
-- Managers do not have users.branch_id populated; their server-authoritative
-- active branch lives in public.user_branch_selection.selected_branch_id.
-- The original bigfox_so_user_can_access_branch() helper only checked
-- users.branch_id, which denied managers access to every BigFox Sales Order
-- table and RPC (resulting in an empty Sales Orders page).
--
-- This aligns BIGFOX Sales Orders with the existing Incoming Production Order
-- authorization rule:
--   * manager  -> user_branch_selection.selected_branch_id = p_branch_id
--   * accounts -> users.branch_id = p_branch_id
--   * all other roles remain denied by this helper (document visibility keeps
--     its existing quality/user read-only rule through the same check).
--
-- Security properties are unchanged: SECURITY DEFINER, STABLE, fixed
-- search_path, NULL/missing selection denies, and only accounts/manager are
-- recognized here. Function privileges are retained by CREATE OR REPLACE.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_access_branch(p_branch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_branch_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = auth.uid()
        AND (
          (
            u.role = 'manager'
            AND EXISTS (
              SELECT 1
              FROM public.user_branch_selection s
              WHERE s.user_id = u.id
                AND s.selected_branch_id IS NOT NULL
                AND s.selected_branch_id = p_branch_id
            )
          )
          OR (
            u.role = 'accounts'
            AND u.branch_id = p_branch_id
          )
        )
    );
$$;

COMMENT ON FUNCTION public.bigfox_so_user_can_access_branch(UUID) IS
  'Branch authorization for BIGFOX Sales Orders: managers use user_branch_selection.selected_branch_id; accounts use users.branch_id. NULL or missing selection denies.';
