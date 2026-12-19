-- ============================================================================
-- Migration: Add 'accounts' role to public.users CHECK constraint
-- Filename: 20261210000001_add_accounts_role.sql
-- Purpose: Expand the public.users.role CHECK constraint to permit the 'accounts'
--          role while preserving existing 'manager' and 'user' roles.
-- ---------------------------------------------------------------------------
-- Prerequisites:
--   1. public.users table must exist
--   2. The CHECK constraint on role must exist (created by
--      20260518000000_add_users_table.sql)
-- ---------------------------------------------------------------------------
-- Side effects:
--   - No existing user records are modified or deleted
--   - No triggers are affected
--   - No RPC functions or other database objects are modified
--   - The NOT NULL requirement on the role column is preserved
-- ---------------------------------------------------------------------------
-- Rollback:
--   ALTER TABLE public.users DROP CONSTRAINT users_role_check;
--   ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('manager', 'user'));
-- ============================================================================

DO $$
BEGIN
  -- Verify public.users table exists
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'users'
  ) THEN
    RAISE EXCEPTION 'prerequisite failed: public.users table does not exist';
  END IF;

  -- Verify the current CHECK constraint exists and has the expected definition.
  -- We check for the constraint name users_role_check which is the expected
  -- name from 20260518000000_add_users_table.sql.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND constraint_type = 'CHECK'
      AND constraint_name = 'users_role_check'
  ) THEN
    RAISE EXCEPTION 'prerequisite failed: CHECK constraint users_role_check not found on public.users. '
                     'The constraint may have a system-generated name. '
                     'Inspect information_schema.table_constraints for the actual name.';
  END IF;

  -- Verify existing role values are compatible (no unexpected roles)
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE role NOT IN ('manager', 'user')
  ) THEN
    RAISE EXCEPTION 'prerequisite failed: existing user records have role values outside (manager, user):
                     %, found roles: %',
                     SQLSTATE '42P01',
                     (SELECT STRING_AGG(DISTINCT role::text, ', ' ORDER BY role::text) FROM public.users);
  END IF;

  -- Expand the CHECK constraint to include 'accounts'
  -- This is safe because:
  --   • No existing rows are modified
  --   • 'manager' and 'user' remain permitted
  --   • 'accounts' is now permitted for future assignment
  --   • No RPC functions, triggers, or other database objects need modification
  --     — they already check for 'accounts' in their logic; only the database
  --     • constraint prevented it.
  ALTER TABLE public.users DROP CONSTRAINT users_role_check;
  ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('accounts', 'manager', 'user'));

  RAISE NOTICE 'SUCCESS: CHECK constraint expanded to include ''accounts'' role.';
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'Migration failed: %, SQLSTATE: %', SQLERRM, SQLSTATE;
END $$;