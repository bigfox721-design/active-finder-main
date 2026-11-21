-- ============================================================================
-- Task 1: Secure Role and Branch Authorization
-- ============================================================================
-- ROOT CAUSE (audit findings C1 + C2)
--
-- C1  "users_update_own" lets any authenticated user UPDATE their own row with
--     no guard on role/branch_id:
--       supabase/migrations/20260912000006_user_management_rls.sql:46-49
--         CREATE POLICY "users_update_own" ON public.users
--           FOR UPDATE TO authenticated
--           USING (auth.uid() = id)
--           WITH CHECK (auth.uid() = id);
--     A role-preservation guard EXISTED but was DELETED two migrations earlier:
--       supabase/migrations/20260912000001_rls_audit_and_secure.sql:344-352
--         WITH CHECK (auth.uid() = id
--           AND (role IS NOT DISTINCT FROM (SELECT u.role FROM public.users u
--                                          WHERE u.id = auth.uid())
--                OR get_current_user_role() = 'manager'))
--     20260912000006:16-29 drops ALL users policies, then recreates
--     users_update_own WITHOUT that guard. The table CHECK constraint
--     (20260804000000_add_new_roles.sql:16-17) permits 'manager', so a single
--     UPDATE public.users SET role='manager' WHERE id = auth.uid() succeeds.
--
-- C2  Both authorization helpers read that same client-writable table:
--       get_current_user_role()  20260909000001_process26...sql:8-16  -> users.role
--       user_branch_id()         20260912000004_whatsapp...sql:30-38 -> users.branch_id
--     Therefore the self-written value poisons EVERY RLS policy and EVERY
--     SECURITY DEFINER gate that uses either helper.
--
-- FIX (forward-only, minimal, preserves existing users)
--   1. BEFORE INSERT/UPDATE trigger on public.users = authoritative guard that
--      does not depend on RLS. Writes with auth.uid() IS NULL (service-role
--      edge functions, the signup trigger handle_new_user, migrations) are
--      unaffected, so existing flows keep working.
--   2. Tighten the users INSERT/UPDATE policies (defense in depth).
--   3. Explicit role / branch validation inside the two manager RPCs.
--   4. REVOKE anon + PUBLIC EXECUTE on those two RPCs (verified callers are
--      authenticated-only: src/pages/UserManagement.tsx:106,121).
--
-- TRUST MODEL AFTER THIS MIGRATION
--   public.users.role / public.users.branch_id remain the single source of
--   truth for get_current_user_role() / user_branch_id(), but ordinary clients
--   can no longer modify those columns, which re-establishes trust in every
--   downstream policy and RPC.
--
-- COMPATIBILITY
--   Existing manager keeps the role (trigger fires only on change of the
--   privileged columns). Signup (handle_new_user) still creates role='user'.
--   create-user edge function still assigns arbitrary role via service role.
--
-- ROLLBACK: see the commented block at the end of this file.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Authoritative guard: block privilege self-escalation
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.users_prevent_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller UUID := auth.uid();
BEGIN
  -- Service-role clients, the signup trigger and migration/backfill statements
  -- have no JWT subject -> allow (this is the legitimate system/admin path).
  IF v_caller IS NULL THEN
    IF current_user IN (
        'postgres',
        'supabase_admin',
        'supabase_auth_admin',
        'service_role'
    )
    OR COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        (
            NULLIF(current_setting('request.jwt.claims', true), '')
            ::jsonb ->> 'role'
        )
    ) = 'service_role' THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'User context required for this operation';
END IF;

  IF TG_OP = 'INSERT' THEN
    -- A user provisioning their OWN row may only become a plain 'user'
    -- with no branch. Privileged roles and branch assignment are manager ops.
    IF NEW.id = v_caller
       AND (NEW.role IS DISTINCT FROM 'user' OR NEW.branch_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Users may only self-provision as role ''user'' with no branch';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: an ordinary user may not change their own role or branch.
  -- Managers (OLD.role = 'manager') may adjust their own row.
  IF NEW.id = v_caller
     AND (NEW.role IS DISTINCT FROM OLD.role
          OR NEW.branch_id IS DISTINCT FROM OLD.branch_id) THEN
    IF OLD.role IS DISTINCT FROM 'manager' THEN
      RAISE EXCEPTION 'Only managers can change role or branch assignment';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_prevent_privilege_escalation_ins ON public.users;
CREATE TRIGGER users_prevent_privilege_escalation_ins
  BEFORE INSERT ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.users_prevent_privilege_escalation();

DROP TRIGGER IF EXISTS users_prevent_privilege_escalation_upd ON public.users;
CREATE TRIGGER users_prevent_privilege_escalation_upd
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.users_prevent_privilege_escalation();

-- ---------------------------------------------------------------------------
-- 2. Tighten users INSERT / UPDATE policies (defense in depth)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "users_insert_own" ON public.users;
CREATE POLICY "users_insert_own" ON public.users
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = id
    AND role = 'user'
    AND branch_id IS NULL
  );

DROP POLICY IF EXISTS "users_update_own" ON public.users;
CREATE POLICY "users_update_own" ON public.users
  FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND role IS NOT DISTINCT FROM (
      SELECT u.role FROM public.users u WHERE u.id = auth.uid()
    )
    AND branch_id IS NOT DISTINCT FROM (
      SELECT u.branch_id FROM public.users u WHERE u.id = auth.uid()
    )
  );

-- users_manager_update_all (20260912000006:52-55) is intentionally left
-- unchanged: it is the legitimate manager path for changing OTHER users and
-- is now trustworthy because get_current_user_role() can no longer be spoofed.

-- ---------------------------------------------------------------------------
-- 3. Explicit validation in the manager RPCs (signatures unchanged)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_user_branch(
  p_user_id UUID,
  p_branch_id UUID
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role TEXT;
BEGIN
  -- Verify caller is a manager (trusted source after this migration)
  SELECT role INTO v_caller_role
  FROM public.users
  WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only managers can update user branches';
  END IF;

  IF p_branch_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch_id) THEN
    RAISE EXCEPTION 'Branch % does not exist', p_branch_id;
  END IF;

  UPDATE public.users
  SET branch_id = p_branch_id
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User % not found', p_user_id;
  END IF;

  RETURN json_build_object('success', true, 'user_id', p_user_id, 'branch_id', p_branch_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user_role(
  p_user_id UUID,
  p_new_role TEXT
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role TEXT;
BEGIN
  -- Verify caller is a manager (trusted source after this migration)
  SELECT role INTO v_caller_role
  FROM public.users
  WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Only managers can update user roles';
  END IF;

  IF p_new_role NOT IN ('manager', 'user', 'purchase', 'quality', 'accounts') THEN
    RAISE EXCEPTION 'Invalid role: %', p_new_role;
  END IF;

  UPDATE public.users
  SET role = p_new_role
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User % not found', p_user_id;
  END IF;

  RETURN json_build_object('success', true, 'user_id', p_user_id, 'role', p_new_role);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Least privilege on EXECUTE (verified callers are authenticated-only)
--    src/pages/UserManagement.tsx:106 -> update_user_role
--    src/pages/UserManagement.tsx:121 -> update_user_branch
--    The create-user edge function uses the service-role client and upserts
--    public.users directly; it does not call these RPCs.
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.update_user_role(UUID, TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.update_user_branch(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_role(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_user_branch(UUID, UUID) TO authenticated, service_role;

-- get_current_user_role() / user_branch_id() are intentionally left executable:
-- they are read-only SECURITY DEFINER helpers evaluated inside nearly every
-- RLS policy, and revoking them would break policy evaluation for no benefit.

-- ============================================================================
-- ROLLBACK (run manually only if this migration must be undone)
-- ============================================================================
-- DROP TRIGGER IF EXISTS users_prevent_privilege_escalation_ins ON public.users;
-- DROP TRIGGER IF EXISTS users_prevent_privilege_escalation_upd ON public.users;
-- DROP FUNCTION IF EXISTS public.users_prevent_privilege_escalation();
--
-- DROP POLICY IF EXISTS "users_insert_own" ON public.users;
-- CREATE POLICY "users_insert_own" ON public.users
--   FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);
-- DROP POLICY IF EXISTS "users_update_own" ON public.users;
-- CREATE POLICY "users_update_own" ON public.users
--   FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
--
-- (Restore the pre-migration bodies of update_user_role / update_user_branch
--  from 20260912000007_update_user_branch.sql:4-62, then:)
-- GRANT EXECUTE ON FUNCTION public.update_user_role(UUID, TEXT) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.update_user_branch(UUID, UUID) TO PUBLIC, anon;
-- ============================================================================
