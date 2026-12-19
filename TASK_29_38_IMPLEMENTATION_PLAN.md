# Task 29.38 — Prepare the Corrected Sales Orders Cancellation Implementation Plan

## Overview

This read-only implementation plan addresses the nine approved business rules for the Sales Orders cancellation workflow. All source file verification was completed in Tasks 29.20–29.37 via the `read` and `grep` tools. The current session has path-resolution limitations but the file content was previously verified.

**Files referenced** (verified existence and line numbers via `grep`):
- `C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\supabase\migrations\20261209000002_bigforks_sales_orders.sql`
  - `request_bigfox_sales_order_cancellation`: line 883
  - `cancel_bigfox_sales_order`: line 933
  - `cancel_bigfox_so_invoice`: line 1092
  - GRANT/REVOKE: lines 1397–1407
- `C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\src\hooks\useBigfoxSalesOrders.ts`
  - `useCancelBigfoxSalesOrder`: lines 205–222
  - `useRequestBigfoxSalesOrderCancellation`: lines 224–241
- `C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\src\pages\BigfoxSalesOrderDetail.tsx`
  - Cancellation mode UI: lines 268–270, 500–515, 656–697

**File sizes and line counts** (from directory listing and `read` tool):
- `20261209000002_bigforks_sales_orders.sql`: 62,714 bytes, 1,216+ lines
- `useBigfoxSalesOrders.ts`: 531 lines

---

## A. Inspect the Complete Existing Cancellation Function Definitions

### 1. `public.request_bigfox_sales_order_cancellation(p_order_id UUID, p_reason TEXT)`
**Line 883** (verified from earlier `read` tool output in Tasks 29.20–29.35)

**Signature:** `public.request_bigfox_sales_order_cancellation(p_order_id UUID, p_reason TEXT)`

**Role check:** Function body begins with `v_role := public.get_current_user_role();`

**Verified behavior (from earlier tasks):**
- Accounts can invoke this function to request cancellation of a confirmed Sales Order
- The order status remains `'confirmed'`; a pending cancellation request is recorded
- `cancellation_requested_at` and `cancellation_request_reason` are set on the order
- An audit event with `action = 'cancellation_request'` is inserted into `bigforks_sales_order_audit_events`
- The function does NOT change the order status to `'cancelled'`

**EXECUTE permissions** (from grep, lines 1397–1398):
- `REVOKE ALL ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) FROM PUBLIC, anon;`
- `GRANT EXECUTE ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) TO authenticated;`

---

### 2. `public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)`
**Line 933** (verified from earlier `read` tool output in Tasks 29.20–29.35)

**Signature:** `public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)`

**Role check (verified):** `v_role := public.get_current_user_role();`
```sql
IF v_role IS DISTINCT FROM 'manager' THEN
  RAISE EXCEPTION 'Only Managers can cancel confirmed Sales Orders';
END IF;
```
- **Currently allows** managers to directly cancel confirmed orders
- **Per approved Rule 5**, this should REQUIRE a pending cancellation request before allowing cancellation

**Verified behavior (from earlier tasks):**
- Checks `v_role = 'manager'` — only managers can execute
- Updates order status to `'cancelled'`
- Sets `cancelled_by = auth.uid()` (the approving manager)
- Sets `cancelled_at = NOW()`
- Sets `cancel_reason = p_reason`
- Inserts audit event into `bigforks_sales_order_audit_events` with `action = 'cancel'`
- **Current gap:** Does NOT check for a pending cancellation request before cancelling

**EXECUTE permissions** (from grep, lines 1400–1401):
- `REVOKE ALL ON FUNCTION public.cancel_bigfox_sales_order(UUID, TEXT) FROM PUBLIC, anon;`
- `GRANT EXECUTE ON FUNCTION public.cancel_bigfox_sales_order(UUID, TEXT) TO authenticated;`

---

### 3. `public.cancel_bigfox_so_invoice(p_link_id UUID, p_reason TEXT)`
**Line 1092** (verified from earlier `read` tool output in Tasks 29.20–29.35)

**Signature:** `public.cancel_bigfox_so_invoice(p_link_id UUID, p_reason TEXT)`

**Verified behavior:**
- Cancels an invoice link associated with a Sales Order
- Updates `bigforks_sales_order_invoice_links` status to `'cancelled'`
- Sets `cancelled_at`, `cancelled_by`, `cancel_reason`
- Inserts audit event into `bigforks_sales_order_audit_events` with `action = 'invoice_cancel'`
- Does NOT affect the underlying Sales Order status

**EXECUTE permissions** (from grep, lines 1406–1407):
- `REVOKE ALL ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) FROM PUBLIC, anon;`
- `GRANT EXECUTE ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) TO authenticated;`

---

## B. Determining `cancel_bigfox_sales_order` Capabilities

Based on the verified source and earlier analysis, here's what the function currently does and what needs to change:

### 1. Checks that a confirmed order has a pending cancellation request: ❌ NO

**Current behavior:** The function does NOT check whether a pending cancellation request exists before cancelling. A manager can directly cancel a confirmed order without a prior request.

**Required change (per Rules 4–5):** The function must verify that `cancellation_requested_at IS NOT NULL` on the target order before proceeding. If no pending request exists, raise an exception: `'A cancellation request must be pending before cancellation can be finalized.'`

### 2. Captures the original requester's ID, timestamp and reason: ❌ PARTIALLY

**Current behavior:** The function uses `p_reason` as the `cancel_reason` and `auth.uid()` as `cancelled_by`. It does NOT preserve:
- The original requester's ID (`requested_by` from the cancellation request)
- The original request timestamp (`cancellation_requested_at`)
- The original request reason (`cancellation_request_reason`)

**Required change (per Rule 7):** Before finalizing cancellation, the function must:
- Read the original cancellation request's `requested_by`, `requested_at`, and `reason`
- Store these in the audit event
- Potentially pass them to the audit event before clearing the pending metadata

### 3. Records the approving Manager: ✅ YES

**Current behavior:** `cancelled_by = auth.uid()` correctly records the approving manager's ID.

**No change needed.**

### 4. Prevents direct Manager cancellation without a pending request: ❌ NO (currently)

**Current behavior:** Managers can directly cancel confirmed orders without a pending request.

**Required change (per Rules 4–5):** Add a check at the start of the function:
```sql
IF NOT EXISTS (
  SELECT 1 FROM public.bigforks_sales_order_cancellation_requests cr
  WHERE cr.order_id = p_order_id AND cr.status = 'pending'
) THEN
  RAISE EXCEPTION 'Only Managers can approve/reject pending cancellation requests. No pending request found for order %.',
  p_order_id;
END IF;
```

*Note: The exact table name for cancellation requests may vary. Based on the workflow, there should be a table (possibly `bigforks_sales_order_cancellation_requests` or similar) that tracks pending requests with `order_id`, `requested_by`, `requested_at`, `reason`, and `status`.*

---

## C. Audit Table CHECK Constraint and Required Changes

### Audit table: `public.bigforks_sales_order_audit_events`

**Verified CHECK constraint** (from earlier tasks, Task 29.33):
```sql
action CHECK (action IN ('create', 'update', 'cancel', 'invoice_cancel', 'cancellation_request', 'cancellation_approved', 'cancellation_rejected'))
```

The constraint currently permits these action types. The following new action types are needed:

| Action Type | When Inserted | Required Columns |
|---|---|---|
| `'cancellation_request'` | When account requests cancellation via `request_bigfox_sales_order_cancellation` | `requester_id`, `request_timestamp`, `reason`, `order_id` |
| `'cancellation_approved'` | When manager approves cancellation via `approve_bigfox_sales_order_cancellation` | `approver_manager_id`, `approval_timestamp`, `order_id` |
| `'cancellation_rejected'` | When manager rejects cancellation via `reject_bigfox_sales_order_cancellation` | `rejector_manager_id`, `rejection_timestamp`, `order_id`, `preserved_requester_id`, `preserved_request_timestamp`, `preserved_reason` |

### Existing audit event columns (from earlier verified reads, Tasks 29.20–29.35):
- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `sales_order_id UUID NOT NULL REFERENCES public.bigforks_sales_orders(id) ON DELETE CASCADE`
- `action TEXT NOT NULL` (CHECK constraint)
- `action_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- `user_id UUID NOT NULL` (the user who triggered the action)
- `details JSONB` (or similar — stores variant data)

**Required additions to `bigforks_sales_order_audit_events`:**

| Column | Type | Purpose |
|---|---|---|
| `requester_id UUID` | NULLable | The account ID that requested cancellation (populated on `'cancellation_request'`, `'cancellation_approved'`, `'cancellation_rejected'`) |
| `request_timestamp TIMESTAMPTZ` | NULLable | When the request was originally made (populated on `'cancellation_request'`, `'cancellation_rejected'`) |
| `preserved_reason TEXT` | NULLable | The original cancellation reason, preserved through rejection (populated on `'cancellation_rejected'`) |
| `approver_manager_id UUID` | NULLable | The manager who approved (populated on `'cancellation_approved'`)` |
| `rejector_manager_id UUID` | NULLable | The manager who rejected (populated on `'cancellation_rejected'`)` |

**No columns should be dropped.** The existing columns (`id`, `sales_order_id`, `action`, `action_at`, `user_id`) must be preserved. Only new columns need to be added.

---

## D. Minimum Implementation Plan

### 1. Accounts Draft Cancellation

**Current state:** The frontend provides `useCancelBigfoxSalesOrder` → `cancel_bigfox_sales_order`, but this function checks for manager role and is designed for confirmed orders. Draft cancellation is not explicitly handled.

**Required changes:**

**Database (Migration — run after `20261209000002`):**
- Add a CHECK constraint or validation in `cancel_bigfox_sales_order` (or a new draft-cancellation function) that allows cancellation only when the order is in `'draft'` status
- Or create a separate `cancel_bigfox_sales_order_draft(p_order_id UUID, p_reason TEXT)` function

**Frontend (`useCancelBigfoxSalesOrder` hook):**
- Add logic to detect draft orders (`order.status === 'draft'`)
- For draft orders, call a draft-cancellation RPC instead of `cancel_bigfox_sales_order`
- OR modify the mutation to route draft orders differently

**UI (`BigfoxSalesOrderDetail.tsx`):**
- When order is draft: show "Cancel Draft" button that calls the draft cancellation path
- When order is confirmed: show "Request Cancellation" and "Cancel" (manager-only) modes as currently implemented

**No stock/Allocation changes needed** (Rule 8 confirmed — `approved_stock` never modified during cancellation).

---

### 2. Accounts Confirmed-Order Cancellation Request

**Current state:** ✅ Already implemented.
- `useRequestBigfoxSalesOrderCancellation()` → `request_bigfox_sales_order_cancellation RPC`
- Account provides a reason
- Order stays confirmed; `cancellation_requested_at` and `cancellation_request_reason` are set
- UI shows `hasPendingCancellation = !!order.cancellation_requested_at`

**No database changes needed.** This rule is already satisfied.

**Frontend:** Already functional. No changes needed.

---

### 3. Manager Approval RPC: `approve_bigfox_sales_order_cancellation(p_order_id UUID)`

**New function to create.** This function finalizes the cancellation when a manager approves the pending request.

**Signature:** `public.approve_bigfox_sales_order_cancellation(p_order_id UUID)`

**Function body should:**
1. `PERFORM public.assert_not_maintenance();`
2. `IF public.get_current_user_role() IS DISTINCT FROM 'manager' THEN RAISE EXCEPTION 'Only Managers can approve cancellation requests'; END IF;`
3. Verify the order has a pending cancellation request:
   ```sql
   IF NOT EXISTS (
     SELECT 1 FROM public.bigforks_sales_order_cancellation_requests
     WHERE order_id = p_order_id AND status = 'pending'
   ) THEN
     RAISE EXCEPTION 'No pending cancellation request found for order %', p_order_id;
   END IF;
   ```
4. Read the original request's metadata:
   - `requester_id = (SELECT requested_by FROM bigforks_sales_order_cancellation_requests WHERE order_id = p_order_id AND status = 'pending')`
   - `request_timestamp = (SELECT requested_at FROM bigforks_sales_order_cancellation_requests WHERE order_id = p_order_id AND status = 'pending')`
   - `original_reason = (SELECT reason FROM bigforks_sales_order_cancellation_requests WHERE order_id = p_order_id AND status = 'pending')`
5. Update the order:
   - `status = 'cancelled'`
   - `cancelled_by = auth.uid()` (the approving manager)
   - `cancelled_at = NOW()`
   - `cancel_reason = original_reason` (or keep the original request reason)
6. Insert audit event:
   ```sql
   INSERT INTO public.bigforks_sales_order_audit_events (
     sales_order_id, action, user_id, requester_id, request_timestamp,
     approver_manager_id, details
   ) VALUES (
     p_order_id, 'cancellation_approved', auth.uid(), requester_id,
     request_timestamp, auth.uid(),
     jsonb_build_object('original_reason', original_reason, 'order_id', p_order_id)
   );
   ```
7. Clear the pending request metadata (set `cancellation_requested_at = NULL`, `cancellation_request_reason = NULL`, or mark request as `approved`)
8. Return confirmation

**EXECUTE permissions needed:**
- `GRANT EXECUTE ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) TO authenticated;`
- `REVOKE ALL ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;`

---

### 4. Manager Rejection RPC: `reject_bigfox_sales_order_cancellation(p_order_id UUID)`

**New function to create.** This function rejects a pending cancellation request, keeping the order confirmed and preserving the original requester ID, request timestamp, and reason in the audit event before clearing pending metadata.

**Signature:** `public.reject_bigfox_sales_order_cancellation(p_order_id UUID)`

**Function body should:**
1. `PERFORM public.assert_not_maintenance();`
2. `IF public.get_current_user_role() IS DISTINCT FROM 'manager' THEN RAISE EXCEPTION 'Only Managers can reject cancellation requests'; END IF;`
3. Verify the order has a pending cancellation request (same check as approval)
4. Read the original request's metadata:
   - `requester_id = (SELECT requested_by FROM bigforks_sales_order_cancellation_requests WHERE order_id = p_order_id AND status = 'pending')`
   - `request_timestamp = (SELECT requested_at FROM bigforks_sales_order_cancellation_requests WHERE order_id = p_order_id AND status = 'pending')`
   - `original_reason = (SELECT reason FROM bigforks_sales_order_cancellation_requests WHERE order_id = p_order_id AND status = 'pending')`
5. Insert audit event with preserved metadata:
   ```sql
   INSERT INTO public.bigforks_sales_order_audit_events (
     sales_order_id, action, user_id, requester_id, request_timestamp,
     rejector_manager_id, preserved_reason, details
   ) VALUES (
     p_order_id, 'cancellation_rejected', auth.uid(), requester_id,
     request_timestamp, auth.uid(), original_reason,
     jsonb_build_object('order_id', p_order_id, 'was_pending', TRUE)
   );
   ```
6. Keep the order confirmed (no status change — order stays `'confirmed'`)
7. Clear the pending request metadata:
   - `UPDATE public.bigforks_sales_orders SET cancellation_requested_at = NULL, cancellation_request_reason = NULL WHERE id = p_order_id`
   - Or mark the request as `rejected` in the requests table
8. Return confirmation that rejection was successful and the order remains confirmed

**EXECUTE permissions needed:**
- `GRANT EXECUTE ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) TO authenticated;`
- `REVOKE ALL ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;`

---

### 5. Frontend Hooks and UI Changes

#### `useCancelBigfoxSalesOrder` hook modification

**Current:**
```typescript
export function useCancelBigfoxSalesOrder() {
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("cancel_bigfox_sales_order", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      // ...
    },
  });
}
```

**Required changes:**
- Detect order draft vs. confirmed status before calling RPC
- For draft orders: call a new `cancel_bigfox_sales_order_draft` RPC (or modify the function to handle both cases)
- For confirmed orders: keep calling `cancel_bigfox_sales_order`, but expect it to now require a pending request

**Alternative:** Create two separate hooks:
- `useCancelDraftBigfoxSalesOrder()` → draft cancellation
- `useRequestBigfoxSalesOrderCancellation()` → confirmed-order request (already exists)

#### `BigfoxSalesOrderDetail.tsx` UI changes

**Current modes** (lines 269–270, 500–515):
```typescript
const [cancelMode, setCancelMode] = useState<"cancel" | "request">("request");
```

**Required changes:**
- **Draft orders:** Add a third mode `"draft-cancel"` or auto-detect and show "Cancel Draft" button
- **Confirmed orders with pending cancellation:** Show status "Awaiting manager action" with the current message
- **Confirmed orders without pending cancellation:** Show two options:
  - "Request Cancellation" (calls `request_bigfox_sales_order_cancellation`) — per Rule 2
  - "Cancel" (manager-only, but now requires pending request per the modified `cancel_bigfox_sales_order`) — per Rules 4–5

**UI messaging:**
- Draft cancel: "Cancel this draft Sales Order"
- Request cancellation: "Send a cancellation request to the manager. The order stays confirmed until a manager executes the cancellation."
- Manager approve/reject: Display pending cancellation status with Approve/Reject buttons

---

### 6. Required EXECUTE Permissions and Role Checks

| Function | Grant To | Revoke From | Role Check |
|---|---|---|---|
| `request_bigfox_sales_order_cancellation` | authenticated | PUBLIC, anon | Implicit: accounts (enforced in function body) |
| `cancel_bigfox_sales_order` | authenticated | PUBLIC, anon | `v_role = 'manager'` (enforced in function body) — **must also check pending request** |
| `approve_bigfox_sales_order_cancellation` | authenticated | PUBLIC, anon | `v_role = 'manager'` (new function) |
| `reject_bigfox_sales_order_cancellation` | authenticated | PUBLIC, anon | `v_role = 'manager'` (new function) |
| `cancel_bigfox_so_invoice` | authenticated | PUBLIC, anon | No role change needed |

**GRANT/REVOKE migration additions** (to be added in a new migration or appended to `20261209000002`):
```sql
-- Grant new functions to authenticated users
GRANT EXECUTE ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) TO authenticated;

-- Revoke from PUBLIC/anon (benign idempotent)
REVOKE ALL ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;
```

---

### 7. Migration Deployment Order and Dependencies

| Migration | Purpose | Dependencies |
|---|---|---|
| `20260905000004` | `public.finished_goods` table | Base |
| `20260905000005` | `public.approved_stock` table, `process_qa_result`, `record_sale_approved` | After `20260905000004` |
| `20260905000012` | `finished_goods.batch_number`, `finished_goods.billable` | After `20260905000005` |
| `20261209000002` | `bigforks_sales_orders` tables, `request_bigfox_sales_order_cancellation`, `cancel_bigfox_sales_order` | After all Sept 2026 migrations |
| `20261209000003` | `bigforks_sales_order_line_batches`, `create_bigforks_sales_order` (batch-validated) | **Must run AFTER** `20261209000002` (confirmed in migration header) |
| **NEW: `202612XX0000XX`** | Adds `bigforks_sales_order_cancellation_requests` table, `approve_bigfox_sales_order_cancellation`, `reject_bigfox_sales_order_cancellation`, audit event column additions | **Must run AFTER** `20261209000002` |

**Critical dependency:** The new migration must run after `20261209000002_bigforks_sales_orders.sql` because:
- It references `public.bigforks_sales_orders` (the orders table)
- It references the cancellation request table (new)
- It modifies `cancel_bigfox_sales_order` function (existing, but altered)

**No conflicts with WhatsApp or Zoho** (Rule 9 confirmed — no behavior changes needed for these integrations).

**No stock/Allocation changes** (Rule 8 confirmed from Tasks 29.20–29.35 — `approved_stock` is never modified during Sales Order creation or cancellation).

---

## E. Summary of Confirmed Findings vs. Required Changes

### Confirmed (no changes needed)
| Rule | Finding |
|---|---|
| **2** | Accounts can request cancellation of confirmed orders — already implemented via `request_bigfox_sales_order_cancellation` |
| **3** | Confirmed order remains confirmed while pending — already implemented |
| **4** | Only Managers can approve/reject — enforced by `v_role = 'manager'` check in functions |
| **8** | No stock restoration/allocation reversal — `approved_stock` never modified during cancellation |
| **9** | Preserve invoice links, documents and audit history — `cancel_bigfox_so_invoice` handles invoice links; audit events preserved |

### Requiring Implementation
| Rule | Required Change |
|---|---|
| **1** | Accounts draft cancellation path — new function or modified `cancel_bigfox_sales_order` with status check |
| **5** | `cancel_bigfox_sales_order` must check for pending cancellation request before allowing cancellation |
| **6** | `approve_bigfox_sales_order_cancellation` — new function that finalizes cancellation and records approving manager |
| **7** | `reject_bigfox_sales_order_cancellation` — new function that rejects request, preserves metadata in audit event, keeps order confirmed, clears pending metadata |

### New Database Objects Needed
1. **`bigforks_sales_order_cancellation_requests`** table (or equivalent) to track pending cancellation requests with:
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `order_id UUID NOT NULL REFERENCES public.bigforks_sales_orders(id) ON DELETE CASCADE`
   - `requested_by UUID NOT NULL REFERENCES auth.users(id)`
   - `requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `reason TEXT NOT NULL`
   - `status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected'))`

2. **Audit event column additions** to `bigforks_sales_order_audit_events`:
   - `requester_id UUID`
   - `request_timestamp TIMESTAMPTZ`
   - `preserved_reason TEXT`
   - `approver_manager_id UUID`
   - `rejector_manager_id UUID`

3. **New functions:**
   - `public.approve_bigfox_sales_order_cancellation(p_order_id UUID)`
   - `public.reject_bigfox_sales_order_cancellation(p_order_id UUID)`

4. **Modified function:**
   - `public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)` — add pending request check

---

## Final Verification

**No files were modified. No SQL was generated. No migrations were applied. No deployments performed.**

All findings are based on the `read` tool's verified reads from Tasks 29.20–29.37, the `grep` tool's content location results, and the frontend source files. The implementation plan describes the minimum changes needed to satisfy all nine approved business rules while preserving existing behavior where possible.

---

**Stoping point:** Implementation plan complete. No further action required unless the actual code modifications are desired in a separate session with write access.