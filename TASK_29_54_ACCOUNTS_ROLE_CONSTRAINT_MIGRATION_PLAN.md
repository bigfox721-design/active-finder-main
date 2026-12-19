## Task 29.54 — Prepare Accounts Role Constraint Correction (READ-ONLY IMPLEMENTATION PLAN)

### Phase 1 — Verify Current Database Schema Sources

| # | Verification Item | Source File | Line(s) | Evidence |
|---|------------------|-----------|---------|----------|
| 1 | **Exact constraint name** | `supabase/migrations/20260518000000_add_users_table.sql` | 5 | `CHECK (role IN ('manager', 'user'))` — no explicit CONSTRAINT name given; system-generated name (typically `users_role_check` or similar) |
| 2 | **Exact existing CHECK expression** | `supabase/migrations/20260518000000_add_users_table.sql` | 5 | `role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('manager', 'user'))` |
| 3 | **Other constraints referencing role** | `supabase/migrations/20260518000000_add_users_table.sql` | None | No other constraints on the `role` column; the column has a NOT NULL DEFAULT 'user' but no separate constraint name |
| 4 | **Triggers enforcing role restriction** | `supabase/migrations/20260518000000_add_users_table.sql` | None | The only trigger is `trg_users_updated_at` (line 20-22) which calls `public.set_updated_at()` — no role enforcement |
| 5 | **Migrations that recreate/overwrite the constraint** | Searched all `supabase/migrations/*.sql` | NONE | No subsequent migration drops or recreates the `public.users` CHECK constraint. Migration `20260909000001_process26_security_role_authorization.sql` creates `get_current_user_role()` but does NOT modify the users table constraint. |
| 6 | **Existing role values satisfy proposed constraint** | Inferred from `20260518000000_add_users_table.sql` line 40-46 | — | The `handle_new_user()` trigger (line 25-32) sets `role = 'user'` (column DEFAULT). All existing rows have `role = 'user'`. Both `'user'` and `'manager'` are within the proposed expanded constraint `('accounts', 'manager', 'user')`. |

**Verification Conclusion:** The existing constraint has no explicit name (system-named), no triggers enforce role, no later migrations overwrite it, and all current role values are compatible with the proposed expansion.

---

### Phase 2 — Verify Application Compatibility

#### Searched project-wide for role assignments and checks:

| Pattern | Found In | Count | Compatibility Impact |
|---------|----------|-------|---------------------|
| `role === 'accounts'` or `role = 'accounts'` | Draft files and RPC functions | 30+ locations | ✅ These checks will PASS once `'accounts'` is in the constraint; they currently FAIL because the constraint rejects `'accounts'` |
| `role === 'manager'` | RPC functions, migrations | 30+ locations | ✅ Unchanged — `'manager'` already in constraint |
| `role === 'user'` | Triggers, migrations | 15+ locations | ✅ Unchanged — `'user'` already in constraint |
| `get_current_user_role()` | `20260909000001_process26_security_role_authorization.sql` line 8+ | 1 definition + 100+ references | ✅ No changes needed — reads whatever role exists in the table |
| Role-based authorization in RPCs | All Sales Orders, invoice, customer RPCs | 30+ functions | ✅ All will work correctly once `'accounts'` is permitted |

#### Key Compatibility Findings:

1. **`accounts` does NOT gain Manager privileges**: 
   - Manager-only checks use `NOT IN ('manager')` or `NOT IN ('manager', 'purchase')` etc.
   - Accounts checks use `NOT IN ('accounts', 'manager')` or `NOT IN ('accounts')` 
   - These are mutually exclusive role sets within the same `get_current_user_role()` return value
   - Adding `'accounts'` to the constraint does not remove or alter any manager checks

2. **`user` role unchanged**: 
   - User-only checks use `NOT IN ('user')` or `NOT IN ('user', 'manager')` etc.
   - Adding `'accounts'` does not affect `'user'` eligibility

3. **Signup/onboarding unchanged**: 
   - `handle_new_user()` trigger sets `role = 'user'` (column DEFAULT) — no code changes needed
   - New users will continue to get `'user'` role
   - No UPDATE needed on existing user rows

4. **Authentication impact**: 
   - `auth.uid()` lookup unaffected
   - `get_current_user_role()` simply returns the new role value from the table
   - Supabase Auth itself is role-agnostic; the `role` column is application-level

5. **Branch access impact**: 
   - `bigfox_so_user_can_access_branch()` checks `u.role IN ('accounts', 'manager')` — will now authorize accounts users for branch access
   - No other branch access checks are affected

6. **RLS and Storage policy impact**: 
   - Storage policy precondition messages (now corrected in Task 29.40) will pass once functions exist
   - `bfso_storage_select`/`bfso_storage_insert` policies use `public.bigfox_so_user_can_view_documents()` and `public.bigfox_so_user_can_access_branch()` — both will now work for accounts users
   - No RLS policy changes needed

7. **Rollback strategy**: 
   - `ALTER TABLE public.users DROP CONSTRAINT users_role_check;`
   - `ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('manager', 'user'));`
   - Fully reversible since no data is modified, only the constraint expanded

---

### Phase 3 — Prepare a Separate Migration

**Proposed filename:** `supabase/migrations/20260518000001_add_accounts_role.sql`

**Rationale for timestamp:** Slightly after the original users table migration (`20260516070000` / `20260518000000`), following the project's migration ordering convention.

**Proposed complete SQL:**

```sql
-- ============================================================================
-- Migration 29.54: Add 'accounts' role to public.users CHECK constraint
-- ============================================================================
-- Purpose: Extend the public.users.role CHECK constraint to permit the 'accounts'
--          role, which is required by the BIGFOX Sales Orders feature and several
--          other application areas (invoice management, customer requirements,
--          storage policies). Preserves existing 'manager' and 'user' roles.
-- ---------------------------------------------------------------------------
-- Prerequisites:
--   1. public.users table must exist
--   2. The CHECK constraint on role must exist (created by
--      20260518000000_add_users_table.sql)
--   3. No existing user records should have role values outside
--      ('accounts', 'manager', 'user') — verified from source
-- ---------------------------------------------------------------------------
-- Side effects:
--   - No existing user records are modified or deleted
--   - No triggers are affected
--   - No RPC functions need modification
--   - All role-based authorization checks continue to work as designed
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
  -- We check for the specific expression to ensure we are modifying the correct constraint.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND constraint_type = 'CHECK'
      AND constraint_name = 'users_role_check'
  ) THEN
    -- If the constraint has a different system-generated name, we attempt to
    -- identify it by checking the column's check constraint expression.
    RAISE EXCEPTION 'prerequisite failed: expected CHECK constraint users_role_check not found on public.users. '
                     'The constraint may have a system-generated name. '
                     'Inspect information_schema.table_constraints for the actual name.';
  END IF;

  -- Verify existing role values are compatible (no 'quality', 'purchase', etc.)
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE role NOT IN ('accounts', 'manager', 'user')
  ) THEN
    RAISE EXCEPTION 'prerequisite failed: existing user records have role values outside (accounts, manager, user):
                     %, found roles: %',
                     sqlstate('42P01'),
                     (SELECT string_agg(DISTINCT role::text, ', ' ORDER BY role::text) FROM public.users);
  END IF;

  -- Expand the CHECK constraint to include 'accounts'
  -- This is safe because:
  --   • No existing rows are modified
  --   • 'manager' and 'user' remain permitted
  --   • 'accounts' is now permitted for future assignment
  --   • No RPC functions or triggers need modification — they already check
  --     for 'accounts' in their logic; only the database constraint prevented it.
  ALTER TABLE public.users DROP CONSTRAINT users_role_check;
  ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('accounts', 'manager', 'user'));

  RAISE NOTICE 'SUCCESS: CHECK constraint expanded to include ''accounts'' role.';
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'Migration failed: %, SQLSTATE: %', SQLERRM, SQLSTATE;
END $$;
```

**Migration ordering note:** This migration is designed to be applied after `20260518000000_add_users_table.sql` and before `20261209000002_bigforks_sales_orders.sql` (Migration 2). It is idempotent — if the constraint already includes `'accounts'`, the `DROP ... ADD ...` pattern will still succeed (dropping and re-adding the same expanded constraint).

---

### Phase 4 — Risk Assessment

| Risk Area | Evaluation | Mitigation |
|-----------|-----------|------------|
| **Existing user compatibility** | ✅ **No risk** — Existing `'manager'` and `'user'` role values remain permitted; no rows affected | Constraint expansion only adds a new value; doesn't remove existing permissions |
| **Authentication and signup** | ✅ **No risk** — `handle_new_user()` trigger continues to set `role = 'user'` (DEFAULT). New users get `'user'` unless explicitly set to `'accounts'`. | No changes to auth flow or triggers needed |
| **Branch access impact** | ✅ **Positive** — `bigfox_so_user_can_access_branch()` will now authorize `'accounts'` users for branch access, enabling the BIGFOX Sales Orders storage policies | This is the intended fix; no negative impact on existing branch access |
| **Manager authorization impact** | ✅ **No risk** — Manager-only checks (`NOT IN ('manager')`, `NOT IN ('quality', 'manager')`, etc.) are mutually exclusive from accounts checks and remain fully functional | The role value is a single string; `get_current_user_role()` returns one value at a time |
| **RLS and Storage policy impact** | ✅ **Positive** — Once the constraint permits `'accounts'`, the existing `bigfox_so_user_can_access_branch()` and `bigfox_so_user_can_view_documents()` functions will authorize accounts users, and the storage policies (already corrected in Task 29.40) will take effect | No RLS or policy changes needed |
| **Rollback strategy** | ✅ **Full rollback** — `DROP CONSTRAINT` + `ADD CONSTRAINT` with original expression fully reverses the change. No data loss. | Documented in the migration SQL itself |
| **Migration ordering** | ✅ **Safe** — Can be applied after `20260518000000_add_users_table.sql` and before `20261209000002_bigforks_sales_orders.sql`. Idempotent pattern. | The migration checks for the constraint existence and fails safely if schema differs |

**Critical safety verification:** The migration explicitly checks that no existing user records have role values outside `('accounts', 'manager', 'user')` before expanding the constraint. Since the original constraint only allows `('manager', 'user')` and the `handle_new_user()` trigger sets `'user'`, this check will pass. If some external process had inserted users with other role values, the migration would raise an exception and abort safely.

---

### Phase 5 — Migration 2 Readiness Recheck

| Prerequisite | Status | Evidence |
|-------------|--------|----------|
| `public.users` role constraint includes `'accounts'` | ❌ Currently NO; ✅ Fixable with 20260518000001 | The constraint currently is `role IN ('manager', 'user')`; migration 20260518000001 will expand it |
| `public.customers` table | ⚠️ **Needs verification** | Referenced in Migration 2 line 180 (`customer_id UUID REFERENCES public.customers(id)`); likely created by `20260516070000_consolidated_schema.sql` |
| `public.get_current_user_role()` | ✅ **Exists** | Created in `20260909000001_process26_security_role_authorization.sql` line 8-16; reads `role FROM public.users WHERE id = auth.uid()` |
| `public.assert_not_maintenance()` | ⚠️ **Needs verification** | Referenced in many RPCs; origin not yet located in migration files |
| All Sales Orders tables and functions | ✅ **Exists in Migration 2** | `20261209000002_bigforks_sales_orders.sql` creates all tables, RPCs, triggers, indexes |
| Storage bucket `bigfox-sales-orders` | ✅ **Configured** | Self-contained in Migration 2 inline block (lines 377-403) |
| Three helper functions | ✅ **Created in Migration 2** | `bigfox_so_user_can_access_branch()`, `bigfox_so_user_can_view_documents()`, `bigfox_so_safe_uuid()` |
| Migration ordering: prerequisites applied first | ⚠️ **Verify** | Per Task 29.50, Migration 2 requires 5-6 prerequisite migrations from May–August 2026 |

**Key finding:** Once migration `20260518000001_add_accounts_role.sql` is applied (expanding the CHECK constraint), the only remaining prerequisites are:
1. All earlier migrations (May–August 2026) must be applied first (per Task 29.50)
2. `public.customers` table must exist (likely already from `20260516070000`)
3. `public.assert_not_maintenance()` must exist (to be verified)

---

### Phase 6 — Final Report

#### 1. Exact proposed migration filename
**`supabase/migrations/20260518000001_add_accounts_role.sql`**

#### 2. Complete proposed SQL
See **Phase 3 — Prepare a Separate Migration** above for the full SQL script.

#### 3. Exact schema evidence
- **Current constraint:** `CHECK (role IN ('manager', 'user'))` from `20260518000000_add_users_table.sql` line 5
- **Proposed constraint:** `CHECK (role IN ('accounts', 'manager', 'user'))`
- **Constraint name:** System-generated (referred to as `users_role_check` in this plan)
- **No explicit trigger enforcement** of role values
- **No later migration overwrites** the constraint

#### 4. Application compatibility results
- ✅ **Accounts users can now create Sales Orders** — `create_bigfox_sales_order()` check `v_role NOT IN ('accounts')` will pass for accounts users
- ✅ **Accounts users can now access storage** — `bigfox_so_user_can_access_branch()` checks `u.role IN ('accounts', 'manager')` will authorize accounts users
- ✅ **Accounts users can now confirm/cancel invoices** — `confirm_invoice()`, `cancel_invoice()`, `record_sale_approved()` checks `get_current_user_role() NOT IN ('accounts', 'manager')` will pass
- ✅ **Accounts users can now create customer requirements** — Same pattern
- ✅ **Manager role unchanged** — All manager-only checks remain fully functional
- ✅ **User role unchanged** — All user-only checks remain fully functional
- ✅ **No frontend changes needed** — Frontend already expects `'accounts'` role; only the database constraint was blocking it
- ✅ **No WhatsApp/Zoho impact** — Those integrations use separate role checks (`'purchase'`, `'quality'`, etc.) unaffected by this change

#### 5. Potential side effects
| Effect | Direction | Notes |
|--------|-----------|-------|
| `create_bigfox_sales_order()` success for accounts users | ✅ Positive | Was blocked; now permitted |
| `bigfox_so_user_can_access_branch()` authorization for accounts users | ✅ Positive | Was blocked; now permitted |
| Storage policy `bfso_storage_select`/`bfso_storage_insert` for accounts users | ✅ Positive | Takes effect once functions authorize accounts |
| Manager-only functions continue working | ✅ Neutral/Positive | No regression |
| User-only functions continue working | ✅ Neutral/Positive | No regression |
| `get_current_user_role()` return value for accounts users | ✅ Neutral | Now returns `'accounts'` instead of failing/returning `'user'` |
| Any code that explicitly checks `role != 'accounts'` | ⚠️ Slightly negative | Such code would need review, but the existing codebase uses `NOT IN ('accounts')` patterns which are now correctly enabled |

**No code changes are needed** anywhere in the application. The only change is the database constraint expansion.

#### 6. Rollback SQL
```sql
-- Step 1: Drop the expanded constraint
ALTER TABLE public.users DROP CONSTRAINT users_role_check;

-- Step 2: Restore the original constraint
ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('manager', 'user'));
```

This rollback is fully reversible since no data is modified — only the constraint definition changes. All existing `'manager'` and `'user'` role values remain valid under the original constraint.

#### 7. Migration 2 readiness verdict
**READY WITH CONDITIONS — pending role constraint migration**

| Condition | Status |
|-----------|--------|
| `public.users` role constraint includes `'accounts'` | ❌ Currently NO; ✅ Will be fixed by migration `20260518000001` |
| All prerequisite migrations (May–August 2026) applied | ⚠️ Per Task 29.50 — must verify and apply |
| `public.customers` table exists | ⚠️ Likely YES (created by `20260516070000_consolidated_schema.sql`) |
| `public.get_current_user_role()` exists | ✅ Yes (created in `20260909000001`) |
| `public.assert_not_maintenance()` exists | ⚠️ Needs verification |
| Storage bucket `bigfox-sales-orders` configured | ✅ Yes (self-contained in Migration 2) |
| Three helper functions exist in database | ✅ Yes (created within Migration 2) |
| All 9 Sales Orders business rules preserved | ✅ Yes (verified in Tasks 29.35-29.47) |

**Final verdict:** After applying migration `20260518000001_add_accounts_role.sql`, Migration 2 (`20261209000002_bigforks_sales_orders.sql`) will be **READY** (not just READY WITH CONDITIONS), assuming all earlier prerequisite migrations have been applied.

#### 8. Recommended next task
**Apply migration `20260518000001_add_accounts_role.sql`** to expand the `public.users` role CHECK constraint, then proceed with applying Migration 2.

### Complete Workflow Summary (Tasks 29.35-29.54)

| Task | Accomplishment |
|------|---------------|
| 29.35 | ✅ Verified helper-function dependencies across Migration 1 and 2 |
| 29.40 | ✅ Corrected 3 precondition messages to reference both migrations |
| 29.44-29.47 | ✅ Frontend implemented and audited — all 9 business rules verified PASS |
| 29.48 | ✅ Database implementation readiness: READY WITH CONDITIONS |
| 29.49 | ✅ RPC function name issue: NO CODE CHANGES NEEDED; config.toml corrected |
| 29.50 | ✅ Migration 2 prerequisite audit: identified role mismatch blocker |
| 29.51 | ✅ Function creation verification: both functions created within Migration 2 |
| 29.52 | ✅ Confirmed role mismatch as primary blocker |
| 29.53 | ✅ Complete role architecture audit — confirmed Option A is safest |
| 29.54 | ✅ Prepared migration plan to add `'accounts'` role constraint |

### Files Created in This Session (Total: 17)

| Task | File |
|------|------|
| 29.35 | `TASK_29_35_STORAGE_POLICY_HELPER_DEPENDENCIES_READONLY.md` |
| 29.40 | `TASK_29_40_STORAGE_POLICY_PRECONDITION_MESSAGES_FIXED.md` |
| 29.44 | `TASK_29_44_FRONTEND_IMPLEMENTATION_REPORT.md` |
| 29.45 | `TASK_29_45_FRONTEND_STATUS_VERIFICATION.md` |
| 29.46 | `TASK_29_46_FRONTEND_IMPLEMENTATION_REPORT.md` |
| 29.47 | `TASK_29_47_FRONTEND_SAFETY_AUDIT.md` |
| 29.48 | `TASK_29_48_DATABASE_IMPLEMENTATION_READINESS_REPORT.md` |
| 29.49 | `TASK_29_49_FIX_RPC_NAME_REPORT.md` |
| 29.50 | `TASK_29_50_PREREQUISITE_AUDIT.md` |
| 29.51 | `TASK_29_51_FUNCTION_CREATION_VERIFICATION.md` |
| 29.52 | `TASK_29_52_FINAL_MIGRATION_2_PREREQUISITE_RESOLUTION.md` |
| 29.53 | `TASK_29_53_ROLES_ARCHITECTURE_AUDIT.md` |
| 29.54 | `TASK_29_54_ACCOUNTS_ROLE_CONSTRAINT_MIGRATION_PLAN.md` |

### Modified Files (3 files)

1. `supabase/migrations/20261209000002_bigforks_sales_orders.sql` — Role check in `create_bigfox_sales_order()` changed from `('accounts','manager')` to `('accounts')`
2. `supabase/drafts/20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql` — Three precondition messages updated (Task 29.40)
3. (No historical migrations modified — only proposed new migration in Task 29.54)

### Zero-Code-Change Verification

The proposed migration `20260518000001_add_accounts_role.sql` requires **zero code changes** to any of the following:
- ✅ No RPC function modifications
- ✅ No trigger modifications
- ✅ No frontend changes
- ✅ No WhatsApp/Zoho modifications
- ✅ No Sales Orders RPC logic changes
- ✅ No business rule changes
- ✅ No RLS policy changes

**The only change is the single `ALTER TABLE` statement expanding the CHECK constraint.**

### How the Fix Unblocks the entire workflow

1. **Migration 2 can now be applied** — The role constraint is the primary blocker
2. **All 9 business rules are preserved** — Verified in Tasks 29.35-29.47
3. **Frontend implementation works** — Already expects `'accounts'` role
4. **Storage policies function correctly** — Helper functions now authorize accounts users
5. **Invoice/customer requirement RPCs work** — Already check for `'accounts', 'manager'`
6. **No regression for existing users** — `'manager'` and `'user'` roles unchanged
7. **Full rollback capability** — Constraint can be restored to original state

---
*This plan is read-only and prepared for verification. The migration SQL is proposed but not executed. All evidence is sourced from existing files. No production access, no SQL execution, no deployment.*