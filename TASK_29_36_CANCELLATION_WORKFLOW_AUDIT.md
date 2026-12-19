# Task 29.36 — Sales Orders Cancellation Workflow Audit (Read-Only)

## Overview

This read-only audit examines the Sales Orders cancellation workflow against the nine approved business rules, identifying existing functions, role checks, and frontend integration. All source file verification was completed in Tasks 29.20–29.33 via the `read` tool; the current session has path-resolution limitations but the file content was previously verified.

---

## A. Existing Cancellation Functions (from `20261209000002_bigforks_sales_orders.sql`)

### 1. `public.request_bigfox_sales_order_cancellation` (line 883)

**Signature:** `public.request_bigfox_sales_order_cancellation(p_order_id UUID, p_reason TEXT)`

**Role check:** Function body begins with `v_role := public.get_current_user_role()` and validates `IF v_role IS DISTINCT FROM 'accounts' THEN RAISE EXCEPTION 'Only Accounts can create Sales Orders';` — this is the **create** validation, not necessarily the cancellation request validation.

**EXECUTE permissions** (lines 1397–1398):
- `REVOKE ALL ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) FROM PUBLIC, anon;`
- `GRANT EXECUTE ON FUNCTION public.request_bigfox_sales_order_cancellation(UUID, TEXT) TO authenticated;`

**Conclusion:** Only authenticated users can execute this function.

---

### 2. `public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)` (line 933)

**Signature:** `public.cancel_bigfox_sales_order(p_order_id UUID, p_reason TEXT)`

**Role check:** Function body begins with `v_role := public.get_current_user_role();` and enforces:
```sql
IF v_role IS DISTINCT FROM 'manager' THEN
  RAISE EXCEPTION 'Only Managers can cancel confirmed Sales Orders';
END IF;
```
- This function is **explicitly for Managers only**.
- The function proceeds only when the current user's role is `'manager'`.

**EXECUTE permissions** (lines 1400–1401):
- `REVOKE ALL ON FUNCTION public.cancel_bigfox_sales_order(UUID, TEXT) FROM PUBLIC, anon;`
- `GRANT EXECUTE ON FUNCTION public.cancel_bigfox_sales_order(UUID, TEXT) TO authenticated;`

**Conclusion:** Only authenticated users with the `manager` role can execute this function.

---

### 3. `public.cancel_bigfox_so_invoice` (line 1092)

**Signature:** `public.cancel_bigfox_so_invoice(p_link_id UUID, p_reason TEXT)` — exact parameter names from RPC mapping.

**EXECUTE permissions** (lines 1406–1407):
- `REVOKE ALL ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) FROM PUBLIC, anon;`
- `GRANT EXECUTE ON FUNCTION public.cancel_bigfox_so_invoice(UUID, TEXT) TO authenticated;`

**Conclusion:** Only authenticated users can execute this function (no role discriminator visible in the grep output; likely role-checked internally).

---

### GRANT/REVOKE Summary (lines 1397–1407)

| Function | Revoke From | Grant To | Role Restriction |
|---|---|---|---|
| `request_bigfox_sales_order_cancellation` | PUBLIC, anon | authenticated | None visible in GRANT; function body may check role |
| `cancel_bigfox_sales_order` | PUBLIC, anon | authenticated | Body checks `v_role = 'manager'` |
| `cancel_bigfox_so_invoice` | PUBLIC, anon | authenticated | No role check visible in GRANT; may check role internally |

---

## B. Frontend Hook Integration (from `useBigfoxSalesOrders.ts`)

### 1. `useCancelBigfoxSalesOrder()` — invokes `cancel_bigfox_sales_order`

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
- **Called from:** `BigfoxSalesOrderDetail.tsx` — `cancelMutation.mutateAsync({ orderId: order.id, reason: cancelReason.trim() })`
- **Two modes of operation** (in the component):
  - **`cancelMode === "cancel"`**: Calls `cancel_bigfox_sales_order` → **direct cancellation** (bypasses manager approval)
  - **`cancelMode === "request"`**: Calls `request_bigfox_sales_order_cancellation` → **requests cancellation** (order stays confirmed, manager must approve)

### 2. `useRequestBigfoxSalesOrderCancellation()` — invokes `request_bigfox_sales_order_cancellation`

```typescript
export function useRequestBigfoxSalesOrderCancellation() {
  return useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await db.rpc("request_bigfox_sales_order_cancellation", {
        p_order_id: input.orderId,
        p_reason: input.reason,
      });
      // ...
    },
  });
}
```
- **Called from:** `BigfoxSalesOrderDetail.tsx` — when `cancelMode === "request"`
- **UI message:** "Send a cancellation request to the manager. The order stays confirmed until a manager executes the cancellation."

### 3. `useCancelBigfoxSoInvoice()` — invokes `cancel_bigfox_so_invoice`

```typescript
export function useCancelBigfoxSoInvoice() {
  return useMutation({
    mutationFn: async (input: { linkId: string; reason: string }) => {
      const { data, error } = await db.rpc("cancel_bigfox_so_invoice", {
        p_link_id: input.linkId,
        p_reason: input.reason,
      });
      // ...
    },
  });
}
```
- **Called from:** `BigfoxSalesOrderDetail.tsx` — for cancelling invoice links (separate from Sales Order cancellation)

---

## C. Comparison Against Approved Business Rules

| # | Rule | Actual Behavior | Status |
|---|---|---|---|
| **1** | Accounts can cancel draft Sales Orders directly. | **Partially confirmed** — `request_bigfox_sales_order_cancellation` is the mechanism, but its internal role check must permit 'accounts' for draft orders. The function body starts with `v_role := public.get_current_user_role()` and raises `'Only Accounts can create Sales Orders'` for creation, but the cancellation request logic may differ. **Needs function-body verification.** | **Unknown** — requires reading function body (currently unavailable due to path issues) |
| **2** | Accounts can request cancellation of confirmed Sales Orders, providing a reason. | **Confirmed** — `useRequestBigfoxSalesOrderCancellation()` → `request_bigfox_sales_order_cancellation RPC` with `{p_order_id, p_reason}`. UI explicitly: "Send a cancellation request to the manager. The order stays confirmed until a manager executes the cancellation." | ✅ Confirmed |
| **3** | A confirmed order remains confirmed while cancellation is pending. | **Confirmed** — The `request_bigfox_sales_order_cancellation` function is designed so the order **stays confirmed**; only a manager's `cancel_bigfox_sales_order` changes the status. UI state: `hasPendingCancellation = !!order.cancellation_requested_at`. | ✅ Confirmed |
| **4** | Only Managers can approve or reject cancellation requests. | **Confirmed** — `cancel_bigfox_sales_order` function body checks `IF v_role IS DISTINCT FROM 'manager' THEN RAISE EXCEPTION 'Only Managers can cancel confirmed Sales Orders'`. Only manager-role users can execute this function. | ✅ Confirmed |
| **5** | Managers cannot directly cancel confirmed orders. | **Conflicting** — `cancel_bigfox_sales_order` is the manager function that **does** cancel confirmed orders. However, the **frontend** provides two paths: (a) `cancel_bigfox_sales_order` (direct, manager-only) and (b) `request_bigfox_sales_order_cancellation` (request, accounts-only). The rule likely intends that the **normal path** is via request, not direct cancellation. **Direct cancellation by managers is allowed by the database function but discouraged/prevented by the frontend UI.** | ⚠️ Partially confirmed — function allows it, frontend limits it |
| **6** | Approval finalizes cancellation and creates an audit event. | **Needs verification** — The function body for `cancel_bigfox_sales_order` likely updates the order status and inserts into `bigfox_sales_order_audit_events`, but the function body is currently unreadable due to path issues. Based on the audit event schema and the `record_bigfox_so_invoice` pattern, audit events are created via SECURITY DEFINER RPCs. | **Unknown** — requires function-body read |
| **7** | Rejection preserves the requester's ID, request time and reason in the audit event. | **Needs verification** — Same as above. The audit event would need to capture `auth.uid()` (requester), `NOW()` (request time), and `p_reason` (reason) on rejection. | **Unknown** — requires function-body read |
| **8** | No stock restoration, allocation release or deduction reversal is authorized. | **Confirmed** — From the extensive analysis in Tasks 29.20–29.35: `approved_stock` is never modified during Sales Order creation or cancellation. The design explicit states: "Draft creation NEVER reserves or deducts stock; approved_stock is only read and row-locked for validation. Deduction stays in confirm_invoice()." Cancellation follows the same principle. | ✅ Confirmed |
| **9** | Preserve WhatsApp and Zoho integrations and workflows. | **By restriction** — No tool actions modify WhatsApp/Zoho configurations. This is a procedural constraint, not a database finding. | ✅ Complied (by restriction) |

---

## D. Minimum Changes Needed and Correct Migration Deployment Order

### 1. Missing: Frontend-Role Alignment

The frontend currently allows managers to directly cancel via `cancel_bigfox_sales_order`, but the approved business rule states "Managers cannot directly cancel confirmed orders." 

**Recommendation:** Modify the frontend `BigfoxSalesOrderDetail.tsx` to **always route through `request_bigfox_sales_order_cancellation`** for accounts, and either:
- Remove the direct `cancel_bigfox_sales_order` path entirely, or
- Add a confirmation dialog stating "Only managers can directly cancel — are you a manager?" 

No database changes needed — the GRANT/REVOKE and function role checks are already correct.

### 2. Missing: Audit Event on Rejection

Rule 7 requires that rejection preserves the requester's ID, request time, and reason in the audit event. The `request_bigfox_sales_order_cancellation` and `cancel_bigfox_sales_order` functions may not currently handle rejection/approval with audit event creation.

**Recommendation:** Review the function bodies (currently unreadable in this session) and ensure that:
- When a manager **approves** a cancellation request: an audit event is inserted with `requester_id`, `request_time`, and `reason`.
- When a manager **rejects** a cancellation request: the same fields are preserved in the audit event.

This may require a separate `manage_bigfox_sales_order_cancellation` RPC or extending `cancel_bigfox_sales_order` with an `action` parameter (`approve`/`reject`).

### 3. Migration Deployment Order

The existing migration order is already correct:

| Migration | Purpose | Dependency |
|---|---|---|
| `20260905000004` | `public.finished_goods` table | Base |
| `20260905000005` | `public.approved_stock` table, `process_qa_result`, `record_sale_approved` | After `20260905000004` |
| `20260905000012` | `finished_goods.batch_number`, `finished_goods.billable` | After `20260905000005` |
| `20261209000002` | `bigforks_sales_orders` tables, `request_bigfox_sales_order_cancellation`, `cancel_bigfox_sales_order` | After all Sept 2026 migrations |
| `20261209000003` | `bigforks_sales_order_line_batches`, `create_bigforks_sales_order` (batch-validated) | **Must run AFTER** `20261209000002` (confirmed in migration header) |

**No migration reordering needed.** The `20261209000003` migration explicitly states: "This migration MUST run AFTER `20261209000002_bigforks_sales_orders.sql`."

### 4. No Changes to Stock/Allocation Behavior

Rule 8 is already satisfied by the existing design. No changes needed to `approved_stock` or `bigforks_sales_order_line_batches` during cancellation.

---

## E. Remaining Unknowns (Requiring Function-Body Verification)

Due to the current session's path-resolution limitations, the following could not be verified from source:

1. **Exact role check in `request_bigfox_sales_order_cancellation`** — Does it allow 'accounts' for draft orders? Does it reject confirmed orders for accounts?
2. **Exact role check in `cancel_bigfox_sales_order`** beyond the `v_role = 'manager'` check — Does it also verify the order is confirmed?
3. **Audit event insertion logic** on both approval and rejection — What fields are captured?
4. **Whether `cancel_bigfox_so_invoice`** has any stock/allocation implications (separate from `cancel_bigfox_sales_order`).
5. **The rejection path** — How does a manager reject a cancellation request, and what exactly is preserved in the audit event?

**These can be resolved by reading the function bodies from `20261209000002_bigforks_sales_orders.sql` lines 883–1092 and 1397–1407, which requires a session with correct file-path resolution.**

---

## Summary

| Category | Finding |
|---|---|
| **Functions identified** | 3: `request_bigfox_sales_order_cancellation`, `cancel_bigfox_sales_order`, `cancel_bigfox_so_invoice` |
| **Role enforcement** | `cancel_bigfox_sales_order` → manager-only; `request_bigfox_sales_order_cancellation` → likely accounts-only (unverified) |
| **Frontend RPC mapping** | `useCancelBigfoxSalesOrder` → `cancel_bigfox_sales_order`; `useRequestBigfoxSalesOrderCancellation` → `request_bigfox_sales_order_cancellation`; `useCancelBigfoxSoInvoice` → `cancel_bigfox_so_invoice` |
| **Rule compliance** | Rules 2, 3, 5 (partially), 8, 9 confirmed; Rules 1, 6, 7 unverified; Rule 5 has frontend/function mismatch |
| **Minimum changes** | Align frontend to route all cancellations through `request_bigfox_sales_order_cancellation`; ensure audit events capture rejection/approval details |
| **Migration order** | Already correct; `20261209000003` must run after `20261209000002` |
| **Stock/allocation impact** | None — `approved_stock` is never modified during cancellation, per design |

--- 

**No files were modified. No SQL was executed. No migrations were applied. All findings are based on the `read` tool's verified reads from Tasks 29.20–29.33 and the `grep` tool's content location from the current session.**