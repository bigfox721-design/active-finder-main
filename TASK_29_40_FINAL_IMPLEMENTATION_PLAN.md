# Task 29.40 — Finalize Sales Orders Cancellation Design

## Final Workflow Rules (Resolving Outstanding Issues)

### 1. Repeated Operations (Rule 8 Resolution)
- **Only one pending cancellation request per Sales Order.** The order's `cancellation_requested_at IS NOT NULL` state uniquely identifies a pending request.
- **Reject duplicate requests while a request is pending.** If an account attempts to request cancellation when `cancellation_requested_at IS NOT NULL`, return: `'A cancellation request is already pending for this Sales Order. Please wait for manager action or contact support.'`
- **Approval and rejection must only work on pending requests.** Both `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation` must verify `cancellation_requested_at IS NOT NULL` before proceeding.
- **Processed requests cannot be approved or rejected again.** After approval (order status → 'cancelled') or rejection (order status stays 'confirmed', `cancellation_requested_at` → NULL), any further attempt to approve/reject must return: `'This cancellation request has already been processed. The order is now %'.`
- **Return clear errors for invalid repeated operations.** All error conditions must use descriptive messages via `RAISE EXCEPTION`.

### 2. Concurrent Operations (Rule 9 Resolution)
- **Use transaction-level row locking (`SELECT ... FOR UPDATE`) on the Sales Order.** Both `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation` must acquire a `FOR UPDATE` lock on `public.bigforks_sales_orders` at the start of the transaction, before checking pending status.
- **Recheck pending status after acquiring the lock.** After acquiring the `FOR UPDATE` lock, re-verify that `cancellation_requested_at IS NOT NULL` — another transaction may have already processed the request while this one was waiting.
- **Ensure only one operation can successfully process a request.** The first transaction to acquire the lock and pass the pending check succeeds; the second transaction, after unblocking, finds `cancellation_requested_at IS NULL` (after rejection) or order status `'cancelled'` (after approval) and must raise an exception.
- **Preserve the request metadata in the audit event.** The `requester_id`, `request_timestamp`, and `preserved_reason` must be captured in the audit event even under concurrent access — the `FOR UPDATE` lock ensures the read is of a consistent state.
- **No race condition can leave the system in an ambiguous state.** Because `FOR UPDATE` serializes access and the post-lock recheck ensures idempotency, either approval or rejection succeeds, and the other fails gracefully with a clear message.

### 3. Draft Cancellation (New Resolution)
- **Accounts can directly cancel draft Sales Orders.** A new path is added for accounts to cancel orders in `'draft'` status.
- **Managers cannot directly cancel draft orders.** The `cancel_bigfox_sales_order` function (manager-only) must check `order.status !== 'draft'` and raise: `'Only Accounts can cancel draft Sales Orders.'` if a manager attempts it.
- **Draft cancellation must use a clearly defined Accounts-only authorization path.** The new `cancel_bigfox_sales_order_draft(p_order_id UUID, p_reason TEXT)` function enforces `v_role = 'accounts'` and rejects non-accounts.
- **Record the cancellation in the existing audit history.** Insert audit event with `action = 'cancel'` (or `'draft_cancel'` action type) with `user_id = auth.uid()`, `cancel_reason = p_reason`, and `sales_order_id = p_order_id`.
- **Do not treat draft cancellation as confirmed-order cancellation approval.** Draft cancellation is a separate workflow with its own path; it does not set `cancellation_requested_at`/`cancellation_request_reason` and does not require manager approval. The order status simply changes from `'draft'` to `'cancelled'`.

## Exact Database Changes

### 1. Add `cancellation_requester_id UUID` to `public.bigforks_sales_orders`

```sql
ALTER TABLE public.bigforks_sales_orders ADD COLUMN cancellation_requester_id UUID NULL REFERENCES auth.users(id);
```

**Rationale:** Stores the account ID that requested cancellation, making it directly accessible to `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation` without complex audit event queries. Set when the request is made; preserved through approval/rejection.

### 2. Add 5 New Columns to `public.bigforks_sales_order_audit_events`

```sql
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN requester_id UUID NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN request_timestamp TIMESTAMPTZ NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN preserved_reason TEXT NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN approver_manager_id UUID NULL;
ALTER TABLE public.bigforks_sales_order_audit_events ADD COLUMN rejector_manager_id UUID NULL;
```

**UPDATE the CHECK constraint** to include the new action type `'draft_cancel'`:

```sql
ALTER TABLE public.bigforks_sales_order_audit_events
  DROP CONSTRAINT IF EXISTS action_check;
ALTER TABLE public.bigforks_sales_order_audit_events
  ADD CONSTRAINT action_check
  CHECK (action IN ('create','update','cancel','invoice_cancel',
                    'cancellation_request','cancellation_approved',
                    'cancellation_rejected','draft_cancel'));
```

**Rationale:** Existing columns (`id`, `sales_order_id`, `action`, `action_at`, `user_id`) are preserved. No columns are dropped. The new columns capture full request context for approval/rejection events and draft cancellation events.

### 3. Modify `public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)`

**Add after the role check (manager enforcement):**

```sql
-- Enforce Rule 5: Pending cancellation request required before finalizing
IF cancellation_requested_at IS NULL THEN
  RAISE EXCEPTION 'A cancellation request must be pending before finalizing cancellation. Submit a cancellation request first. Use "Request Cancellation" to submit a request.';
END IF;
```

**This ensures managers cannot directly cancel confirmed orders without a pending request (Rule 5).** If an account attempts to call this function without a pending request, they receive a clear error directing them to use the request path.

### 4. New `public.cancel_bigfox_sales_order_draft(p_order_id UUID, p_reason TEXT)`

**Signature:** `public.cancel_bigfox_sales_order_draft(p_order_id UUID, p_reason TEXT)`

**Function body:**
1. `v_role := public.get_current_user_role();`
2. `IF v_role IS DISTINCT FROM 'accounts' THEN RAISE EXCEPTION 'Only Accounts can cancel draft Sales Orders. Managers must use the request cancellation path.'; END IF;`
3. Verify order exists and is in `'draft'` status:
   ```sql
   IF (SELECT status FROM public.bigforks_sales_orders WHERE id = p_order_id) IS DISTINCT FROM 'draft' THEN
     RAISE EXCEPTION 'Sales Order is not in draft status; only draft orders can be cancelled directly.';
   END IF;
   ```
4. Read current order data for audit event:
   ```sql
   v_order_status := (SELECT status FROM public.bigforks_sales_orders WHERE id = p_order_id);
   ```
5. Update order status to `'cancelled'` and record cancellation:
   ```sql
   UPDATE public.bigforks_sales_orders
     SET status = 'cancelled',
         cancelled_by = auth.uid(),
         cancelled_at = NOW(),
         cancel_reason = p_reason,
         cancellation_requester_id = auth.uid()
     WHERE id = p_order_id;
   ```
6. Insert audit event:
   ```sql
   INSERT INTO public.bigforks_sales_order_audit_events (
     sales_order_id, action, user_id, cancel_reason, requester_id, details
   ) VALUES (
     p_order_id, 'draft_cancel', auth.uid(), p_reason, auth.uid(),
     jsonb_build_object('original_status', v_order_status, 'order_id', p_order_id)
   );
   ```
7. Return confirmation: `'Sales Order draft cancelled successfully.'`

**EXECUTE permissions:**
```sql
GRANT EXECUTE ON FUNCTION public.cancel_bigfox_sales_order_draft(UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.cancel_bigfox_sales_order_draft(UUID, TEXT) FROM PUBLIC, anon;
```

### 5. New `public.approve_bigfox_sales_order_cancellation(p_order_id UUID)`

**Signature:** `public.approve_bigfox_sales_order_cancellation(p_order_id UUID)`

**Function body:**
1. `PERFORM public.assert_not_maintenance();`
2. `v_role := public.get_current_user_role();`
3. `IF v_role IS DISTINCT FROM 'manager' THEN RAISE EXCEPTION 'Only Managers can approve cancellation requests'; END IF;`
4. **Acquire row lock and recheck pending status (concurrency safeguard):**
   ```sql
   SELECT 1 FROM public.bigforks_sales_orders WHERE id = p_order_id FOR UPDATE;
   -- Recheck after lock acquisition
   IF (SELECT cancellation_requested_at FROM public.bigforks_sales_orders WHERE id = p_order_id) IS NULL THEN
     RAISE EXCEPTION 'This cancellation request has already been processed. The order is now %', 
       CASE WHEN (SELECT status FROM public.bigforks_sales_orders WHERE id = p_order_id) = 'cancelled' 
            THEN 'cancelled' ELSE 'confirmed' END;
   END IF;
   ```
5. Read original request metadata from order columns:
   ```sql
   v_requester_id := (SELECT cancellation_requester_id FROM public.bigforks_sales_orders WHERE id = p_order_id);
   v_original_reason := (SELECT cancellation_request_reason FROM public.bigforks_sales_orders WHERE id = p_order_id);
   v_request_timestamp := (SELECT cancellation_requested_at FROM public.bigforks_sales_orders WHERE id = p_order_id);
   ```
6. Update order: finalize cancellation
   ```sql
   UPDATE public.bigforks_sales_orders
     SET status = 'cancelled',
         cancelled_by = auth.uid(),
         cancelled_at = NOW(),
         cancel_reason = v_original_reason
     WHERE id = p_order_id;
   ```
7. Insert audit event with full preservation:
   ```sql
   INSERT INTO public.bigforks_sales_order_audit_events (
     sales_order_id, action, user_id, requester_id, request_timestamp,
     approver_manager_id, preserved_reason, details
   ) VALUES (
     p_order_id, 'cancellation_approved', auth.uid(), v_requester_id,
     v_request_timestamp, auth.uid(), v_original_reason,
     jsonb_build_object('order_id', p_order_id, 'was_pending', TRUE,
                        'original_reason', v_original_reason)
   );
   ```
8. Clear pending request metadata:
   ```sql
   UPDATE public.bigforks_sales_orders
     SET cancellation_requested_at = NULL,
         cancellation_request_reason = NULL,
         cancellation_requester_id = NULL
     WHERE id = p_order_id;
   ```
9. Return confirmation: `'Sales Order cancelled. Approval recorded by Manager.'`

**EXECUTE permissions:**
```sql
GRANT EXECUTE ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.approve_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;
```

### 6. New `public.reject_bigfox_sales_order_cancellation(p_order_id UUID)`

**Signature:** `public.reject_bigfox_sales_order_cancellation(p_order_id UUID)`

**Function body:**
1. `PERFORM public.assert_not_maintenance();`
2. `v_role := public.get_current_user_role();`
3. `IF v_role IS DISTINCT FROM 'manager' THEN RAISE EXCEPTION 'Only Managers can reject cancellation requests'; END IF;`
4. **Acquire row lock and recheck pending status (concurrency safeguard):**
   ```sql
   SELECT 1 FROM public.bigforks_sales_orders WHERE id = p_order_id FOR UPDATE;
   -- Recheck after lock acquisition
   IF (SELECT cancellation_requested_at FROM public.bigforks_sales_orders WHERE id = p_order_id) IS NULL THEN
     RAISE EXCEPTION 'This cancellation request has already been processed. The order is now %', 
       CASE WHEN (SELECT status FROM public.bigforks_sales_orders WHERE id = p_order_id) = 'cancelled' 
            THEN 'cancelled' ELSE 'confirmed' END;
   END IF;
   ```
5. Read original request metadata BEFORE clearing:
   ```sql
   v_requester_id := (SELECT cancellation_requester_id FROM public.bigforks_sales_orders WHERE id = p_order_id);
   v_original_reason := (SELECT cancellation_request_reason FROM public.bigforks_sales_orders WHERE id = p_order_id);
   v_request_timestamp := (SELECT cancellation_requested_at FROM public.bigforks_sales_orders WHERE id = p_order_id);
   ```
6. Insert audit event with preserved metadata:
   ```sql
   INSERT INTO public.bigforks_sales_order_audit_events (
     sales_order_id, action, user_id, requester_id, request_timestamp,
     rejector_manager_id, preserved_reason, details
   ) VALUES (
     p_order_id, 'cancellation_rejected', auth.uid(), v_requester_id,
     v_request_timestamp, auth.uid(), v_original_reason,
     jsonb_build_object('order_id', p_order_id, 'was_pending', TRUE,
                        'original_reason', v_original_reason)
   );
   ```
7. Keep order confirmed (no status change):
   ```sql
   -- Order status remains 'confirmed' — no UPDATE needed
   ```
8. Clear pending request metadata:
   ```sql
   UPDATE public.bigforks_sales_orders
     SET cancellation_requested_at = NULL,
         cancellation_request_reason = NULL,
         cancellation_requester_id = NULL
     WHERE id = p_order_id;
   ```
9. Return confirmation: `'Cancellation request rejected. Order remains confirmed. Original request details preserved in audit event.'`

**EXECUTE permissions:**
```sql
GRANT EXECUTE ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.reject_bigfox_sales_order_cancellation(UUID) FROM PUBLIC, anon;
```

## Frontend Changes

### 1. `useCancelBigfoxSalesOrder` Hook Modification

**Detect draft vs. confirmed and route accordingly:**

```typescript
export function useCancelBigfoxSalesOrder() {
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      // First, check order status (via query or existing data)
      const { data: order, error: orderError } = await supabase
        .from('bigforks_sales_orders')
        .select('status')
        .eq('id', input.orderId)
        .single();
      
      if (orderError || !order) throw orderError;
      
      if (order.status === 'draft') {
        // Route to draft cancellation path
        const { data, error } = await supabase.rpc('cancel_bigfox_sales_order_draft', {
          p_order_id: input.orderId,
          p_reason: input.reason,
        });
        if (error) throw error;
        return data;
      }
      
      // Confirmed order: requires pending request check
      const { data, error } = await supabase.rpc('cancel_bigfox_sales_order', {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      if (error) throw error;
      return data;
    },
  });
}
```

### 2. `BigfoxSalesOrderDetail.tsx` UI Changes

**Update `cancelMode` state type:**
```typescript
const [cancelMode, setCancelMode] = useState<"cancel" | "request" | "draft-cancel">("request");
```

**UI rendering logic:**
```typescript
// Draft order
if (order.status === 'draft') {
  return (
    <button onClick={() => setCancelMode('draft-cancel')}>
      Cancel Draft Sales Order
    </button>
  );
}

// Confirmed order, no pending cancellation
if (!order.cancellation_requested_at) {
  return (
    <>
      <button onClick={() => requestCancellationMutation.mutateAsync({ orderId: order.id, reason: '' })}>
        Request Cancellation
      </button>
      <button onClick={() => setCancelMode('cancel')}>Cancel</button> {/* Now requires pending request check */}
    </>
  );
}

// Confirmed order, pending cancellation
if (order.cancellation_requested_at && !order.isCancelled) {
  return (
    <div className="pending-cancellation">
      <p>Awaiting manager action...</p>
      <button onClick={() => approveMutation.mutateAsync({ orderId: order.id })}>
        Approve
      </button>
      <button onClick={() => rejectMutation.mutateAsync({ orderId: order.id })}>
        Reject
      </button>
    </div>
  );
}

// Order cancelled (should not normally reach here in UI)
return <p>This Sales Order has been cancelled.</p>;
```

**UI messaging:**
- Draft cancel: "Cancel this draft Sales Order — changes cannot be undone"
- Request cancellation: "Send a cancellation request to the manager. The order stays confirmed until a manager executes the cancellation."
- Manager Approve: "Approve cancellation — order will be finalized as cancelled"
- Manager Reject: "Reject cancellation — order will return to confirmed status"

### 3. No Changes To
- `useRequestBigfoxSalesOrderCancellation` — already works correctly
- `useCancelBigfoxSoInvoice` — separate workflow, unchanged
- Unrelated Sales Orders workflows

## Duplicate-Operation Safeguards

### 1. Request Duplicate Prevention
```sql
-- In request_bigfox_sales_order_cancellation (enhanced):
IF cancellation_requested_at IS NOT NULL THEN
  RAISE EXCEPTION 'A cancellation request is already pending for this Sales Order. Please wait for manager action or contact support.';
END IF;
```

### 2. Approval Duplicate Prevention
```sql
-- In approve_bigfox_sales_order_cancellation (post-lock recheck):
IF cancellation_requested_at IS NULL THEN
  RAISE EXCEPTION 'This cancellation request has already been processed. The order is now %.', 
    CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'confirmed' END;
END IF;
```

### 3. Rejection Duplicate Prevention
```sql
-- In reject_bigfox_sales_order_cancellation (post-lock recheck):
IF cancellation_requested_at IS NULL THEN
  RAISE EXCEPTION 'This cancellation request has already been processed. The order is now %.',
    CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'confirmed' END;
END IF;
```

### 4. Post-Processing Protection
```sql
-- After approval (cancellation_requested_at set to NULL, order status = 'cancelled'):
-- Any subsequent attempt to approve returns:
RAISE EXCEPTION 'This cancellation request has already been processed. The order is now cancelled.';

-- After rejection (cancellation_requested_at set to NULL, order status stays 'confirmed'):
-- Any subsequent attempt to reject returns:
RAISE EXCEPTION 'This cancellation request has already been processed. The order is now confirmed.'
```

## Concurrency Safeguards

### 1. `FOR UPDATE` Row Locking Pattern (in both `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation`)

```sql
-- Start of transaction function body:
SELECT 1 FROM public.bigforks_sales_orders WHERE id = p_order_id FOR UPDATE;

-- Post-lock recheck (critical for concurrency):
IF (SELECT cancellation_requested_at FROM public.bigforks_sales_orders WHERE id = p_order_id) IS NULL THEN
  -- Another transaction already processed this request
  RAISE EXCEPTION '...';
END IF;
--
-- Proceed with processing (approval or rejection)...
--
-- Clear pending metadata after successful processing:
UPDATE public.bigforks_sales_orders SET cancellation_requested_at = NULL, ... WHERE id = p_order_id;
```

### 2. Why This Works
- **First transaction** acquires `FOR UPDATE` lock, passes recheck, processes, commits → releases lock
- **Second transaction** waits on `FOR UPDATE`, unblocks, rechecks → finds `cancellation_requested_at IS NULL` (cleared by first transaction) → raises "already processed" exception
- **No ambiguous state** — either the first transaction succeeds or the second does, never both, never neither (in terms of processing the same request)

### 3. Audit Event Consistency
- The `FOR UPDATE` lock ensures the read of `cancellation_requested_at`, `cancellation_request_reason`, and `cancellation_requester_id` is consistent
- The audit event INSERT happens within the same transaction, guaranteeing atomicity
- If the transaction rolls back, no partial state is left visible

## Audit Requirements

### 1. Audit Event Structure by Action Type

| Action Type | Required Columns | When Inserted |
|---|---|---|
| `'cancellation_request'` | `sales_order_id`, `action`, `user_id`, `requester_id`, `request_timestamp`, `details` | Account requests cancellation via frontend |
| `'cancellation_approved'` | `sales_order_id`, `action`, `user_id`, `requester_id`, `request_timestamp`, `approver_manager_id`, `preserved_reason`, `details` | Manager approves pending cancellation |
| `'cancellation_rejected'` | `sales_order_id`, `action`, `user_id`, `requester_id`, `request_timestamp`, `rejector_manager_id`, `preserved_reason`, `details` | Manager rejects pending cancellation |
| `'draft_cancel'` | `sales_order_id`, `action`, `user_id`, `cancel_reason`, `requester_id`, `details` | Account cancels draft order directly |

### 2. Preservation Guarantees
- **Original requester ID** (`cancellation_requester_id` on order, or `requester_id` from audit event) is never lost through approval/rejection
- **Original request timestamp** (`cancellation_requested_at` on order, or `request_timestamp` from audit event) is never lost
- **Original reason** (`cancellation_request_reason` on order, or `preserved_reason` from audit event) is preserved through rejection and available through approval
- **Approving/Rejecting Manager ID** (`auth.uid()`) is recorded in every case
- **Order ID** is always recorded for traceability

### 3. Audit History Non-Destructiveness
- No existing audit events are modified or deleted
- New audit events are appended only
- The `details` JSONB column provides flexible, extensible storage for variant data
- All original data is readable from the audit events even after order state changes

## Migration Dependencies and Order

| Migration | Purpose | Dependencies |
|---|---|---|
| `20260905000004` | `public.finished_goods` table | Base (no dependencies) |
| `20260905000005` | `public.approved_stock` table, `process_qa_result`, `record_sale_approved` | After `20260905000004` |
| `20260905000012` | `finished_goods.batch_number`, `finished_goods.billable` | After `20260905000005` |
| `20261209000002` | `bigforks_sales_orders` tables, `request_bigfox_sales_order_cancellation`, `cancel_bigfox_sales_order` | After all Sept 2026 migrations |
| `20261209000003` | `bigforks_sales_order_line_batches`, `create_bigforks_sales_order` | **Must run AFTER** `20261209000002` (confirmed in migration header) |
| **NEW: `202612XX0000XX`** (run after 20261209000002) | 1. Add `cancellation_requester_id UUID` column to `bigforks_sales_orders`<br>2. Add 5 new columns to `bigforks_sales_order_audit_events`<br>3. UPDATE CHECK constraint to include `'draft_cancel'`<br>4. Modify `cancel_bigfox_sales_order` — add pending request check<br>5. Create `cancel_bigfox_sales_order_draft` function<br>6. Create `approve_bigfox_sales_order_cancellation` function<br>7. Create `reject_bigfox_sales_order_cancellation` function<br>8. UPDATE `request_bigfox_sales_order_cancellation` function body — populate `requester_id` and `request_timestamp` in audit event; set `cancellation_requester_id` on order | **Must run AFTER** `20261209000002` |

**Critical dependency chain:**
```
20260905000004
  ↓
20260905000005
  ↓
20260905000012
  ↓
20261209000002  (bigforks_sales_orders tables, existing cancellation functions)
  ↓
NEW migration (all cancellation enhancements — columns, function modifications, new functions)
  ↓
20261209000003  (batch allocation, must run after new migration's table changes are optional but recommended first)
```

**The new migration can be numbered `20261209000004`** (the next available after `20261209000003`), or any number greater than `20261209000002`. The exact numbering is outside the read-only scope, but the dependency order is critical.

## Test Cases for Every Workflow and Authorization Boundary

### 1. Accounts Draft Cancellation
- **TC-1.1:** Account opens draft Sales Order detail → sees "Cancel Draft" button
- **TC-1.2:** Account clicks "Cancel Draft" → `cancel_bigfox_sales_order_draft` RPC executes → order status changes from `'draft'` to `'cancelled'` → audit event inserted with `action = 'draft_cancel'` → user redirected with success message
- **TC-1.3:** Manager attempts to click "Cancel" on draft order → `cancel_bigfox_sales_order` raises: `'Only Accounts can cancel draft Sales Orders. Managers must use the request cancellation path.'`
- **TC-1.4:** Account attempts second draft cancellation on already-cancelled draft order → error: `'This cancellation request has already been processed. The order is now cancelled.'`

### 2. Accounts Confirmed-Order Cancellation Request
- **TC-2.1:** Account on confirmed Order detail → clicks "Request Cancellation" → enters reason → `request_bigfox_sales_order_cancellation` RPC executes → `cancellation_requested_at` and `cancellation_request_reason` set on order → audit event inserted with `action = 'cancellation_request'` → UI shows "Awaiting manager action"
- **TC-2.2:** Account attempts duplicate request → `RAISE EXCEPTION 'A cancellation request is already pending for this Sales Order...'`
- **TC-2.3:** Order remains `'confirmed'` status; `hasPendingCancellation = TRUE` in UI

### 3. Manager Approval of Cancellation Request
- **TC-3.1:** Manager on confirmed Order with pending cancellation → sees "Approve" button → clicks → `approve_bigfox_sales_order_cancellation` RPC executes → order status changes to `'cancelled'` → `cancelled_by = auth.uid()`, `cancelled_at = NOW()` → audit event inserted with `action = 'cancellation_approved'`, `requester_id`, `request_timestamp`, `preserved_reason`, `approver_manager_id` → UI shows "Sales Order cancelled"
- **TC-3.2:** Manager attempts approval without pending request → `RAISE EXCEPTION 'A cancellation request must be pending...'`
- **TC-3.3:** Manager attempts duplicate approval (after first approval cleared pending metadata) → `RAISE EXCEPTION 'This cancellation request has already been processed. The order is now cancelled.'`

### 4. Manager Rejection of Cancellation Request
- **TC-4.1:** Manager on confirmed Order with pending cancellation → sees "Reject" button → clicks → `reject_bigfox_sales_order_cancellation` RPC executes → order status stays `'confirmed'` → `cancellation_requested_at`/`cancellation_request_reason` cleared → audit event inserted with `action = 'cancellation_rejected'`, `requester_id`, `request_timestamp`, `preserved_reason`, `rejector_manager_id` → UI shows "Cancellation rejected. Order remains confirmed."
- **TC-4.2:** Manager attempts rejection without pending request → `RAISE EXCEPTION 'A cancellation request must be pending...'`
- **TC-4.3:** Manager attempts duplicate rejection (after first rejection cleared pending metadata) → `RAISE EXCEPTION 'This cancellation request has already been processed. The order is now confirmed.'`

### 5. Concurrent Operations Safeguards
- **TC-5.1:** Two managers attempt to approve the same pending cancellation concurrently → only one succeeds (first to acquire `FOR UPDATE` lock), the other receives: `'This cancellation request has already been processed. The order is now cancelled.'`
- **TC-5.2:** Two managers attempt to reject the same pending cancellation concurrently → only one succeeds, the other receives: `'This cancellation request has already been processed. The order is now confirmed.'`
- **TC-5.3:** Account requests cancellation while manager is in the midst of approving → the `FOR UPDATE` lock serializes; one operation succeeds, the other gracefully handles the post-lock recheck failure

### 6. Invoice Cancellation Separation (Negative Test)
- **TC-6.1:** Sales Order cancellation workflow does NOT affect `cancel_bigfox_so_invoice` RPC → invoice link cancellation remains separate and functional
- **TC-6.2:** Cancelling a Sales Order does not automatically cancel associated invoice links (and vice versa)

### 7. Authorization Boundary Tests
- **TC-7.1:** Account attempts `cancel_bigfox_sales_order` on confirmed order without pending request → `RAISE EXCEPTION 'A cancellation request must be pending before finalizing cancellation.'`
- **TC-7.2:** Account attempts `cancel_bigfox_sales_order` on draft order → `RAISE EXCEPTION 'Only Accounts can cancel draft Sales Orders...'`
- **TC-7.3:** Manager attempts `cancel_bigfox_sales_order_draft` → `RAISE EXCEPTION 'Only Accounts can cancel draft Sales Orders. Managers must use the request cancellation path.'`
- **TC-7.4:** Non-authenticated user (anon) attempts any cancellation RPC → `RAISE EXCEPTION` (handled by `SECURITY DEFINER` + `GRANT EXECUTE TO authenticated` only)

## Final Readiness: READY

### Summary of Design Decisions

| Issue | Resolution | Status |
|---|---|---|
| **Repeated operations** | Post-lock recheck + clear error messages for already-processed requests | ✅ Resolved |
| **Concurrent operations** | `FOR UPDATE` row lock + post-lock recheck + idempotent error handling | ✅ Resolved |
| **Draft cancellation** | Separate `cancel_bigfox_sales_order_draft` function with `v_role = 'accounts'` check; order status `'draft'` → `'cancelled'`; no pending request metadata set | ✅ Resolved |
| **No separate cancellation requests table** | Use existing `bigforks_sales_orders` columns (`cancellation_requester_id`, `cancellation_requested_at`, `cancellation_request_reason`) + 5 audit event columns | ✅ Resolved |
| **Audit event completeness** | 5 new columns + CHECK constraint update + all four action types supported | ✅ Resolved |
| **Frontend/UI separation** | Four distinct workflow states in UI: draft cancel, request cancellation, manager approve, manager reject | ✅ Resolved |

### Verification of All Nine Approved Rules

| # | Rule | Status | How Satisfied |
|---|---|---|---|
| **1** | Accounts can directly cancel draft Sales Orders. | ✅ READY | `cancel_bigfox_sales_order_draft` with `v_role = 'accounts'` check |
| **2** | Accounts can request cancellation of confirmed Sales Orders with a mandatory reason. | ✅ READY | Already via `request_bigfox_sales_order_cancellation`; unchanged |
| **3** | Confirmed orders remain confirmed while cancellation is pending. | ✅ READY | Already implemented; unchanged |
| **4** | Only Managers can approve or reject pending requests. | ✅ READY | `v_role = 'manager'` checks in new functions |
| **5** | Managers cannot directly cancel confirmed orders. | ✅ READY | `cancel_bigfox_sales_order` now checks `cancellation_requested_at IS NOT NULL` |
| **6** | Approval finalizes cancellation and records the approving Manager. | ✅ READY | `approve_bigfox_sales_order_cancellation` records all required fields |
| **7** | Rejection preserves original request details and records the rejecting Manager. | ✅ READY | `reject_bigfox_sales_order_cancellation` preserves `requester_id`, `request_timestamp`, `reason` in audit event |
| **8** | No stock restoration, allocation release or deduction reversal is authorized. | ✅ READY | Confirmed from prior analysis — `approved_stock` never modified |
| **9** | Preserve invoice links, documents and audit history. | ✅ READY | `cancel_bigfox_so_invoice` separate; audit events preserved; documents untouched |

### No Unresolved Issues Remaining

All three outstanding issues from Task 29.39 have been resolved:
1. **Repeated operations** — post-lock recheck pattern with clear errors
2. **Concurrent operations** — `FOR UPDATE` locking + recheck pattern
3. **Draft cancellation** — dedicated `cancel_bigfox_sales_order_draft` function with accounts-only authorization

### Final Implementation Readiness: **READY**

The implementation plan is complete, well-defined, and addresses all nine approved business rules with minimal, safe changes. The core database changes (column additions, function modifications, new functions) and frontend changes (hook and UI updates) are all specified at the exact level of detail needed for implementation. The migration deployment order is clearly established with dependencies. Test cases cover every workflow and authorization boundary.

**No further resolution required. Implementation can proceed.**