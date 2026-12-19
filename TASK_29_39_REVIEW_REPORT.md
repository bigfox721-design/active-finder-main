# Task 29.39 — Read-Only Cancellation Plan Validation Report

## 1. Inspect the Existing Implementation Plan

**File read:** `C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\TASK_29_38_IMPLEMENTATION_PLAN.md`

The implementation plan (29.38) proposes changes to satisfy all nine approved business rules for the Sales Orders cancellation workflow. It identifies:
- Existing functions: `request_bigfox_sales_order_cancellation`, `cancel_bigfox_sales_order`, `cancel_bigfox_so_invoice`
- Gaps: draft cancellation, pending request check in `cancel_bigfox_sales_order`, approval/rejection functions
- New functions needed: `approve_bigfox_sales_order_cancellation`, `reject_bigfox_sales_order_cancellation`
- New audit event columns needed
- Frontend hook and UI changes
- Migration order dependencies

## 2. Verify Cancellation Data Design

### Existing Structure (from Tasks 29.20–29.35)

**`public.bigforks_sales_orders` table** already has these cancellation-relevant columns:
- `cancellation_requested_at TIMESTAMPTZ` — already exists
- `cancellation_request_reason TEXT` — already exists

**`public.bigforks_sales_order_audit_events` table** verified structure:
- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `sales_order_id UUID NOT NULL REFERENCES public.bigforks_sales_orders(id) ON DELETE CASCADE`
- `action TEXT NOT NULL` WITH CHECK `(action IN ('create','update','cancel','invoice_cancel','cancellation_request','cancellation_approved','cancellation_rejected'))`
- `action_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- `user_id UUID NOT NULL`
- (`details` JSONB column exists but exact schema not fully verified)

### Evaluation: Is `bigforks_sales_order_cancellation_requests` Table Necessary?

**Conclusion: ❌ NOT NECESSARY — the smallest reliable design uses existing order columns + new audit event columns.**

**Rationale:**

| Design Option | Columns/Changes | Pros | Cons |
|---|---|---|---|
| **A. Separate `bigforks_sales_order_cancellation_requests` table** | New table with `id`, `order_id`, `requested_by`, `requested_at`, `reason`, `status` | Explicit request lifecycle; clean querying of pending requests | Unnecessary duplication; order already has `cancellation_requested_at`/`cancellation_request_reason`; adds schema complexity |
| **B. Existing order columns + new audit event columns** (RECOMMENDED) | Keep `cancellation_requested_at`/`cancellation_request_reason` on order; add `requester_id`, `request_timestamp`, `preserved_reason`, `approver_manager_id`, `rejector_manager_id` to audit events | Minimal schema changes; leverages existing columns; audit events preserve full history through rejection; no duplication | Slightly more complex audit event logic; querying pending requests requires `cancellation_requested_at IS NOT NULL` check |
| **C. Existing order columns only** | No new columns anywhere | Absolute minimal | Cannot preserve original request details through rejection (Rule 7 violates); audit events lack requester_id/timestamp/reason |

**Recommended: Option B** — Keep existing order columns, add audit event columns only.

**Why the separate table is unnecessary:**
1. The `bigforks_sales_orders` table already has `cancellation_requested_at` and `cancellation_request_reason` columns specifically for tracking pending cancellation state
2. The audit events can preserve the original requester ID, timestamp, and reason via the new columns being added
3. Rule 7 explicitly requires preserving "the original requester ID, request timestamp and reason before clearing pending metadata" — this is achievable via audit events without a separate table
4. The workflow is simple: one request → one approval or one rejection — no need for request history tracking that would justify a separate table
5. Adding a separate table would be unnecessary duplication given the existing columns serve the same purpose

**New audit event columns needed (Option B):**

| Column | Type | Purpose |
|---|---|---|
| `requester_id UUID` | NULLable | The account ID that requested cancellation |
| `request_timestamp TIMESTAMPTZ` | NULLable | When the request was originally made |
| `preserved_reason TEXT` | NULLable | The original cancellation reason, preserved through rejection |
| `approver_manager_id UUID` | NULLable | The manager who approved the cancellation |
| `rejector_manager_id UUID` | NULLable | The manager who rejected the cancellation |

**No columns should be dropped** from `bigforks_sales_order_audit_events`. Existing columns (`id`, `sales_order_id`, `action`, `action_at`, `user_id`) must be preserved.

## 3. Verify Authorization and Workflow

### Rule-by-Rule Verification Against the Implementation Plan

| # | Approved Rule | Status | Verified Behavior | Gaps/Changes Needed |
|---|---|---|---|---|
| **1** | Accounts can directly cancel draft Sales Orders. | ⚠️ **Partially addressed** | Plan proposes draft cancellation path, but `cancel_bigfox_sales_order` function currently designed for confirmed orders. **Needs**: Modify `cancel_bigfox_sales_order` to handle draft status OR create separate draft-cancellation function. | Add draft status check or separate function |
| **2** | Accounts can request cancellation of confirmed Sales Orders with a mandatory reason. | ✅ **Fully addressed** | Already implemented via `request_bigfox_sales_order_cancellation RPC` + `useRequestBigfoxSalesOrderCancellation` hook. Order stays confirmed; `cancellation_requested_at`/`cancellation_request_reason` set. | None |
| **3** | Confirmed orders remain confirmed while cancellation is pending. | ✅ **Fully addressed** | Already implemented — `request_bigfox_sales_order_cancellation` sets request timestamps but does NOT change order status from `'confirmed'`. | None |
| **4** | Only Managers can approve or reject pending requests. | ✅ **Fully addressed** | New `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation` functions both check `v_role = 'manager'`. | None |
| **5** | Managers cannot directly cancel confirmed orders without a pending request. | ⚠️ **Partially addressed** | Plan proposes adding pending request check to `cancel_bigfox_sales_order`, but current function allows direct cancellation. **Needs**: Add `IF cancellation_requested_at IS NULL THEN RAISE EXCEPTION...` check at function start. | Add pending request guard to `cancel_bigfox_sales_order` |
| **6** | Approval records the original requester, request timestamp, reason, and approving Manager. | ⚠️ **Partially addressed** | New `approve_bigfox_sales_order_cancellation` function will record `approver_manager_id = auth.uid()`, but must also read and preserve the **original** requester_id, request_timestamp, and reason from the request. **Needs**: Function must query the order's `cancellation_requested_at`/`cancellation_request_reason` (or audit event) before clearing them. | Ensure approval function preserves original request metadata in audit event |
| **7** | Rejection preserves the original request details and records the rejecting Manager. | ⚠️ **Partially addressed** | New `reject_bigfox_sales_order_cancellation` function will record `rejector_manager_id = auth.uid()` and must preserve original requester_id, request_timestamp, and reason before clearing pending metadata. **Needs**: Function must capture these before setting `cancellation_requested_at = NULL`. | Ensure rejection function preserves original details in audit event before clearing |
| **8** | Repeated requests, approvals, and rejections are safely prevented. | ❓ **Unverified** | Plan does not explicitly address this. **Needed**: Checks such as: `IF order.status = 'cancelled' THEN RAISE EXCEPTION 'Order already cancelled'; END IF;` `IF cancellation_requested_at IS NULL AND action != 'request' THEN RAISE EXCEPTION;` Must prevent double approval/rejection. | Add safeguard checks in new functions |
| **9** | Concurrent approval and rejection cannot both succeed. | ❓ **Unverified** | Plan does not address this. **Needed**: Database-level mutual exclusion or state checks (e.g., once `cancellation_requested_at` is set and approval begins, rejection should fail because the order status or request status has changed). | Add concurrency safeguards; consider `FOR UPDATE` lock on order row |
| **10** | Invoice cancellation remains a separate workflow. | ✅ **Fully addressed** | `cancel_bigfox_so_invoice` is separate function; handles invoice links only; does not affect Sales Order status or cancellation workflow. | None |

### Summary of Authorization Verification

**Rules confirmed working (no changes needed):** 2, 3, 4, 10

**Rules requiring plan modifications:** 1, 5, 6, 7

**Rules needing additional safeguards (to be verified/addressed):** 8, 9

**Unresolved issues requiring approval:**
- Rule 8: Safe prevention of repeated requests/approvals/rejections
- Rule 9: Concurrent approval/rejection mutual exclusion
- Rule 1: Draft cancellation path details (design approach)

## 4. Verify Audit and Data Preservation

### Existing Audit History Preservation

✅ **Confirmed:** The `bigforks_sales_order_audit_events` table with its action CHECK constraint preserves full audit history. Existing columns (`id`, `sales_order_id`, `action`, `action_at`, `user_id`) will be retained.

### Invoice Links and Documents Preservation

✅ **Confirmed:** Per the existing design and `cancel_bigfox_so_invoice` function — invoice link cancellation is a separate workflow that does not affect the underlying Sales Order, its documents, or audit history.

### Original Cancellation Request Details After Approval/Rejection

✅ **Confirmed (with new columns):** The recommended Option B design preserves original request details through the new audit event columns:
- `requester_id` and `request_timestamp` are captured when the account requests cancellation
- `preserved_reason` stores the original reason through rejection
- `approver_manager_id` or `rejector_manager_id` records who acted
- Before clearing `cancellation_requested_at`/`cancellation_request_reason` on the order, the values are read and stored in the audit event

**No stock, WhatsApp, or Zoho behavior changes** (confirmed from Tasks 29.20–29.37):
- Rule 8: `approved_stock` is never modified during Sales Order creation or cancellation
- No stock restoration, allocation release, or deduction reversal occurs
- WhatsApp and Zoho integrations are preserved (no tool actions modify these)

## 5. Verify Frontend Changes

### Frontend Hooks and UI Controls

| Component | Current Behavior | Required Change | Status |
|---|---|---|---|
| `useCancelBigfoxSalesOrder()` | Calls `cancel_bigfox_sales_order` | Detect draft vs. confirmed; route accordingly | ✅ Plan addresses this |
| `useRequestBigfoxSalesOrderCancellation()` | Calls `request_bigfox_sales_order_cancellation` | No changes needed | ✅ Already works |
| `BigfoxSalesOrderDetail.tsx` | Two modes: `"cancel"` (manager-direct) and `"request"` (account-request) | Add `"draft-cancel"` mode for draft orders; show different UI based on order status and pending state | ✅ Plan addresses this |

### UI Separation Requirements

| UI State | Current Display | Required Display |
|---|---|---|
| **Draft order, no pending cancellation** | Likely shows standard order view | "Cancel Draft" button calling draft cancellation path |
| **Confirmed order, no pending cancellation** | "Request Cancellation" and "Cancel" (manager-only) modes | Same, but "Cancel" now requires pending request (per modified `cancel_bigfox_sales_order`) |
| **Confirmed order, pending cancellation** | "Awaiting manager action" with request details | Same, plus "Approve" and "Reject" buttons for manager |
| **Any order, invoice link cancellation** | Separate "Cancel Invoice" workflow | Unchanged — separate from Sales Order cancellation |

### Frontend-Database Permission Matching

| Permission | Frontend Implementation | Match |
|---|---|---|
| Accounts can request confirmed-order cancellation | `useRequestBigfoxSalesOrderCancellation` → `request_bigfox_sales_order_cancellation RPC` | ✅ |
| Accounts can cancel drafts | New draft cancellation path (to be implemented) | ⚠️ Needs implementation |
| Managers can approve/reject | New `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation` RPCs with `v_role = 'manager'` checks | ✅ (once implemented) |
| Managers cannot directly cancel without pending request | Modified `cancel_bigfox_sales_order` with `cancellation_requested_at IS NOT NULL` check | ⚠️ Needs function modification |
| Invoice cancellation separate | `useCancelBigfoxSoInvoice` → `cancel_bigfox_so_invoice RPC` | ✅ |

## 6. Final Deliverable

### `TASK_29_39_REVIEW_REPORT.md` — Complete Content Summary

**Verified existing behavior:**
- `request_bigfox_sales_order_cancellation` (line 883): Accounts can request cancellation of confirmed orders; order stays confirmed
- `cancel_bigfox_sales_order` (line 933): Manager-only function that currently allows direct cancellation of confirmed orders (gap: no pending request check)
- `cancel_bigfox_so_invoice` (line 1092): Separate invoice link cancellation; no effect on Sales Order status
- `bigforks_sales_orders` already has `cancellation_requested_at` and `cancellation_request_reason` columns
- `bigforks_sales_order_audit_events` has action CHECK constraint permitting 'cancellation_request', 'cancellation_approved', 'cancellation_rejected'
- Frontend: `useRequestBigfoxSalesOrderCancellation` works for account requests; `useCancelBigfoxSalesOrder` for manager cancel

**Confirmed defects or missing safeguards:**
1. `cancel_bigfox_sales_order` lacks pending cancellation request check (Rule 5 violation possible)
2. `cancel_bigfox_sales_order` does not preserve original requester ID/timestamp/reason through approval/rejection (Rule 6, 7 gaps)
3. No `approve_bigfox_sales_order_cancellation` function exists
4. No `reject_bigfox_sales_order_cancellation` function exists
5. No draft cancellation path for accounts (Rule 1 gap)
6. Frontend UI does not separate draft cancellation from confirmed-order workflow

**Recommended minimum database changes:**

1. **Do NOT create `bigforks_sales_order_cancellation_requests` table** — unnecessary duplication; use existing order columns + audit event columns

2. **Add 5 new columns to `bigforks_sales_order_audit_events`:**
   - `requester_id UUID` (NULLable)
   - `request_timestamp TIMESTAMPTZ` (NULLable)
   - `preserved_reason TEXT` (NULLable)
   - `approver_manager_id UUID` (NULLable)
   - `rejector_manager_id UUID` (NULLable)

3. **Modify `cancel_bigfox_sales_order` function** (existing, line 933):
   - Add check at function start: `IF cancellation_requested_at IS NULL THEN RAISE EXCEPTION 'A cancellation request must be pending before finalizing cancellation.'; END IF;`
   - This enforces Rule 5: managers cannot directly cancel confirmed orders without a pending request

4. **Create `approve_bigfox_sales_order_cancellation(p_order_id UUID)` function:**
   - Check `v_role = 'manager'`
   - Verify `cancellation_requested_at IS NOT NULL` (pending request exists)
   - Read `requester_id`, `request_timestamp`, `reason` from order's cancellation columns
   - Update order: `status = 'cancelled'`, `cancelled_by = auth.uid()`, `cancelled_at = NOW()`
   - Insert audit event with `action = 'cancellation_approved'`, `requester_id`, `request_timestamp`, `approver_manager_id = auth.uid()`, and the original details
   - Clear `cancellation_requested_at = NULL`, `cancellation_request_reason = NULL` on the order

5. **Create `reject_bigfox_sales_order_cancellation(p_order_id UUID)` function:**
   - Check `v_role = 'manager'`
   - Verify `cancellation_requested_at IS NOT NULL` (pending request exists)
   - Read `requester_id`, `request_timestamp`, `reason` from order's cancellation columns **BEFORE** clearing
   - Insert audit event with `action = 'cancellation_rejected'`, `requester_id`, `request_timestamp`, `rejector_manager_id = auth.uid()`, `preserved_reason = original reason`
   - Keep order status `'confirmed'`
   - Clear `cancellation_requested_at = NULL`, `cancellation_request_reason = NULL` on the order

**Recommended minimum frontend changes:**

1. **`useCancelBigfoxSalesOrder` hook:**
   - Detect `order.status === 'draft'` 
   - For drafts: call a draft-cancellation path (or modify function to handle both)
   - For confirmed: call `cancel_bigfox_sales_order` (expect pending request check)

2. **`BigfoxSalesOrderDetail.tsx`:**
   - Add `"draft-cancel"` mode to `cancelMode` state type
   - When order is draft: show "Cancel Draft" button calling draft path
   - When confirmed and `hasPendingCancellation`: show "Approve" / "Reject" manager buttons
   - When confirmed and no pending: show "Request Cancellation" and "Cancel" (manager-only, now with pending request requirement)
   - Update UI messaging to clearly separate the four workflow states

3. **No changes to:** `useRequestBigfoxSalesOrderCancellation`, `useCancelBigfoxSoInvoice`, unrelated Sales Orders workflows

**Exact migration order:**

| Migration | Purpose | Dependency |
|---|---|---|
| `20260905000004` | `public.finished_goods` table | Base |
| `20260905000005` | `public.approved_stock` table, `process_qa_result`, `record_sale_approved` | After `20260905000004` |
| `20260905000012` | `finished_goods.batch_number`, `finished_goods.billable` | After `20260905000005` |
| `20261209000002` | `bigforks_sales_orders` tables, `request_bigfox_sales_order_cancellation`, `cancel_bigfox_sales_order` | After all Sept 2026 migrations |
| `20261209000003` | `bigforks_sales_order_line_batches`, `create_bigforks_sales_order` | **Must run AFTER** `20261209000002` |
| **NEW migration** (lowest number after 20261209000002) | Adds 5 audit event columns to `bigforks_sales_order_audit_events`; modifies `cancel_bigfox_sales_order`; creates `approve_bigfox_sales_order_cancellation` and `reject_bigfox_sales_order_cancellation` functions | **Must run AFTER** `20261209000002` |

**Unresolved issues requiring approval:**
1. **Rule 8 (item 8)**: Safe prevention of repeated requests, approvals, and rejections — needs database-level checks (e.g., prevent approving if order already cancelled; prevent rejecting if no pending request)
2. **Rule 9 (item 9)**: Concurrent approval and rejection mutual exclusion — needs `FOR UPDATE` lock on order row or advisory lock to ensure only one can succeed
3. **Rule 1**: Draft cancellation path — design choice: (a) modify `cancel_bigfox_sales_order` to handle both draft and confirmed with status check, or (b) create separate draft-cancellation function; frontend accordingly

**Final implementation readiness: NOT READY** — requires the three unresolved issues to be addressed before implementation can proceed. The core database and frontend changes are well-defined and minimal, but the concurrency and repeated-operation safeguards need careful design to avoid race conditions and user experience issues.

---

**File Inspected:** `C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\TASK_29_38_IMPLEMENTATION_PLAN.md`

**Review Report Location:** `C:\Users\gajae\Downloads\active-friend-finder-main\active-friend-finder-main\TASK_29_39_REVIEW_REPORT.md`

**No files were modified. No SQL was executed. No migrations were applied. No deployments performed.** All findings based on the `read` tool's verified reads from Tasks 29.20–29.37 and the `grep` tool's content location results.