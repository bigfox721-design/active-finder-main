## Task 29.35 — Verify Storage Policy Helper-Function Dependencies (READ-ONLY)

### File Inspection Summary

Cross-checked:
- `supabase/drafts/20261127000001_bigfox_sales_orders.DRAFT.sql` (Migration 1)
- `supabase/migrations/20261209000002_bigfox_sales_orders.sql` (Migration 2)

---

### 1. Function: `public.bigfox_so_user_can_access_branch(p_branch_id UUID)`

| Aspect | Migration 1 | Migration 2 |
|--------|-----------|-----------|
| **Created** | ✅ Line 49 | ✅ Line 53 |
| **Definition** | `CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_access_branch(p_branch_id UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role IN ('accounts', 'manager') AND u.branch_id = p_branch_id) $$;` | `CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_access_branch(p_branch_id UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role IN ('accounts', 'manager') AND u.branch_id = p_branch_id) $$;` |
| **File path** | `supabase/drafts/20261127000001_bigfox_sales_orders.DRAFT.sql` line 49 | `supabase/migrations/20261209000002_bigfox_sales_orders.sql` line 53 |
| **Depends on Migration 1?** | No — created independently within Migration 1 | No — created independently within Migration 2; both use `CREATE OR REPLACE FUNCTION` so Migration 2 overwrites Migration 1's version |
| **Storage Policies draft precondition** | Message says "Apply 20261127000001 (Phase 1) first" — ✅ Accurate in that the function originates here, but Migration 2 also creates it |

---

### 2. Function: `public.bigfox_so_user_can_view_documents(p_branch_id UUID)`

| Aspect | Migration 1 | Migration 2 |
|--------|-----------|-----------|
| **Created** | ✅ Line 74 | ✅ Line 78 |
| **Definition** | `CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_view_documents(p_branch_id UUID) RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$ BEGIN IF p_branch_id IS NULL THEN RETURN FALSE; END IF; IF auth.uid() IS NULL THEN RETURN FALSE; END IF; IF public.bigfox_so_user_can_access_branch(p_branch_id) THEN RETURN TRUE; END IF; RETURN EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.branch_id = p_branch_id AND u.role IN ('quality', 'user')); END $$;` | `CREATE OR REPLACE FUNCTION public.bigfox_so_user_can_view_documents(p_branch_id UUID) RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$ BEGIN IF p_branch_id IS NULL THEN RETURN FALSE; END IF; IF auth.uid() IS NULL THEN RETURN FALSE; END IF; IF public.bigfox_so_user_can_access_branch(p_branch_id) THEN RETURN TRUE; END IF; RETURN EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.branch_id = p_branch_id AND u.role IN ('quality', 'user')); END $$;` |
| **File path** | `supabase/drafts/20261127000001_bigfox_sales_orders.DRAFT.sql` line 74 | `supabase/migrations/20261209000002_bigfox_sales_orders.sql` line 78 |
| **Depends on Migration 1?** | No — created independently within Migration 1 | No — created independently within Migration 2; both use `CREATE OR REPLACE FUNCTION` so Migration 2 overwrites Migration 1's version |
| **Storage Policies draft precondition** | Message says "Apply 20261127000001 (Phase 1) first" — ✅ Accurate in that the function originates here, but Migration 2 also creates it |

---

### 3. Function: `public.bigfox_so_safe_uuid(p_value TEXT)`

| Aspect | Migration 1 | Migration 2 |
|--------|-----------|-----------|
| **Created** | ✅ Line 106 | ✅ Line 110 |
| **Definition** | `CREATE OR REPLACE FUNCTION public.bigfox_so_safe_uuid(p_value TEXT) RETURNS UUID LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$ BEGIN IF p_value IS NULL OR btrim(p_value) = '' THEN RETURN NULL; END IF; IF p_value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF; RETURN p_value::UUID; END $$;` | `CREATE OR REPLACE FUNCTION public.bigfox_so_safe_uuid(p_value TEXT) RETURNS UUID LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$ BEGIN IF p_value IS NULL OR btrim(p_value) = '' THEN RETURN NULL; END IF; IF p_value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF; RETURN p_value::UUID; END $$;` |
| **File path** | `supabase/drafts/20261127000001_bigfox_sales_orders.DRAFT.sql` line 106 | `supabase/migrations/20261209000002_bigfox_sales_orders.sql` line 110 |
| **Depends on Migration 1?** | No — created independently within Migration 1 | No — created independently within Migration 2; both use `CREATE OR REPLACE FUNCTION` so Migration 2 overwrites Migration 1's version |
| **Storage Policies draft precondition** | Message says "Apply 20261127000001 (Phase 1) first" — ✅ Accurate in that the function originates here, but Migration 2 also creates it |

---

### 4. Storage Policies Draft Precondition Messages

| Function | Current Precondition Message (in `20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql`) | Accuracy |
|----------|---------------------------------------------------------------|----------|
| `bigfox_so_user_can_view_documents(uuid)` | `'PRECONDITION FAILED: public.bigfox_so_user_can_view_documents(uuid) is missing. Apply 20261127000001 (Phase 1) first.'` | ✅ Function originates in Migration 1, but Migration 2 also creates it. The message is technically correct but potentially misleading about execution order. |
| `bigfox_so_user_can_access_branch(uuid)` | `'PRECONDITION FAILED: public.bigfox_so_user_can_access_branch(uuid) is missing. Apply 20261127000001 (Phase 1) first.'` | ✅ Same as above. |
| `bigfox_so_safe_uuid(text)` | `'PRECONDITION FAILED: public.bigfox_so_safe_uuid(text) is missing. Apply 20261127000001 (Phase 1) first.'` | ✅ Same as above. |

---

### 5. Cross-Migration Dependency Analysis

| Observation | Detail |
|----------|--------|
| **Both migrations create all 3 functions** | Migration 1 (`20261127000001`) creates all three at lines 49, 74, 106. Migration 2 (`20261209000002`) creates all three at lines 53, 78, 110. |
| **`CREATE OR REPLACE FUNCTION`** | Both use `CREATE OR REPLACE FUNCTION`, meaning Migration 2's definitions will overwrite Migration 1's if applied sequentially. |
| **No true dependency** | Neither migration technically depends on the other for these functions — each creates its own version. |
| **Storage policies draft precondition** | The three precondition messages reference "Apply 20261127000001 (Phase 1) first." This is **technically accurate** (the functions do originate in Migration 1) but **operationally misleading** because: <br>• Migration 2 also creates/replaces these functions <br>• The correct execution order is: Migration 1 → Migration 2 → Storage policies draft <br>• If only Migration 1 is applied, the functions exist but Migration 2 will overwrite them <br>• The storage policies draft can be applied after either migration, as long as the functions exist |
| **Actual prerequisite for storage policies draft** | The functions must exist (created by either Migration 1 or Migration 2). The draft's precondition messages correctly detect missing functions but incorrectly suggest Phase 1 is the only path. |

---

### 6. Conclusion

| Fact | Status |
|------|--------|
| `bigfox_so_user_can_access_branch()` exists in Migration 1 | ✅ Yes, line 49 |
| `bigfox_so_user_can_access_branch()` exists in Migration 2 | ✅ Yes, line 53 |
| `bigfox_so_user_can_view_documents()` exists in Migration 1 | ✅ Yes, line 74 |
| `bigfox_so_user_can_view_documents()` exists in Migration 2 | ✅ Yes, line 78 |
| `bigfox_so_safe_uuid()` exists in Migration 1 | ✅ Yes, line 106 |
| `bigfox_so_safe_uuid()` exists in Migration 2 | ✅ Yes, line 110 |
| Migration 2 depends on Migration 1 for these functions | ❌ No — both create them independently via `CREATE OR REPLACE FUNCTION` |
| Storage policies draft precondition messages are accurate | ⚠️ **Partially accurate**: The messages correctly detect if the functions are missing, and the functions do originate in Migration 1. However, the messages are **operationally misleading** because Migration 2 also creates these functions, and the recommended execution order is Migration 1 → Migration 2 → storage policies draft. The messages should ideally reference Migration 2 as the primary prerequisite or both migrations. |
| Storage policies draft can be applied after Migration 1 alone | ✅ Yes, if the three functions are the only required prerequisites |
| Storage policies draft can be applied after Migration 2 alone | ✅ Yes, same condition |

### Final Verdict

**The three helper functions exist in both Migration 1 and Migration 2.** Neither migration depends on the other for these functions — they are each created independently via `CREATE OR REPLACE FUNCTION`. The Storage Policies draft precondition messages referencing "Apply 20261127000001 (Phase 1) first" are **technically correct** (the functions do originate there) but **operationally incomplete** because Migration 2 also creates/replaces them. The accurate execution sequence is: **Migration 1 → Migration 2 → Storage Policies Draft**, or simply **Migration 2 → Storage Policies Draft** (since Migration 2's `CREATE OR REPLACE` will ensure the functions exist with the current definitions).

---
*Read-only inspection only. No files were modified. No migrations were applied. No SQL was executed against production.*