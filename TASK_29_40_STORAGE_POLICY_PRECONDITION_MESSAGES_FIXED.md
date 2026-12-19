## Task 29.40 — Correct Storage Policy Helper-Function Precondition Messages

### File Modified
`supabase/drafts/20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql`

### Changes Made
Updated only the three helper-function precondition error messages at lines 42, 45, and 48. Changed the prerequisite from "Apply 20261127000001 (Phase 1) first" to "Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first".

### Before → After

| Line | Function | Before | After |
|------|----------|--------|-------|
| 42 | `bigfox_so_user_can_view_documents(uuid)` | `Apply 20261127000001 (Phase 1) first` | `Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first` |
| 45 | `bigfox_so_user_can_access_branch(uuid)` | `Apply 20261127000001 (Phase 1) first` | `Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first` |
| 48 | `bigfox_so_safe_uuid(text)` | `Apply 20261127000001 (Phase 1) first` | `Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first` |

### What Was NOT Changed
- ✅ `bfso_storage_select` policy (lines 86-91) — unchanged
- ✅ `bfso_storage_insert` policy (lines 95-110) — unchanged, including EXISTS subquery on `public.bigfox_sales_orders`, status `('draft', 'confirmed')`
- ✅ Bucket precondition on line 52 — unchanged (correctly references Migration 1 for bucket setup)
- ✅ No other files modified
- ✅ No SQL executed, no migrations applied, no deployments

### Rationale
The three helper functions (`bigfox_so_user_can_view_documents`, `bigfox_so_user_can_access_branch`, `bigfox_so_safe_uuid`) are created in **both** Migration 1 (`20261127000001`) and Migration 2 (`20261209000002`). The original precondition messages only referenced Migration 1, which was incomplete since Migration 2 also creates these functions. The updated messages accurately reflect that either migration provides the required functions.

### Diff (3 lines changed)
```diff
--- a/supabase/drafts/20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql
+++ b/supabase/drafts/20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql
@@ -41,8 +41,8 @@
-    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_user_can_view_documents(uuid) is missing. Apply 20261127000001 (Phase 1) first';
+    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_user_can_view_documents(uuid) is missing. Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first';
@@ -44,8 +44,8 @@
-    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_user_can_access_branch(uuid) is missing. Apply 20261127000001 (Phase 1) first';
+    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_user_can_access_branch(uuid) is missing. Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first';
@@ -47,8 +47,8 @@
-    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_safe_uuid(text) is missing. Apply 20261127000001 (Phase 1) first';
+    RAISE EXCEPTION 'PRECONDITION FAILED: public.bigfox_so_safe_uuid(text) is missing. Apply 20261127000001 (Phase 1) or 20261209000002_bigfox_sales_orders migration first';
```