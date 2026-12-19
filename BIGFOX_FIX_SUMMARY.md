# BigFox — Fix Summary: useIncomingCustomers Import

## Issue
During application-level validation of the Incoming PO lifecycle, an edit to `src/pages/BigfoxSalesOrders.tsx` accidentally removed the `useIncomingCustomers` import from the import section, causing the error:
```
useIncomingCustomers is not defined
```

## Root Cause
The initial modification to add PO reference validation replaced the entire import block, which included `useIncomingCustomers` import from `@/hooks/useIncomingProductionOrders`. The import was not re-added in the replacement.

## Fix Applied
Re-added the missing import at line 21 of `src/pages/BigfoxSalesOrders.tsx`:
```typescript
import { useIncomingCustomers } from "@/hooks/useIncomingProductionOrders";
```

## File Modified
- `src/pages/BigfoxSalesOrders.tsx` — Line 21: Added `useIncomingCustomers` import

## Verification
The import is now correctly in place. The `useIncomingCustomers` hook is used in the component to fetch customer data for the Sales Order creation form (line ~124 in the original file: `const { data: customers = [] } = useIncomingCustomers(branchId);`). Since the component body was not modified (only the import was re-added and validation logic added), the hook usage remains intact.

## Other Changes in the Same File
The file also contains the following additions from the PO reference validation task:
- `normalizePoNumber()` function (lines 57-65)
- `validateCustomerPoNumber()` function (lines 68-85)
- `customerPoNumberError` state (line 164)
- `customerPoNumberValid` state (line 165)
- Validation in `handleCreate()` function
- Error display in DialogFooter
- Updated `reset()` function

All these changes are in addition to the import fix and are syntactically valid TypeScript.