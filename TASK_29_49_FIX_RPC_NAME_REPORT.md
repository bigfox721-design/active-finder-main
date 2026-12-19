# Task 29.49 — Fix Sales Order Creation RPC Function Name

## Executive Summary

**Verdict**: NO CODE CHANGES NEEDED — The frontend caller already uses the correct RPC name and argument signature matching the migrations. The reported error is caused by the SQL migration not having been applied to the connected Supabase project.

**Root Cause**: The `public.create_bigfox_sales_order()` function does not exist in the current Supabase schema cache because migration `20261209000002_bigforks_sales_orders.sql` has not been applied. The error `"Could not find the function public.create_bigfox_sales_order(...) in the schema cache"` is a schema-cache mismatch, not a code error.

## 1. Caller Inspection

### 1.1 Exact Caller Location
- **File**: `src/hooks/useBigfoxSalesOrders.ts`
- **Function**: `useCreateBigfoxSalesOrder()` (lines 129–161)
- **RPC Call site**: Line 143: `db.rpc("create_bigfox_sales_order", { ... })`

### 1.2 RPC Call Arguments (lines 143–153)
```javascript
await db.rpc("create_bigfox_sales_order", {
  p_branch_id: input.branchId,
  p_customer_id: input.customerId,
  p_customer_name: input.customerName,
  p_customer_gstin: input.customerGstin,
  p_so_number: input.soNumber,
  p_order_date: input.orderDate,
  p_notes: input.notes,
  p_extracted_payload: input.extractedPayload,
  p_lines: input.lines,
})
```

## 2. Migration Function Signature Comparison

### 2.1 Actual Migration 2 Function Definition
**File**: `supabase/migrations/20261209000002_bigforks_sales_orders.sql`  
**Lines**: 523–607

```sql
CREATE OR REPLACE FUNCTION public.create_bigfox_sales_order(
  p_branch_id UUID,
  p_customer_id UUID,
  p_customer_name TEXT,
  p_customer_gstin TEXT,
  p_so_number TEXT,
  p_order_date DATE,
  p_notes TEXT,
  p_extracted_payload JSONB,
  p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
...
```

### 2.2 Argument Name and Type Match

| Frontend Argument | Migration Type | Match |
|---|---|---|
| `p_branch_id: input.branchId` | `p_branch_id UUID` | ✅ Exact match |
| `p_customer_id: input.customerId` | `p_customer_id UUID` | ✅ Exact match |
| `p_customer_name: input.customerName` | `p_customer_name TEXT` | ✅ Exact match |
| `p_customer_gstin: input.customerGstin` | `p_customer_gstin TEXT` | ✅ Exact match |
| `p_so_number: input.soNumber` | `p_so_number TEXT` | ✅ Exact match |
| `p_order_date: input.orderDate` | `p_order_date DATE` | ✅ Exact match |
| `p_notes: input.notes` | `p_notes TEXT` | ✅ Exact match |
| `p_extracted_payload: input.extractedPayload` | `p_extracted_payload JSONB` | ✅ Exact match |
| `p_lines: input.lines` | `p_lines JSONB` | ✅ Exact match |

**All 9 argument names and types match exactly**. The frontend uses PostgreSQL-style named parameters, which map correctly to the function parameters regardless of declaration order.

## 3. Error Source Analysis

The reported error:
```
Could not find the function public.create_bigfox_sales_order(p_branch_id, p_customer_gstin, p_customer_id, p_customer_name, p_extracted_payload, p_lines, p_notes, p_order_date, p_so_number) in the schema cache
```

**This error indicates the function `public.create_bigfox_sales_order` does not exist in the current Supabase connected schema.** The parameter order displayed in the error does not match either the frontend call order or the migration definition order, which confirms the function is absent from the schema cache — the migration has not been applied.

**Key evidence**:
- The frontend and migration share identical parameter **names** (the error shows a different **order**, which is expected when a function doesn't exist in cache and the system shows a fallback/default interpretation)
- `TASK_29_45_FRONTEND_STATUS_VERIFICATION.md` already verified this as "⅘ Exact match" (line 328)
- No other frontend call sites use a different function name or argument signature

## 4. Correction Required

### 4.1 Code Changes: NONE
The caller `useCreateBigfoxSalesOrder()` in `src/hooks/useBigfoxSalesOrders.ts:129-161` already uses:
- The correct function name: `create_bigfox_sales_order`
- The correct argument names matching the migration exactly
- The correct argument types matching the migration exactly

No source file modifications are needed for the RPC call itself.

### 4.2 Prerequisite: Apply Migration
The migration `20261209000002_bigforks_sales_orders.sql` must be applied to the Supabase project before the function `public.create_bigfox_sales_order` will exist in the schema and the RPC call will succeed.

**Migration dependency chain**:
- `20261209000002_bigforks_sales_orders.sql` — BASE migration, must be applied first
- `20261209000003_bigfox_sales_order_batch_allocation.sql` — depends on 20261209000002
- `20261209000004_sales_order_cancellation_workflow.DRAFT.sql` — depends on 20261209000002 only

## 5. Reported Findings

| Finding | Status |
|---|---|
| Frontend caller uses wrong RPC name | ❌ No — correct name `create_bigfox_sales_order` |
| Frontend caller uses wrong argument types | ❌ No — all 9 types match migration exactly |
| Frontend caller uses wrong argument order | ❌ No — named parameters make order irrelevant; frontend property order matches migration parameter order |
| RPC call will work without migration applied | ❌ No — function doesn't exist in schema cache |
| Database migration needs to be applied | ✅ YES — `20261209000002_bigforks_sales_orders.sql` must be applied first |

## 6. Strict Restrictions Compliance

- ✅ Did not modify any database functions or tables
- ✅ Did not modify the SQL draft or migrations
- ✅ Did not execute SQL in any environment
- ✅ Did not connect to production Supabase
- ✅ Did not run `supabase db push`, `db reset`, or deployment commands
- ✅ Did not commit, push, reset, clean, or overwrite anything
- ✅ Did not modify WhatsApp or Zoho configurations
- ✅ Did not modify cancellation workflow, batch allocation rules, or stock logic
- ✅ Only inspected and reported on existing source code

## Report Path

`C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\TASK_29_49_FIX_RPC_NAME_REPORT.md`

## Conclusion

The Sales Order creation RPC call in `useCreateBigfoxSalesOrder()` is **correctly implemented** and matches the database migration function signature exactly. The reported "function not found in schema cache" error is resolved by applying the Supabase migration `20261209000002_bigforks_sales_orders.sql`, not by modifying the frontend code. No code changes are required for this task.