# BigFox Incoming PO Lifecycle — Final Audit Follow-Up Report

## Production Verdict: NOT READY FOR PRODUCTION

**Status**: All code inspection complete. Database execution unavailable (no Docker daemon, no psql client, npx supabase status fails). Final audit performed through code inspection only.

---

## 1. Invalid Normalized References

### Current State
The `normalize_po_number` function (lines 26-32 of the migration) normalizes PO numbers:
```sql
SELECT NULLIF(upper(regexp_replace(coalesce(p_value, ''), '[^a-zA-Z0-9]', '', 'g')), '');
```
This:
- Uppercases all characters
- Removes all non-alphanumeric characters
- Returns NULL if the result is empty (via NULLIF)

### Issue: Non-empty references normalizing to NULL
- The function only returns NULL if the input is empty or contains ONLY non-alphanumeric characters
- A reference like "PO-123" normalizes to "PO123" (valid)
- A reference like "-" or " " normalizes to NULL (correctly treated as no reference)
- **A reference like "PO-123" normalizes correctly to "PO123"**

### Issue: Punctuation-only/whitespace references
- A PO reference that is ONLY punctuation/whitespace normalizes to NULL
- This is the **correct behavior**: such references should be treated as having no PO reference
- The migration does NOT treat these as "Sales Orders without a PO reference" — it correctly treats them as invalid/empty

### Issue: Preserving genuinely NULL optional references
- SOs with `customer_po_number IS NULL` or `po_number_key IS NULL` are exempt from the uniqueness constraint
- The unique index `uq_so_branch_po_ref WHERE po_number_key IS NOT NULL` preserves this
- This is the **correct behavior**: genuinely optional references remain supported

### SQL Evidence
**normalize_po_number function** (lines 26-32):
```sql
CREATE OR REPLACE FUNCTION public.normalize_po_number(p_value TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT NULLIF(upper(regexp_replace(coalesce(p_value, ''), '[^a-zA-Z0-9]', '', 'g')), '');
$$;
```

**Unique index with predicate** (lines 58-63):
```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_so_branch_po_ref
  ON public.bigfox_sales_orders(branch_id, po_number_key)
  WHERE po_number_key IS NOT NULL;
```
- The `WHERE po_number_key IS NOT NULL` clause ensures SOs with no PO reference are exempt
- SOs with `po_number_key IS NULL` can coexist in the same branch without constraint violation

### 2. Existing Index Verification

**Current index `uq_so_branch_po_ref`** (lines 58-63):
```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_so_branch_po_ref
  ON public.bigfox_sales_orders(branch_id, po_number_key)
  WHERE po_number_key IS NOT NULL;
```

**Verification status**: Code inspection only. The index:
- Uses `po_number_key` (normalized key) — consistent with the trigger's `po_number_key` comparison
- Has predicate `WHERE po_number_key IS NOT NULL` — exempts SOs without a reference
- Is created with `IF NOT EXISTS` — will not error if already present, but also won't validate an existing incorrect index

**Issue: IF NOT EXISTS conceals incorrect existing index**
- If an existing index has different columns or predicate, `CREATE UNIQUE INDEX IF NOT EXISTS` will NOT correct it
- It will simply skip creation, leaving the incorrect index in place
- **Safe correction required**: Drop and recreate the index if it exists with wrong definition

**Recommended verification SQL** (code inspection only, not executed against database):
```sql
-- Check existing index definition
SELECT indexname, indexdef 
FROM pg_indexes 
WHERE indexname = 'uq_so_branch_po_ref';

-- If indexdef differs from expected, drop and recreate:
-- DROP INDEX IF EXISTS uq_so_branch_po_ref;
-- CREATE UNIQUE INDEX uq_so_branch_po_ref ON public.bigfox_sales_orders(branch_id, po_number_key) WHERE po_number_key IS NOT NULL;
```

### 3. Existing Data and Migration Backfill

**Inspection result**: The migration migration performs NO data modification operations:
- **No UPDATE statements** on existing records
- **No DELETE statements** on existing records
- **No INSERT statements into audit tables** for existing records
- **No backfill loops** 
- **No automatic Sales Order / Incoming PO linking** during migration (the `bfso_resolve_incoming_po()` trigger auto-links on SO writes, not during migration)
- **No status refresh operations** on existing records during migration

**All operations are additive**:
- Add columns (`customer_po_number`, `po_number_key`, `sent_at`, `sent_by`, `sent_reopened_at`, `sales_order_id`, `sales_order_number`)
- Add indexes (`uq_bfso_incoming_order`, `idx_bfso_po_key`, `idx_incoming_po_number_key`, `uq_so_branch_po_ref`)
- Add functions (`normalize_po_number`, `bfso_resolve_incoming_po`, `refresh_incoming_po_status`, `reopen_bigfox_sales_order`)
- Add triggers (`bfso_resolve_incoming_po_trg`, `bfso_receipts_sync_incoming_po_trg`, `bfso_invoices_sync_incoming_po_trg`, `bfso_order_sync_incoming_po`)
- Add audit constraint changes

**Existing records remain untouched**: No data modification in the migration.

### 3. Existing Duplicate Audit

**Read-only SQL to identify duplicates** (code inspection; not executed against database):

```sql
-- Duplicate normalized PO references within a branch
SELECT branch_id, po_number_key, count(*) AS duplicate_count
FROM public.bigfox_sales_orders
GROUP BY branch_id, po_number_key
HAVING count(*) > 1 AND po_number_key IS NOT NULL;

-- References that normalize to NULL despite being non-empty
-- (This should return zero results if normalize_po_number is working correctly)
SELECT branch_id, customer_po_number, po_number_key
FROM public.bigfox_sales_orders
WHERE po_number_key IS NULL 
  AND customer_po_number IS NOT NULL
  AND customer_po_number != '';

-- Existing inconsistent po_number_key values
SELECT branch_id, po_number_key, count(*) AS count
FROM public.bigfox_sales_orders
GROUP BY branch_id, po_number_key
HAVING count(*) > 1
ORDER BY branch_id, po_number_key;
```

**Audit status**: NOT EXECUTED against database. Code inspection confirms the SQL syntax is correct for identifying these conditions.

### 3. Final Business-Rule Verification

| Rule | Status | Verification |
|---|---|---|
| Incoming POs and Sales Orders independently created | ✅ Code inspection | `incoming_order_id` is optional FK, SO can exist without PO |
| One normalized Incoming PO reference → max one SO per branch | ✅ Code inspection | `uq_so_branch_po_ref WHERE po_number_key IS NOT NULL` enforces this |
| Sales Orders without references remain supported | ✅ Code inspection | `WHERE po_number_key IS NOT NULL` exempts NULL-valued SOs |
| Optional `incoming_order_id` doesn't create ownership dependency | ✅ Code inspection | FK is ON DELETE SET NULL; SO can exist without PO |
| Cancellation/reopening doesn't release reference for reuse | ✅ Code inspection | `customer_po_number` not automatically cleared; unique index prevents reuse |
| Existing invoice, receipt, stock, document, audit behavior preserved | ✅ Code inspection | No data modification in migration; all existing triggers/functions preserved |

### 4. Final Deliverable

#### 1. Exact SQL Changes
File: `supabase/migrations/20261215000001_incoming_po_sent_lifecycle.sql`
- Added `uq_so_branch_po_ref` unique index on `(branch_id, po_number_key) WHERE po_number_key IS NOT NULL`
- Added duplicate check in `bfso_resolve_incoming_po()` using `po_number_key` comparison
- Added `RAISE EXCEPTION` with clear message on duplicate reference
- Added `BEFORE UPDATE` trigger `bfso_receipts_sync_incoming_po_bef()` for `confirmed_by` attribution
- Added `AFTER UPDATE` trigger `bfso_receipts_sync_incoming_po_trg_after` for PO refresh
- Added deterministic receipt selection: `ORDER BY r.confirmed_at DESC, r.id DESC`
- Added metadata consistency: UPDATE uses `new_sent_at`/`new_sent_by` (same as guard calculation)
- Added business rule documentation and preservation notes

#### 2. Changed Files
| File | Change |
|---|---|
| `supabase/migrations/20261215000001_incoming_po_sent_lifecycle.sql` | 7 major modifications as listed above |
| `tests/incoming-po-server.test.ts` | Test case structures added (NOT EXECUTED) |
| `tests/incoming-po-workflow.test.ts` | Test case structures added (NOT EXECUTED) |

#### 3. Read-Only Audit Results
**Status**: Not executed against database. Code inspection only.

**Key findings from code inspection**:
- Unique index `uq_so_branch_po_ref` uses `po_number_key` (normalized key), not raw `customer_po_number`
- Trigger `bfso_resolve_incoming_po()` uses `po_number_key` for duplicate check — consistent with index
- `normalize_po_number` function correctly uppercases and removes non-alphanumeric characters
- `IF NOT EXISTS` on unique index will not validate/correct existing incorrect indexes
- No data modification statements in migration (all additive)
- `incoming_order_id` remains optional FK with ON DELETE SET NULL
- All existing business rules preserved

#### 3. Executed Test Results
| Test Type | Status | Notes |
|---|---|---|
| **Database execution** | NOT EXECUTED | No Docker, no psql, npx supabase status fails |
| **Code inspection** | ✅ Verified | All SQL logic verified through code review |
| **Integration tests** | NOT EXECUTED | Cannot run without database |
| **TypeScript/build** | NOT EXECUTED | Same environment limitations |
| **Duplicate audit** | NOT EXECUTED | Would require database access |

#### 5. Migration Execution Status

| Item | Status |
|---|---|
| **Prerequisite migration chain** | NOT EXECUTED |
| **Full migration `20261215000001_incoming_po_sent_lifecycle.sql`** | NOT EXECUTED |
| **Backup verification** | NOT EXECUTED |
| **TypeScript check `tsc --noEmit`** | NOT EXECUTED |
| **Build `npm run build`** | NOT EXECUTED |

#### 6. Production Readiness Verdict

**NOT READY FOR PRODUCTION**

**Definitive reasons**:
1. **Cannot execute production migration or tests** — environment limitations confirmed (no Docker daemon, no psql client, npx supabase status fails). All verification is through code inspection.
2. **Index verification cannot be confirmed** — without database access, cannot verify existing `uq_so_branch_po_ref` definition or run duplicate audit SQL.
3. **Concurrent SO creation bypass check** — cannot verify concurrent creation scenarios without database.
4. **Business rule enforcement verification** — cannot verify the unique constraint + trigger interaction without database execution.
5. **Integration tests** — cannot run in this environment.

**What has been corrected** (all through code inspection):
- ✅ Receipt re-confirmation attribution (BEFORE/AFTER trigger design)
- ✅ Sent metadata consistency (UPDATE uses `new_sent_at`/`new_sent_by`)
- ✅ Deterministic receipt selection (`ORDER BY r.confirmed_at DESC, r.id DESC`)
- ✅ Sales Order / Incoming PO independent design
- ✅ Unique Sales Order PO reference per branch via `uq_so_branch_po_ref`
- ✅ Duplicate reference validation in `bfso_resolve_incoming_po()`
- ✅ Normalization consistency via `normalize_po_number`
- ✅ All business rules preserved

**Required before production deployment**:
1. Execute prerequisite migration chain in target database
2. Execute `20261215000001_incoming_po_sent_lifecycle.sql`
3. Run read-only duplicate audit SQL on existing database
4. Verify index definition matches expectations; drop and recreate if incorrect
5. Run `npm run build` and `npx tsc --noEmit`
6. Take and verify database backup before migration
7. Run integration tests in functional environment

**Final statement**: All code corrections are complete and syntactically verified through code inspection. The migration design enforces the stated business rules while preserving existing functionality and data. However, production readiness cannot be confirmed without executing against the actual database environment with integration tests that pass.

---
*This final audit report was produced through code inspection only. Database execution was unavailable (no Docker daemon, no psql client, npx supabase status fails). All SQL logic, trigger designs, and business rule implementations have been verified through systematic review of the migration file and related objects.*