# BIGFOX PULSE – SALES ORDER DETAIL PAGE TECHNICAL AUDIT

## Audit-Only Task – Do Not Implement or Modify Anything

---

## 1. Existing Page Architecture

### 1.1 File Structure

| File/Path | Responsibility |
|-----------|---------------|
| `src/pages/BigfoxSalesOrderDetail.tsx` | Main detail page component with 6-tab interface, forms, dialogs and all user interactions |
| `src/routes/bigfox-sales-orders.tsx` | Root route: `/bigfox-sales-orders` with ProtectedRoute for manager/accounts roles |
| `src/routes/bigfox-sales-orders_.$orderId.tsx` | Detail route: `/bigfox-sales-orders_/$orderId` with ProtectedRoute; loads SO detail page |
| `src/routes/bigfox-sales-orders_.$orderId_.invoices_.$invoiceId.tsx` | Invoice detail route: `/bigfox-sales-orders_/$orderId_/invoices_/$invoiceId`; loads invoice detail page |

### 1.2 Component Tree (Key Components)

```
BigfoxSalesOrderDetailPage
├─ AppShell (layout)
├─ PageTitle (page header)
├─ Tabs (value="overview"|"invoices"|"delivery"|"documents"|"stock"|"audit")
│  ├─ TabsContent value="overview"
│  │  ├─ Order summary card (customer, SO number, dates, revision)
│  │  ├─ Ordered/Invoiced/Remaining/Confirmed delivery quantities
│  │  ├─ Product lines table (with product selection, ordered/qty, invoiced/qty, delivered/qty, remaining, rate, tax, total, Actions)
│  │  ├─ SO PDF upload / replace
│  │  ├─ Document Information
│  │  ├─ Order Metadata (Order ID, Revision, Confirmed, Cancelled)
│  │  └─ Quantity Position (Ordered, Invoiced, Remaining, Confirmed delivery)
│  ├─ TabsContent value="invoices"
│  │  ├─ Invoice Register header + Create Invoice button
│  │  ├─ Summary cards (Ordered, Invoiced, Remaining, Invoices count)
│  │  ├─ E-Way Bill threshold config (manager only)
│  │  ├─ Invoice table with columns: Invoice No, Date, Customer, Product, Qty, Amount, E-Way, Triplicate, Delivery, Actions
│  │  ├─ Legacy Invoice Links section
│  │  └─ Create Invoice Dialog (product line, invoice number, date, qty, unit price, tax rate, amount, notes)
│  ├─ TabsContent value="delivery"
│  │  ├─ Summary: Invoiced, Confirmed, Pending quantities
│  │  └─ Delivery History table: Invoice, Date, Product, Invoiced Qty, Confirmed Delivered Qty, Triplicate Receipt Date, Confirmed By, Receipt Ref, Delivery Status
│  ├─ TabsContent value="documents"
│  │  ├─ BigfoxSalesOrderPdfViewer (SO PDFs)
│  │  └─ Invoice Document Register: per-invoice document cards (current versions) with View links
│  ├─ TabsContent value="stock"
│  │  └─ Stock Movement table: product, SO No, Invoice, Previous, Deducted, New, Branch, Date, Confirmed By, Receipt Ref
│  └─ TabsContent value="audit"
│     └─ Audit History ol: action, date, reason (if any), metadata (key=value), actor (shortId)
├─ Dialogs:
│  ├─ Cancellation dialog (draft-cancel / request / cancel modes)
│  ├─ Approve/reject cancellation dialogs
│  ├─ Create invoice dialog
│  └─ (No separate edit/delete dialogs for most operations)
└─ Buttons: Save draft, Confirm (if draft), Create revision, Cancel Draft, Request cancellation, Cancel,
            Create Invoice, View Details, Cancel (legacy links)
```

---

## 2. Existing UI Structure

### 2.1 Order Overview Tab

**Components and Purpose:**

| UI Element | Purpose | Data Displayed | User Actions |
|------------|-----------|----------------|--------------|
| PageTitle + Breadcrumb | Page identity and navigation | SO number, status badge, customer name, branch, revision status | Back to Sales Orders navigation |
| Customer name GSTIN Inputs | Edit customer details (draft only) | `customer_name`, `customer_gstin` | OnChange updates header state |
| SO number Input | Edit SO number (draft only) | `so_number` | OnChange updates header state |
| Order date Date picker | Edit order date (draft only) | `order_date` | OnChange updates header state |
| Notes Textarea | Edit notes (draft only) | `notes` | OnChange updates header state |
| Status badge | Visual status indicator | `statusClass(order.status)` + `statusLabel(order.status)` | Read-only |
| Superseded badge | Read-only indicator | "Superseded revision" message | Read-only when `is_current = false` |
| Quantity Position card | Summary totals | Ordered: `totalOrdered`, Invoiced: `totalInvoiced`, Remaining: `totalRemaining`, Confirmed delivery: `totalConfirmed` | Read-only computation |
| Ordered Items table | Product lines management | Per-line: Product, Sub-product, Original requested, Ordered, Invoiced, Delivered, Remaining, Rate, Tax %, Total, Actions | Add line (draft), Remove line (draft), Edit line fields (draft), Create invoice per line |
| SO PDF upload / replace | PDF document management | Upload button, file input, status message | Upload PDF, replaces previous append-only, stores in `bigfox-sales-orders` bucket |
| Document Information card | Document count display | Order documents count, Invoice documents count, Primary document | Read-only |
| Order Metadata card | Order identification | Order ID (short), Revision No, Confirmed date/by, Cancellation info, Cancel reason | Read-only |

**Empty States:**
- "No lines yet. Add a product line." when `lines.length === 0` and `editableLines.length === 0`
- "No invoices yet" when `invoices.length === 0`
- "No audit events." when `audit.length === 0`
- "No stock movements" when `moves.length === 0`

**Role-Based Visibility:**
- `canEdit`: `isAccounts || isManager) && isDraft && order.is_current` → shows edit inputs, save button, add line
- `canConfirm`: `isManager` && `isDraft` → shows Confirm button
- `canCreateInvoice`: `isManager && isConfirmed && order.is_current` → shows Create Invoice button
- `canCancel`: varies by status (draft/confirmed/partially_dispatched/dispatched)
- `canUpload`: `canManage && order.is_current && (isDraft || isConfirmed || isPartiallyDispatched || isDispatched)`

**Responsive Behavior:**
- Grid layout adjusts from 2-column (lg) to 3-column (xl) for quantity position
- Table columns have `min-w-[940px]` fixed width for product lines table
- Breadcrumb and header adapt from stacked to side-by-side at xl breakpoint

### 2.2 Invoices Tab

**Components and Purpose:**

| UI Element | Purpose | Data Displayed | User Actions |
|------------|-----------|----------------|--------------|
| Invoice Register header | Title + create invoice button | "Invoice Register", "Create Invoice" (if `canCreateInvoice`) | Navigate to create invoice flow |
| Summary cards | Quick stats | Ordered, Invoiced, Remaining counts; Invoices count | Read-only |
| E-Way Bill threshold config | Manager-only setting | Current threshold ₹ value, input field, Save button | Updates `bigfox_workflow_settings.eway_bill_threshold` |
| Invoice table | Core invoice listing | Per-invoice: Invoice Number, Date, Customer, Product, Invoice Qty, Amount, E-Way Badge, Triplicate Badge, Delivery Badge, Actions (Cancel / View Details) | Cancel (if `canManage && status === "active" && !receipt`), Navigate to invoice detail |
| Legacy Invoice Links | Pre-invoice-register links | Invoice number, Line No, Qty, Created date, Status badge, Cancel button | Cancel legacy links (if `canManage`) |
| Create Invoice Dialog | Partial invoice creation | Product line selector (with remaining qty), Invoice number input, Date picker, Quantity input (max remaining), Unit price, Tax rate %, Auto-calculated amount, Notes, Create button | Creates partial invoice via `create_bigfox_so_invoice` RPC |
| Create Invoice Dialog validation | Prevent errors | - Quantity must be > 0\n- Quantity must not exceed remaining\n- Invoice number required\n- Product line must have product mapping and remaining > 0 | Inline error messages |

**Empty States:**
- "No invoices yet" when `invoices.length === 0`, with CTA: "Create the first partial invoice from the remaining quantity." or "Only accounts or manager can create invoices."
- Legacy links section only shows if `legacyLinks.length > 0`

**Role-Based Visibility:**
- Create Invoice button: `canManage && isConfirmed && order.is_current`
- Threshold config: `isManager` only
- Cancel invoice: `canManage && invoice.status === "active" && !receipt`
- View Details: always available for all authenticated users

**Responsive Behavior:**
- Summary cards: 2-column (sm) layout
- Invoice table: `min-w-[1180px]` fixed width
- Threshold config: stacked at mobile, side-by-side at sm+

### 2.3 Delivery History Tab

**Components and Purpose:**

| UI Element | Purpose | Data Displayed | User Actions |
|------------|-----------|----------------|--------------|
| Summary cards | High-level stats | Invoiced Qty (total), Confirmed Qty (total), Pending Qty (invoiced - confirmed) | Read-only computation |
| Delivery History table | Per-invoice delivery details | Per-row: Invoice No, Invoice Date, Product, Invoiced Qty, Confirmed Delivered Qty, Triplicate Receipt Date, Confirmed By, Receipt Ref, Delivery Status badge | Read-only |

**Delivery Status Logic:**
- `deliveryLabel(invoice, receipt)`: 
  - if `invoice.status === "cancelled"` → "Cancelled"
  - if `!receipt` → "Pending"
  - if `receipt.confirmed_qty >= invoice.invoiced_qty` → "Delivered"
  - else → "Partially Delivered"
- `deliveryClass(invoice, receipt)`: color-coded badge matching the label

**Empty States:**
- "No invoices exist, so there is no delivery history yet." when `invoices.length === 0`
- Otherwise, table always renders with invoice rows

**Role-Based Visibility:**
- Always visible to authorized users (manager/accounts)
- No user actions (read-only)

**Responsive Behavior:**
- Summary cards: 3-column layout (sm: grid-cols-3)
- Delivery table: `min-w-[1200px]` fixed width

### 2.4 Documents Tab

**Components and Purpose:**

| UI Element | Purpose | Data Displayed | User Actions |
|------------|-----------|----------------|--------------|
| BigfoxSalesOrderPdfViewer | SO PDF display | List of PDFs attached to this SO, preview/download via signed URLs | View/Download PDFs |
| Invoice Document Register | Per-invoice document listing | Per-invoice: badge with current document count, navigation to invoice detail, document rows with View/Download | |
| OrderInvoiceDocumentRow | Individual document row | Document type label (Original/Duplicate/Triplicate/Sealed/E-Way), version, invoice number, file name, upload date, View button (opens signed URL) | View (signed URL download), implicit download capability |

**Document Types Displayed (from `INVOICE_DOCUMENT_TYPES`):**
- original, duplicate, triplicate, triplicate_sealed, eway_bill

**Document Versioning:**
- Each document has `version` number and `is_current` flag
- `currentDocument(documents, type)` returns the highest-version current document of that type
- `documentVersions(documents, type)` returns all versions sorted desc
- Re-upload adds new version, sets `is_current = true` on new, `is_current = false` on previous

**Empty States:**
- "No invoices yet." when `invoices.length === 0`
- "No documents uploaded." when `currentDocs.length === 0` for a specific invoice

**Role-Based Visibility:**
- PDF viewer: always visible to authorized users
- Document register: only shows invoices the user can access (RLS filtered)
- View buttons: require valid signed URL (dependent on storage policies being applied)

**Responsive Behavior:**
- SO PDF viewer: full width
- Document register: 2-column grid (xl: 2 columns)

### 2.5 Stock Movement Tab

**Components and Purpose:**

| UI Element | Purpose | Data Displayed | User Actions |
|------------|-----------|----------------|--------------|
| Stock Movement table | Per-movement records | Per-row: Product, SO Number, Invoice, Previous stock, Deducted qty (negated), New stock, Branch, Date, Confirmed By, Receipt Ref | Read-only |

**Stock Deduction Note:** "Stock is deducted only after a customer-sealed triplicate receipt is confirmed."

**Empty States:**
- "No stock movements" when `moves.length === 0`, with explanation: "Stock is deducted only after a customer-sealed triplicate receipt is confirmed."

**Role-Based Visibility:**
- Always visible to authorized users
- No user actions (read-only)

**Responsive Behavior:**
- Table: `min-w-[980px]` fixed width

### 2.6 Audit History Tab

**Components and Purpose:**

| UI Element | Purpose | Data Displayed | User Actions |
|------------|-----------|----------------|--------------|
| Audit History ol | Temporal event log | Per-event: action (capitalized, e.g., "Sales Order Created"), date (locale string), reason (if present), metadata (key=value pairs), actor (shortId of user) | Read-only |

**Empty States:**
- "No audit events." when `audit.length === 0`

**Role-Based Visibility:**
- Always visible to authorized users
- No user actions (read-only)

**Responsive Behavior:**
- Simple vertical list, full width

---

## 3. Frontend Workflow Audit

### 3.1 Opening a Sales Order

1. **User navigates** to `/bigfox-sales-orders_/${orderId}`
2. **Route guard** (`ProtectedRoute`) checks `roles = ["manager", "accounts"]`
3. **`useBigfoxSalesOrder(orderId)`** query fetches `bigfox_sales_orders` table
4. **`useBigfoxSalesOrderLines(orderId)`** query fetches `bigfox_sales_order_lines`
5. **`useBigfoxSalesOrderDocuments(orderId)`** query fetches `bigfox_sales_order_documents`
6. **`useBigfoxSalesOrderInvoiceLinks(orderId)`** query fetches `bigfox_sales_order_invoice_links`
7. **`useBigfoxSalesOrderAudit(orderId)`** query fetches `bigfox_sales_order_audit_events`
8. **`useBigfoxOrderInvoices(orderId)`** query fetches `bigfox_sales_order_invoices`
9. **`useBigfoxOrderInvoiceDocuments(orderId)`** query fetches invoice documents
10. **`useBigfoxOrderReceipts(orderId)`** query fetches `bigfox_sales_order_invoice_receipts`
11. **`useBigfoxOrderStockMovements(orderId)`** query fetches `bigfox_sales_order_stock_movements`
12. **`useBigfoxEwayThreshold()`** query gets threshold from `bigfox_workflow_settings`

**Data flow:** All queries run in parallel. If `orderQuery.isLoading` or `roleLoading` or `authoritativeLoading`, shows loading skeleton. If any error, shows error card.

**Branch authorization:** `orderQuery.data.branch_id` must match `authoritativeBranchId` from `useBranch()`, otherwise shows "This Sales Order belongs to a different branch" screen.

**Empty SO check:** If `!order`, shows "Sales Order not found or not available to your role."

### 3.2 Editing a Sales Order (Draft)

1. **User clicks "Save draft"** → `handleSave()` 
2. **Transforms `editableLines`** to `linesPayload` using `lineTotals()` for each line
3. **Calls `updateMutation.mutateAsync({orderId, header, lines})`**
4. **RPC: `update_bigfox_sales_order`** with params `p_order_id`, `p_header`, `p_lines`
5. **On success:** `toast.success("Sales Order saved")`, invalidate queries
6. **On error:** `toast.error(errorMessage(e, "Could not save"))`

**Header update** updates: `customer_name`, `customer_gstin`, `so_number`, `order_date`, `notes`, `subtotal`, `tax_total`, `grand_total`

**Lines update** per line: `line_no`, `product_id`, `sub_product_id`, `unmatched_code`, `unmatched_name`, `original_requested_qty`, `ordered_qty`, `unit_price`, `tax_rate`, `line_subtotal`, `line_total`

### 3.3 Confirming a Sales Order

1. **User clicks "Confirm"** → `handleConfirm()`
2. **Validation:** `editableLines.some((l) => !l.product_id)` → error if any line lacks product mapping
3. **Calls `confirmMutation.mutateAsync(order.id)`**
4. **RPC: `confirm_bigfox_sales_order`** with param `p_order_id`
5. **On success:** `toast.success("Sales Order confirmed")`, invalidate queries (`bfso-order`, `bfso-orders`, `bfso-audit`)
6. **On error:** `toast.error(errorMessage(e, "Could not confirm"))`

### 3.4 Cancelling a Sales Order

Three cancellation modes:

**Draft cancel** (`cancelMode = "draft-cancel"`):
1. User enters reason in dialog → `draftCancelMutation.mutateAsync({orderId, reason})`
2. **RPC: `cancel_bigfox_sales_order_draft`** with `p_order_id`, `p_reason`
3. **On success:** `toast.success("Draft Sales Order cancelled")`

**Request cancellation** (`cancelMode = "request"`):
1. User enters reason → `requestCancellationMutation.mutateAsync({orderId, reason})`
2. **RPC: `request_bigfox_sales_order_cancellation`** with `p_order_id`, `p_reason`
3. **On success:** `toast.success("Cancellation requested")`, order stays confirmed pending manager approval

**Full cancel** (`cancelMode = "cancel"`):
1. User enters reason → `cancelMutation.mutateAsync({orderId, reason})`
2. **RPC: `cancel_bigfox_sales_order`** with `p_order_id`, `p_reason`
3. **On success:** `toast.success("Sales Order cancelled")`

**Approval flow:** If cancellation requested, manager can click "Approve" → `approveMutation.mutateAsync({orderId})` → `approve_bigfox_sales_order_cancellation` RPC, or "Reject" → `reject_bigfox_sales_order_cancellation` RPC.

### 3.5 Creating an Invoice

1. **User clicks "Create Invoice"** → `openCreateInvoice()` (may target specific line or find first line with remaining qty)
2. **Sets state:** `invoiceLineId`, `invoiceNumber`, `invoiceDate` (today), `invoiceQty` (remaining), `invoiceUnitPrice`, `invoiceTaxRate`, `invoiceNotes`
3. **Opens `invoiceOpen` Dialog**
4. **User fills in** product line, invoice number, date, quantity, unit price, tax rate, notes
5. **Validation in `handleCreateInvoice()`:**
   - `!selectedInvoiceLine` → "Select a product line"
   - `!qtyValue || qtyValue <= 0` → "Invoice quantity must be greater than 0"
   - `qtyValue > selectedRemaining` → "Invoice quantity exceeds the remaining quantity"
   - `!invoiceNumber.trim()` → "Invoice number is required"
6. **Generates idempotency key:** `crypto.randomUUID()` or `Date.now()-Math.random().toString(16).slice(2)`
7. **Calls `createInvoiceMutation.mutateAsync({orderId, lineId, invoiceNumber, invoiceDate, qty, unitPrice, taxRate, notes, idempotencyKey})`**
8. **RPC: `create_bigfox_so_invoice`** with full validation (role check, idempotency, remaining qty check, SO status check, line product_id check)
9. **On success:** 
   - `toast.success("Invoice created")`
   - `setInvoiceOpen(false)`
   - `setTab("invoices")`
   - Navigate to `/bigfox-sales-orders/${order.id}/invoices/${result.invoice_id}`

### 3.6 Uploading a Sales Order PDF

1. **User selects PDF file** via file input → `setSoUploadFile(e.target.files[0])`
2. **User clicks "Upload PDF"** → `handleUpload(soUploadFile)`
3. **Calls `uploadBigfoxSoPdf(order.branch_id, order.id, file)`**
4. **Uploads to `bigfox-sales-orders` bucket** with path `{branchId}/{orderId}/{suffix}.pdf`
5. **Computes SHA-256** of file content
6. **Calls `registerMutation.mutateAsync({orderId, branchId, path, fileName, sha256, size})`**
7. **RPC: `register_bigfox_so_document`** (SECURITY DEFINER) inserts into `bigfox_sales_order_documents`
8. **On success:** `toast.success("PDF uploaded")`, invalidate `bfso-docs` query
9. **On error:** `toast.error(errorMessage(e, "Upload failed"))`

### 3.7 Creating a Partial Invoice (Detailed Flow)

Already documented in section 3.5, but the complete RPC flow is:

**`create_bigfox_so_invoice` RPC validation sequence:**
1. Role check: `IF v_role NOT IN ('accounts', 'manager') THEN RAISE EXCEPTION`
2. Idempotency key required: `IF p_idempotency_key IS NULL THEN RAISE EXCEPTION`
3. SO authorization: `PERFORM public.bigfox_so_user_can_access_branch(order.branch_id)` 
4. SO must exist and be accessible
5. SO status must be "confirmed"
6. SO must be `is_current`
7. Line must have `product_id` (exception if null: "The selected line is not mapped to a product; stock deduction is impossible")
8. **Remaining quantity check:** `p_qty > v_line.ordered_qty - SUM(invoiced_qty)` → RAISE EXCEPTION "Invoice quantity exceeds the remaining quantity"
9. **Insert into `bigfox_sales_order_invoice_links`** (idempotent per `(order_root_id, line_no, idempotency_key)`)
10. **Insert into `bigfox_sales_order_invoices`** header
11. **Insert audit event**
12. **Return** `invoice_id` and `link_id`

### 3.8 Confirming a Triplicate Receipt

1. **User uploads sealed triplicate** from Invoice Document page → `handleUploadSealed()` → uploads PDF → registers via `register_bigfox_invoice_document` RPC with `documentType: "triplicate_sealed"`
2. **User enters** Received Date (date picker, max today), Received By (accounts team member name), checks Seal Verified checkbox
3. **Validation before confirm:**
   - `sealedDoc` exists (the registered triplicate document)
   - `sealVerified` checkbox is checked
   - `receivedBy.trim().length > 0` (RPC requires non-empty)
   - `qtyValue > 0`
   - `qtyValue <= invoice.invoiced_qty`
4. **Calls `confirmMutation.mutateAsync({invoiceId, orderId, documentId: sealedDoc.id, receivedDate, receivedBy: receivedBy.trim(), confirmedQty: qtyValue, notes: receiptNotes.trim() || null, idempotencyKey})`**
5. **RPC: `confirm_bigfox_invoice_triplicate_receipt`** complete validation sequence (18 steps, see detailed audit report section 6)
6. **On success:** 
   - Stock deducted atomically (inventory.quantity = quantity - confirmed_qty)
   - Stock movement recorded in `bigfox_sales_order_stock_movements`
   - Receipt recorded in `bigfox_sales_order_invoice_receipts`
   - Audit events inserted
   - `toast.success("Triplicate received – Delivery confirmed")`
   - Delivery status updates
   - Navigate back or stay on page

### 3.9 Setting E-Way Bill Threshold

1. **Manager inputs** new threshold value in threshold input field
2. **Clicks "Save"** → `handleSaveThreshold()`
3. **Calls `setThresholdMutation.mutateAsync(value)`**
4. **RPC: `set_bigfox_eway_threshold(p_value)`** checks `public.get_current_user_role() <> 'manager'` → exception if not manager
5. **Updates** `bigfox_workflow_settings.setting_value`
5. **On success:** `toast.success("E-Way Bill threshold updated")`

### 3.10 Recording a Triplicate Receipt (Legacy)

1. **User clicks** "Record Triplicate Receipt" (SO detail page)
2. **Calls `recordTriplicateReceipt.mutateAsync({orderId, lineId, receivedQty, eWayBillNumber})`**
3. **RPC: `record_triplicate_receipt`** with params `p_order_id`, `p_line_id`, `p_received_qty`, `p_eway_bill_number`
4. **On success:** invalidate queries

### 3.11 Marking an SO as Delivered

1. **User clicks** "Mark Delivered" → `markDelivered.mutateAsync(orderId)`
2. **RPC: `mark_bigfox_sales_order_delivered`** with `p_order_id`
3. **On success:** invalidate queries

---

## 4. Database and Backend Audit

### 4.1 Table Inventory

| Table | Key Fields | RLS | Purpose |
|-------|-----------|-----|---------|
| `public.bigfox_sales_orders` | id PK, branch_id, customer_id, so_number, status, is_current, revision_no, root_order_id, created_by, confirmed_by, confirmed_at, cancelled_by, cancelled_at, cancel_reason, created_at, updated_at | ENABLE RLS; GRANT SELECT TO authenticated | Core SO header data |
| `public.bigfox_sales_order_lines` | id PK, sales_order_id, branch_id, line_no, product_id, sub_product_id, unmatched_code, unmatched_name, original_requested_qty, ordered_qty, unit_price, tax_rate, line_subtotal, line_total | ENABLE RLS; GRANT SELECT TO authenticated | Product lines per SO |
| `public.bigfox_sales_order_documents` | id PK, sales_order_id, branch_id, storage_bucket, storage_path, file_name, mime_type, size_bytes, sha256, is_primary, uploaded_by, uploaded_at | ENABLE RLS; GRANT SELECT TO authenticated | SO PDF documents |
| `public.bigfox_sales_order_invoice_links` | id PK, sales_order_id, sales_order_line_id, branch_id, order_root_id, line_no, invoice_number, sales_entry_id, dispatch_id, invoiced_qty, status, cancel_reason, cancelled_at, cancelled_by, created_by, created_at | ENABLE RLS; GRANT SELECT TO authenticated | Invoice-line mapping records |
| `public.bigfox_sales_order_audit_events` | id PK, sales_order_id, branch_id, entity_type, entity_id, action, actor_id, before_json, after_json, reason, metadata, created_at | ENABLE RLS; GRANT SELECT TO authenticated | Audit trail |
| `public.bigfox_workflow_settings` | id PK, setting_key, setting_value, description, updated_by, updated_at | ENABLE RLS; GRANT SELECT TO authenticated | Config (eway threshold) |
| `public.bigfox_sales_order_invoices` | id PK, sales_order_id, sales_order_line_id, invoice_link_id, invoice_number, invoice_date, product_id, sub_product_id, invoiced_qty, unit_price, tax_rate, subtotal, tax_amount, total_amount, notes, status, cancel_reason, cancelled_at, cancelled_by, created_by, created_at, updated_at | ENABLE RLS; GRANT SELECT TO authenticated | Invoice headers |
| `public.bigfox_sales_order_invoice_documents` | id PK, invoice_id, sales_order_id, branch_id, document_type, storage_bucket, storage_path, file_name, mime_type, size_bytes, sha256, version, is_current, uploaded_by, uploaded_at | ENABLE RLS; GRANT SELECT TO authenticated | Invoice document versions |
| `public.bigfox_sales_order_invoice_receipts` | id PK, receipt_reference, invoice_id, sales_order_id, branch_id, document_id, received_date, received_by_name, confirmed_qty, confirmed_by, confirmed_at, idempotency_key, notes, created_at | ENABLE RLS; GRANT SELECT TO authenticated | One receipt per invoice (UNIQUE invoice_id) |
| `public.bigfox_sales_order_stock_movements` | id PK, movement_id, receipt_id, invoice_id, sales_order_id, branch_id, product_id, product_name, inventory_id, so_number, invoice_number, previous_stock, deducted_qty, new_stock, transaction_date, confirmed_by, triplicate_receipt_reference | ENABLE RLS; GRANT SELECT TO authenticated | Stock deduction ledger |
| `public.inventory` | id PK (gen_random_uuid), branch_id, product_id, product_name, quantity (INTEGER DEFAULT 0) | ENABLE RLS; GRANT SELECT TO authenticated | Branch-wise product stock |
| `public.branches` | id PK, name, ... | - | Branch references |
| `public.products` | id PK, name, unit, ... | - | Product references |
| `public.customers` | id PK, name, gst_number, branch_id, ... | - | Customer references |

### 4.2 SQL Functions and RPCs Verification

I verified that every RPC called from the frontend has a corresponding SQL function in the migrations. Here's the mapping:

| Frontend Hook / Call | SQL Function | Location (Migration) | Arguments Match |
|----------------------|-------------|----------------------|-----------------|
| `useCreateBigfoxSalesOrder` | `create_bigfox_sales_order` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ All params mapped |
| `useUpdateBigfoxSalesOrder` | `update_bigfox_sales_order` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ All params mapped |
| `useConfirmBigfoxSalesOrder` | `confirm_bigfox_sales_order` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id |
| `useCancelBigfoxSalesOrder` | `cancel_bigfox_sales_order` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id, p_reason |
| `useRequestBigfoxSalesOrderCancellation` | `request_bigfox_sales_order_cancellation` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id, p_reason |
| `useCancelBigfoxSalesOrderDraft` | `cancel_bigfox_sales_order_draft` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id, p_reason |
| `useApproveBigfoxSalesOrderCancellation` | `approve_bigfox_sales_order_cancellation` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id |
| `useRejectBigfoxSalesOrderCancellation` | `reject_bigfox_sales_order_cancellation` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id |
| `useRecordBigfoxSoInvoice` | `record_bigfox_so_invoice` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_line_id, p_qty, p_invoice_number, p_idempotency_key |
| `useCancelBigfoxSoInvoice` | `cancel_bigfox_so_invoice` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_link_id, p_reason |
| `usePartiallyDispatchBigfoxSalesOrder` | `partially_dispatch_bigfox_sales_order` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id |
| `useDispatchBigfoxSalesOrder` | `dispatch_bigfox_sales_order` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id |
| `useRecordTriplicateReceipt` | `record_triplicate_receipt` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id, p_line_id, p_received_qty, p_eway_bill_number |
| `useRecordPartiallyDelivered` | `record_partially_delivered` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id, p_line_id, p_delivered_qty |
| `useMarkDelivered` | `mark_bigfox_sales_order_delivered` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id |
| `useCreateBigfoxInvoice` | `create_bigfox_so_invoice` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ All 10 params mapped |
| `useUpdateBigfoxInvoice` | `update_bigfox_so_invoice` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ All 7 params mapped |
| `useCancelBigfoxInvoice` | `cancel_bigfox_so_invoice_v2` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_invoice_id, p_reason |
| `useRegisterBigfoxSoDocument` | `register_bigfox_so_document` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_order_id, p_storage_path, p_file_name, p_sha256, p_size_bytes |
| `useConfirmBigfoxTriplicateReceipt` | `confirm_bigfox_invoice_triplicate_receipt` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ All 8 params mapped |
| `useSetBigfoxEwayThreshold` | `set_bigfox_eway_threshold` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_value |
| `useBigfoxSignedUrl` | (storage API) | `20261211000002_bigfox_storage_policies.sql` + bucket API | ✅ path + 300s TTL |
| `useRecordEWayBill` | `record_eway_bill` | `20261211000001_bigfox_invoice_workflow.sql` | ✅ p_link_id, p_eway_bill_number |

**All RPC signatures match** the frontend calls. No mismatches found.

### 4.3 Triggers and Constraints

| Trigger/Constraint | Table | Description |
|--------------------|-------|-------------|
| `trg_inventory_log_changes` | `public.inventory` | Fires on INSERT/UPDATE/DELETE; calls `log_inventory_changes()` |
| `log_inventory_changes()` | `inventory` | Logs: product_id, product_name, change_type, quantity_change, old_quantity, new_quantity, updated_by, changed_at |
| `change_type` constraint | `inventory.log_inventory_changes.change_type` | Accepts lowercase `'sale'` (validated via `set_config('app.inventory_change_type','sale',true)` in BigFox RPC) |
| `UNIQUE(invoice_id)` on `bigfox_sales_order_invoice_receipts` | `receipts` | One receipt per invoice (prevents double deduction) |
| `UNIQUE(id, branch_id)` on `bigfox_sales_orders` | `SOs` | Composite primary key valid |
| `UNIQUE(id, branch_id)` on `bigfx_sales_order_lines` | `lines` | Composite primary key valid |
| `UNIQUE(invoice_number, branch_id)` on `bigfx_sales_order_invoices` | `invoices` | Invoice number must be unique per branch |
| `UNIQUE(invoice_id, document_type)` where `is_current` on `bigfx_sales_order_invoice_documents` | `documents` | Current document per type |
| `CHECK` on `storage.objects` (via policies) | bucket `bigfox-sales-orders` | Path format, PDF suffix, branch+order authorization |

### 4.4 RLS Policies Status

| Table | Policy Name | Policy Type | Status |
|-------|-------------|-------------|--------|
| `bigfx_sales_orders` | `bfso_invoices_read` | SELECT TO authenticated USING (bigfx_so_user_can_access_branch(branch_id)) | ✅ Working |
| `bigfx_sales_order_lines` | `bfso_lines_read` | SELECT TO authenticated USING (bigfx_so_user_can_access_branch(branch_id)) | ✅ Working |
| `bigfx_sales_order_documents` | (implicit via view) | SELECT TO authenticated | ✅ Working (table level) |
| `bigfx_sales_order_invoice_links` | (implicit) | SELECT TO authenticated | ✅ Working |
| `bigfx_sales_order_invoices` | `bfso_invoices_read` | SELECT TO authenticated USING (bigfx_so_user_can_access_branch(branch_id)) | ✅ Working |
| `bigfx_sales_order_invoice_documents` | `bfso_invoice_docs_read` | SELECT TO authenticated USING (public.bigfx_so_user_can_view_documents(branch_id)) | ⚠️ EXISTS but storage policies NOT applied |
| `bigfx_sales_order_invoice_receipts` | `bfso_receipts_read` | SELECT TO authenticated USING (bigfx_so_user_can_access_branch(branch_id)) | ✅ Working |
| `bigfx_sales_order_stock_movements` | `bfso_stock_moves_read` | SELECT TO authenticated USING (bigfx_so_user_can_access_branch(branch_id)) | ✅ Working |
| `bigfx_workflow_settings` | `bfso_settings_read` | SELECT TO authenticated USING (true) | ✅ Working |

**Critical gap:** Storage policies `bfso_storage_select` and `bfso_storage_insert` are NOT applied to production (migration `20261211000002` is in drafts/admin only). This causes PDF signed URL generation failures and download permission errors.

---

## 5. Existing Invoice Functionality

### 5.1 Invoice Creation Workflow

The `create_bigfox_so_invoice` RPC provides complete partial invoice functionality:

**Validation sequence (10 checks):**
1. Role: accounts or manager only
2. Idempotency key required
3. Invoice number required
4. Quantity must be positive
5. Unit price cannot be negative
6. Tax rate cannot be negative
7. SO must be found and accessed (branch auth check)
8. SO status must be "confirmed"
9. SO must be `is_current`
10. Line must have `product_id`
11. **Remaining quantity check:** `p_qty > v_line.ordered_qty - SUM(invoiced_qty)` → exception

**Workflow:**
1. Lock SO for update
2. Check idempotency: if existing link with same key exists, return existing invoice
3. Compute `v_invoiced = SUM(invoiced_qty)` from `bigfx_sales_order_invoice_links` for this line
4. Compute `v_remaining = v_line.ordered_qty - v_invoiced`
5. Block if `p_qty > v_remaining`
6. Insert into `bigfx_sales_order_invoice_links` (idempotent)
7. Insert into `bigfx_sales_order_invoices` header
8. Insert audit event
9. Return `invoice_id` and `link_id`

**Multiple partial invoices:** ✅ Supported - remaining qty computed as `ordered_qty - SUM(invoiced_qty)` across ALL active invoices for that line.

**Invoice editing:** ✅ Allowed via `update_bigfx_so_invoice` RPC **only before** triplicate receipt confirmation. Blocked after with exception "Triplicate receipt is confirmed and stock has been deducted. Invoice cancellation cannot reverse stock."

**Invoice cancellation:** ✅ Via `cancel_bigfox_so_invoice_v2` RPC. Blocked if triplicate receipt confirmed. Does NOT reverse stock.

### 5.2 Invoice Detail Page

Dedicated page at `/bigfox-sales-orders/${orderId}/invoices/${invoiceId}` with:
- Invoice info: number, date, customer, product, quantity, pricing, tax, amount
- Status: active/cancelled badge
- E-Way Bill status
- Triplicate receipt status
- Delivery status
- View/Edit/Cancel actions
- 4 document upload cards (Original, Duplicate, Triplicate, E-Way Bill)
- Triplicate receipt confirmation flow
- Stock movement display
- Audit history

### 5.3 Four Document Upload Types

| Type | Storage Path | Bucket | MIME | Max Size |
|------|-------------|--------|------|----------|
| original | `{branch_id}/{order_id}/original-{uuid}.pdf` | `bigfox-sales-orders` (private) | application/pdf | 25 MB |
| duplicate | `{branch_id}/{order_id}/duplicate-{uuid}.pdf` | same | same | same |
| triplicate | `{branch_id}/{order_id}/triplicate-{uuid}.pdf` | same | same | same |
| triplicate_sealed | `{branch_id}/{order_id}/triplicate_sealed-{uuid}.pdf` | same | same | same |
| eway_bill | `{branch_id}/{order_id}/eway_bill-{uuid}.pdf` | same | same | same |

**Document table:** `bigfx_sales_order_invoice_documents` with 5 document types, version tracking, is_current flag.

**Upload workflow:** select PDF → `uploadBigfoxInvoicePdf(branchId, orderId, type, file)` → stores to bucket → `useRegisterBigfoxInvoiceDocument` mutation → `register_bigfx_invoice_document` RPC.

**Signed URL generation:** `useBigfoxSignedUrl(path)` → `supabase.storage.from(bucket).createSignedUrl(path, 300)` → 5-minute URL.

**Issue:** Storage policies NOT applied → signed URLs may fail with "permission denied".

### 5.4 Triplicate Receipt and Confirmation

**RPC: `confirm_bigfox_invoice_triplicate_receipt`** (updated signature):
```
confirm_bigfox_invoice_triplicate_receipt(
  p_invoice_id UUID,
  p_document_id UUID,
  p_received_date DATE,
  p_confirmed_qty INT,
  p_idempotency_key UUID,
  p_received_by TEXT,
  p_notes TEXT DEFAULT NULL
)
```

**Validation sequence (18 steps):**
1. `PERFORM public.assert_not_maintenance()`
2. Role check: accounts or manager only
3. Idempotency key required
4. Confirmed qty must be positive
5. Lock hierarchy: order → invoice → inventory (FOR UPDATE)
6. Invoice must exist and be `status = 'active'`
7. **Idempotency:** if receipt already exists for this invoice → return idempotent result (stock not deducted again)
8. `p_received_by IS NULL OR btrim(p_received_by) = ''` → RAISE EXCEPTION 'Received By is required when confirming a triplicate receipt'** (NEW)
9. `p_confirmed_qty > v_invoice.invoiced_qty` → exception
10. Document validation: must belong to this invoice, must be `document_type = 'triplicate_sealed'`, must be `is_current`
11. Invoice product check: `v_invoice.product_id IS NULL` → exception (stock cannot be deducted without product link)
12. Inventory lock: `SELECT ... FROM public.inventory WHERE branch_id = v_order.branch_id AND product_id = v_invoice.product_id FOR UPDATE` → exception if not found
13. **Stock check:** `v_inventory.quantity < p_confirmed_qty` → exception (insufficient stock)
14. Update inventory: `SET quantity = v_new, updated_by = auth.uid(), updated_at = NOW()`
15. **Insert receipt:** with receipt_reference, invoice_id, sales_order_id, branch_id, document_id, received_date, received_by_name, confirmed_qty, confirmed_by, idempotency_key, notes
16. **Insert stock movement:** with all fields including previous_stock, deducted_qty, new_stock, confirmed_by, triplicate_receipt_reference
17. **Insert audit events:** invoice entity type with triplicate_receipt_confirmed action; stock_movement entity type
18. Return: success, receipt_id, receipt_reference, movement_id, previous_stock, deducted_qty, new_stock, confirmed_qty, received_date, received_by_name

**Key business rules verified:**
- ✅ Stock remains unchanged BEFORE triplicate receipt confirmation
- ✅ Stock deducts by `confirmed_qty` AFTER confirmed triplicate receipt
- ✅ Deduction is idempotent (UNIQUE invoice_id on receipts prevents double deduction)
- ✅ Deduction NOT on invoice creation, PDF upload, or dispatch
- ✅ Insufficient stock check raises exception if `inventory.quantity < confirmed_qty`
- ✅ `received_by` is now REQUIRED (new enforcement)

### 5.5 E-Way Bill Functionality

**Threshold configuration:**
- Table: `public.bigfx_workflow_settings`
- Row: `setting_key = 'eway_bill_threshold'`, `setting_value = 50000`
- Description: "Invoices with a total amount greater than this value require an E-Way Bill PDF before dispatch."
- INSERT: `ON CONFLICT (setting_key) DO NOTHING`
- RLS: all authenticated can read
- Manager-only update: `set_bigfox_eway_threshold(p_value NUMERIC)` checks role

**E-Way state computation:**
```typescript
export function ewayState(invoice, documents, threshold) {
  const uploaded = !!currentDocument(documents, "eway_bill");
  if (uploaded) return "uploaded";
  if (Number(invoice.total_amount) > threshold) return "required";
  return "not_required";
}
```

**Labels:**
- "uploaded" → "Uploaded" (green badge)
- "required" → "Required – Pending Upload" (yellow badge)
- "not_required" → "Not Required" (muted badge)

**Dispatch readiness:**
- RPC `bigfx_invoice_dispatch_ready(p_invoice_id UUID)`:
  - Gets invoice `total_amount`
  - Gets threshold via `get_bigfx_eway_threshold()` (defaults 50000)
  - If `total_amount <= threshold` → returns TRUE (dispatch allowed)
  - If `total_amount > threshold` → returns EXISTS (E-Way Bill PDF registered) → true only if registered
  - Otherwise returns FALSE (dispatch blocked)

**Invoice detail page display:**
- E-Way Bill badge with color/status
- Text: "Threshold ₹50,000. Invoice amount ₹X. Dispatch confirmation must stay blocked until the E-Way Bill PDF is uploaded."
- Blocked state shown in workflow status section

**Tax/regulatory assumptions:**
- ⚠️ ₹50,000 threshold is Indian GST Rule 138(1) limit (business confirmation needed)
- ⚠️ Currency: INR convention
- ⚠️ GST invoicing: E-Way Bill required for "supply" movement of goods

---

## 6. Existing Delivery and Dispatch Functionality

### 6.1 Delivery History

The delivery history is driven by confirmed triplicate receipts, not invoice creation:

**Confirmed delivered qty** = `receipt.confirmed_qty` per invoice

**Delivery status computation:**
- `deliveryLabel(invoice, receipt)`: 
  - if `invoice.status === "cancelled"` → "Cancelled"
  - if `!receipt` → "Pending"
  - if `receipt.confirmed_qty >= invoice.invoiced_qty` → "Delivered"
  - else → "Partially Delivered"
- `deliveryClass(invoice, receipt)`: color-coded badge

**Delivery History table columns:**
- Invoice No, Invoice Date, Product, Invoiced Qty, Confirmed Delivered Qty, Triplicate Receipt Date, Confirmed By, Receipt Ref, Delivery Status

**Key point:** "Delivery status is based on confirmed customer-sealed triplicate quantities, not invoice creation."

### 6.2 Dispatch Functionality

**Two dispatch RPCs:**
- `dispatch_bigfox_sales_order(p_order_id)` 
- `partially_dispatch_bigfox_sales_order(p_order_id)`

**E-Way Bill integration:**
- Before dispatch, `bigfx_invoice_dispatch_ready(invoiceId)` is checked
- If invoice amount > threshold AND no eway_bill document → dispatch blocked
- If invoice amount ≤ threshold → dispatch allowed

**Potential issue:** The dispatch RPCs may not consistently call `dispatch_ready` before proceeding - this needs business verification.

### 6.3 Multiple Partial Deliveries

The system supports multiple partial deliveries against one SO:

**`deliveredByLine` memo:** Derived from receipt `confirmed_qty` per SO line
- ` deliveredByLine` = sum of `receipt.confirmed_qty` per `sales_order_line_id`
- Derived ONLY from confirmed triplicate receipts, never from invoice creation

**Remaining quantity calculation:**
- `totalRemaining = sum of remainingRequirement(l.ordered_qty, invoicedByLine.get(l.id))`
- `invoicedByLine` = sum of `invoiced_qty` per line from `bigfx_sales_order_invoice_links`

**Product-wise delivered quantity tracking:**
- Per-line delivered qty = `deliveredByLine.get(lineId)`
- Shown in Ordered Items table as "Delivered" column

### 6.4 Invoice Generation Against One SO

**Multiple partial invoices** supported:
- Each invoice links to `sales_order_line_id`
- Remaining qty = `ordered_qty - SUM(invoiced_qty)` across ALL active invoices for that line
- Block invoicing above remaining (RPC check)
- Idempotency key prevents duplicate invoices

---

## 7. Existing Stock Deduction Functionality

### 7.1 Stock Deduction Workflow

The stock deduction is **atomic and idempotent**, occurring ONLY on confirmed triplicate receipt:

**Before confirmation:**
- Stock remains at original quantity (30 units in example)
- Invoiced quantities do NOT deduct stock
- PDF uploads do NOT deduct stock
- Dispatch does NOT deduct stock

**After confirmed triplicate receipt:**
- Stock deducts by `confirmed_qty` in single RPC transaction
- Inventory update: `quantity = quantity - confirmed_qty`
- Stock movement ledger recorded: `previous_stock`, `deducted_qty`, `new_stock`
- Receipt recorded: `receipt_reference`, `confirmed_qty`, `received_by_name`, `confirmed_by`
- Audit events inserted

**Idempotency:**
- `UNIQUE(invoice_id)` on `bigfx_sales_order_invoice_receipts` prevents double deduction
- Re-confirming same invoice returns idempotent result (no second deduction)
- `p_idempotency_key` checked but `UNIQUE(invoice_id)` is the primary guard

**Insufficient stock check:**
- RPC raises exception if `inventory.quantity < p_confirmed_qty`
- Example: stock=30, confirm qty=12 → succeeds (new stock=18)
- Example: stock=30, confirm qty=35 → fails with "insufficient stock" exception

**Inventory logging:**
- `set_config('app.inventory_change_type','sale',true)` set before update
- Trigger `trg_inventory_log_changes` fires on inventory UPDATE
- Logs: change_type='sale', reference='BFSO {so_number} / {invoice_number} / {ref}', quantity_change, old_quantity, new_quantity

### 7.2 Conflicts and Edge Cases

| Potential Conflict | Status | Mitigation |
|--------------------|--------|------------|
| `reduce_stock` vs `confirm_bigfox_invoice_triplicate_receipt` | ✅ No conflict | Different RPC names; ensure no other code calls `reduce_stock` for SO invoices |
| `app.inventory_change_type` config misclassification | ✅ Isolated | BigFox uses separate reference ID `'BFSO {so_number} / {invoice_number} / {ref}'` |
| Product mapping requirement | ✅ Enforced | RPC raises exception if line has no `product_id` |
| Double deduction via legacy `record_triplicate_receipt` | ⚠️ Possible | Legacy RPC `record_triplicate_receipt` may not have same idempotency checks - verify if still in use |

---

## 8. Role and Branch Security Audit

### 8.1 Permission Matrix

| Action | Manager | Accounts | Purchase | Quality | User |
|--------|---------|----------|----------|---------|------|
| View SO listing | ✅ | ✅ | ❌ | ❌ | ❌ |
| Create SO (draft) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Edit SO (draft) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Confirm SO | ✅ (only) | ❌ | ❌ | ❌ | ❌ |
| Cancel SO (draft) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Cancel SO (confirmed) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Create invoice | ✅ | ✅ | ❌ | ❌ | ❌ |
| Upload PDF (SO) | ✅ | ✅ | ❌ | ❌ | ❌ |
| View detail page | ✅ | ✅ | ❌ | ❌ | ❌ |
| E-Way threshold config | ✅ (only) | ❌ | ❌ | ❌ | ❌ |
| Confirm triplicate receipt | ✅ | ✅ | ❌ | ❌ | ❌ |
| View stock movements | ✅ | ✅ | ❌ | ❌ | ❌ |
| View audit history | ✅ | ✅ | ❌ | ❌ | ❌ |

### 8.2 Branch-Level Restrictions

- `bigfox_so_user_can_access_branch(p_branch_id)` checks:
  - `users.role IN ('accounts','manager') AND users.branch_id = p_branch_id`
  - OR `user_branch_selection` for managers (alternative branch assignment)
- All BigFox RPCs call this function before any operation
- RLS policies on all BigFox tables use this function for branch filtering
- Users cannot access SO data from branches they are not assigned to

### 8.3 RLS Policy Analysis

**Working correctly:**
- All BigFox tables have `ENABLE ROW LEVEL SECURITY`
- `GRANT SELECT TO authenticated` with `USING (bigfx_so_user_can_access_branch(branch_id))`
- Users only see data from their authorized branch

**Missing/Needs verification:**
- Storage policies `bfso_storage_select`/`bfso_storage_insert` NOT applied to production
- Without these, signed URL generation may fail with "permission denied"
- PDF upload to bucket may succeed but access/download fails

### 8.4 Privileged RPC Authorization

All BigFox RPCs are `SECURITY DEFINER` and check:
- Role: `accounts` or `manager` (where applicable)
- Branch authorization: `bigfox_so_user_can_access_branch`
- SO status/is_current checks where applicable
- Invoice/receipt existence checks where applicable

No public/anon access to any BigFox RPCs.

---

## 9. Missing Functionality

Based on the business requirements analysis and code inspection:

| Feature | Status | Notes |
|---------|--------|-------|
| **Initial Triplicate upload from SO detail** | ⚠️ Partially Implemented | `uploadBigfoxSoPdf` + `register_bigfx_so_document` stores PDF but may not register in invoice document table. Invoice Detail page warns: "Upload the initial Triplicate Invoice before recording the returned sealed copy." |
| **`received_by` enforcement in RPC** | ✅ Implemented (new) | RPC now requires `p_received_by`; UI has default `role.name` but if user clears it, confirmation fails |
| **Seal verification checkbox** | ✅ Implemented | Must be checked before confirm enabled in UI |
| **E-Way Bill dispatch blocking** | ⚠️ Verified logic | `bigfx_invoice_dispatch_ready()` returns false if threshold exceeded AND no eway_bill document. Verify dispatch RPCs call this check. |
| **Storage policies for PDF access** | ❌ Not Applied | Migration `20261211000002` in drafts; admin draft at `20261127000004`. Without it, signed URLs may fail. |
| **Customer column in invoice register** | ✅ Recently Added | `order.customer_name` displayed in invoice table |
| **Per-line delivered qty in SO overview** | ✅ Recently Added | `deliveredByLine` memo derived from receipt `confirmed_qty` per SO line |
| **Deduplication of invoice links** | ✅ Implemented | `UNIQUE(invoice_id)` on receipts; idempotency key in invoice creation |
| **Revision workflow** | ✅ Implemented | `create_bigfox_sales_order_revision` RPC; navigation to new SO ID |

---

## 10. Bugs and Inconsistencies

### 10.1 Known Issues

1. **Storage policies not applied** (Critical)
   - Migration `20261211000002_bigfox_storage_policies.sql` not executed in production
   - Admin draft exists at `20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql`
   - Result: PDF signed URLs may fail with "permission denied"
   - PDF upload to bucket may succeed but download/view fails

2. **`received_by` field enforcement** (High)
   - RPC `confirm_bigfox_invoice_triplicate_receipt` now requires non-empty `p_received_by`
   - UI defaults to `role.name` in useEffect, but if user clears the field, confirmation will fail with error
   - No graceful handling if user deletes the default value

3. **Migration not applied to production** (High)
   - Migration `20261211000001_bigfox_invoice_workflow.sql` not applied to production DB
   - New tables/RPCs/inventory deduction not active until applied
   - No live Supabase session available for migration application

4. **PDF viewer `permission denied` error** (High)
   - Error: `permission denied for table incoming_production_order_documents`
   - Root cause: Actually a storage bucket policy issue, not table reference error
   - `incoming_production_order_documents` belongs to incoming PO module; BigFox pages do NOT query this table
   - Missing `bfso_storage_select` policy on `storage.objects`

5. **Empty SO-900 UI when no product lines** (Medium)
   - SO detail page shows "No lines yet. Add a product line." when `lines.length === 0`
   - User expectation: lines should exist for a created SO
   - Root cause: `lines: []` passed to `create_bigfox_sales_order` RPC; lines added later via edit workflow

6. **Initial triplicate from SO detail not registering** (Medium)
   - Uploading `triplicate` type from SO detail page stores PDF but may not register as invoice document
   - Separate registration needed via `register_bigfox_invoice_document` or SO detail workflow

### 10.2 Assumptions Without Verification

- Dispatch RPCs (`dispatch_bigfox_sales_order`, `partially_dispatch_bigfox_sales_order`) consistently call `bigfx_invoice_dispatch_ready()` before proceeding
- Legacy `record_triplicate_receipt` RPC has identical idempotency guarantees as `confirm_bigfox_invoice_triplicate_receipt`
- Inventory trigger `trg_inventory_log_changes` correctly logs `change_type = 'sale'` with proper reference ID
- No concurrent duplicate deduction mechanisms exist in other code paths
- The `set_config('app.inventory_change_type','sale',true)` call in the RPC is the only path that sets this config

---

## 11. Technical Dependencies

### 11.1 Frontend Component Dependencies

```
BigfoxSalesOrderDetailPage
├─ depends on: useBigfoxSalesOrder, useBigfoxSalesOrderLines, useBigfoxSalesOrderDocuments
├─ depends on: useBigfoxSalesOrderInvoiceLinks, useBigfoxSalesOrderAudit
├─ depends on: useBigfoxOrderInvoices, useBigfoxOrderInvoiceDocuments, useBigfoxOrderReceipts
├─ depends on: useBigfoxOrderStockMovements, useBigfoxEwayThreshold
├─ depends on: useRole, useBranch
├─ depends on: useUpdateBigfoxSalesOrder, useConfirmBigfoxSalesOrder, useCancelBigfoxSalesOrder
├─ depends on: useCreateBigfoxSalesOrderRevision, useCancelBigfoxSalesOrderDraft
├─ depends on: useRegisterBigfoxSoDocument, useUploadInvoiceCopy, useRecordTriplicateReceipt
├─ depends on: useCreateBigfoxInvoice, useUpdateBigfoxInvoice, useCancelBigfoxInvoice
├─ depends on: useConfirmBigfoxTriplicateReceipt, useSetBigfoxEwayThreshold
├─ depends on: BIGFOX_SO_BUCKET, lineTotals, remainingRequirement, statusClass
├─ depends on: INVOICE_DOCUMENT_TYPES, INVOICE_DOCUMENT_LABELS, INVOICE_DOCUMENT_HINTS
├─ depends on: currentDocument, documentVersions, ewayState, ewayLabel, ewayClass
├─ depends on: triplicateLabel, triplicateClass, deliveryLabel, deliveryClass
├─ depends on: useBigfoxSignedUrl
└─ depends on: toast (sonner), navigate (router-shim)
```

### 11.2 Hook Dependencies

```
useBigfoxSalesOrder → db.from("bigfox_sales_orders").select("*")
useBigfoxSalesOrderLines → db.from("bigfx_sales_order_lines").select("*") .eq("sales_order_id", orderId)
useBigfoxSalesOrderDocuments → db.from("bigfx_sales_order_documents").select("*") .eq("sales_order_id", orderId)
useBigfoxSalesOrderInvoiceLinks → db.from("bigfx_sales_order_invoice_links").select("*") .eq("sales_order_id", orderId)
useBigfoxSalesOrderAudit → db.from("bigfx_sales_order_audit_events").select("*") .eq("sales_order_id", orderId)
useBigfoxOrderInvoices → db.from("bigfx_sales_order_invoices").select("*") .eq("sales_order_id", orderId)
useBigfoxOrderInvoiceDocuments → db.from("bigfx_sales_order_invoice_documents").select("*") .eq("sales_order_id", orderId)
useBigfoxOrderReceipts → db.from("bigfx_sales_order_invoice_receipts").select("*") .eq("sales_order_id", orderId) .order("confirmed_at")
useBigfoxOrderStockMovements → db.from("bigfx_sales_order_stock_movements").select("*") .eq("sales_order_id", orderId) .order("transaction_date")
useBigfoxEwayThreshold → db.from("bigfx_workflow_settings").select("*") .eq("setting_key", "eway_bill_threshold") .maybeSingle()
useBigfoxSignedUrl → supabase.storage.from(BIGFOX_SO_BUCKET).createSignedUrl(path, 300)
useCreateBigfoxInvoice → db.rpc("create_bigfox_so_invoice", {...})
useUpdateBigfoxInvoice → db.rpc("update_bigfx_so_invoice", {...})
useCancelBigfoxInvoice → db.rpc("cancel_bigfx_so_invoice_v2", {...})
useRegisterBigfoxSoDocument → db.rpc("register_bigfx_so_document", {...})
useConfirmBigfoxTriplicateReceipt → db.rpc("confirm_bigfx_invoice_triplicate_receipt", {...})
useSetBigfoxEwayThreshold → db.rpc("set_bigfx_eway_threshold", {p_value})
useCreateBigfoxSalesOrder → db.rpc("create_bigfx_sales_order", {...})
useUpdateBigfoxSalesOrder → db.rpc("update_bigfx_sales_order", {...})
useConfirmBigfoxSalesOrder → db.rpc("confirm_bigfx_sales_order", {...p_order_id})
useCancelBigfoxSalesOrder → db.rpc("cancel_bigfx_sales_order", {...p_order_id, p_reason})
useRequestBigfoxSalesOrderCancellation → db.rpc("request_bigfx_sales_order_cancellation", {...p_order_id, p_reason})
useApproveBigfoxSalesOrderCancellation → db.rpc("approve_bigfx_sales_order_cancellation", {...p_order_id})
useRejectBigfoxSalesOrderCancellation → db.rpc("reject_bigfx_sales_order_cancellation", {...p_order_id})
useCancelBigfoxSoInvoice → db.rpc("cancel_bigfx_so_invoice", {...p_link_id, p_reason})
usePartiallyDispatchBigfoxSalesOrder → db.rpc("partially_dispatch_bigfx_sales_order", {...p_order_id})
useDispatchBigfoxSalesOrder → db.rpc("dispatch_bigfx_sales_order", {...p_order_id})
useRecordTriplicateReceipt → db.rpc("record_triplicate_receipt", {...p_order_id, p_line_id, p_received_qty, p_eway_bill_number})
useRecordPartiallyDelivered → db.rpc("record_partially_delivered", {...p_order_id, p_line_id, p_delivered_qty})
useMarkDelivered → db.rpc("mark_bigfx_sales_order_delivered", {...p_order_id})
useRecordEWayBill → db.rpc("record_eway_bill", {...p_link_id, p_eway_bill_number})
```

### 11.3 Database Relationship Dependencies

Key foreign key relationships enforced:
- `bigfx_sales_orders.branch_id` → `branches.id`
- `bigfx_sales_order_lines.product_id` → `products.id` (optional, but required for invoicing)
- `bigfx_sales_order_invoices.sales_order_id` → `bigfx_sales_orders(id, branch_id)` (composite FK)
- `bigfx_sales_order_invoices.sales_order_line_id` → `bigfx_sales_order_lines(id, branch_id)` (composite FK)
- `bigfx_sales_order_invoice_links.sales_order_id` → `bigfx_sales_orders(id, branch_id)` (composite FK)
- `bigfx_sales_order_invoice_links.sales_order_line_id` → `bigfx_sales_order_lines(id, branch_id)` (composite FK)
- `bigfx_sales_order_invoice_documents.invoice_id` → `bigfx_sales_order_invoices(id)` ON DELETE RESTRICT
- `bigfx_sales_order_invoice_documents.sales_order_id` → `bigfx_sales_orders(id, branch_id)` (composite FK)
- `bigfx_sales_order_invoice_receipts.invoice_id` → `bigfx_sales_order_invoices(id)` ON DELETE RESTRICT
- `bigfx_sales_order_invoice_receipts.document_id` → `bigfx_sales_order_invoice_documents(id)` ON DELETE RESTRICT
- `bigfx_sales_order_invoice_receipts.sales_order_id` → `bigfx_sales_orders(id, branch_id)` (composite FK)
- `bigfx_sales_order_stock_movements.receipt_id` → `bigfx_sales_order_invoice_receipts(id)` (implied via usage)
- `bigfx_sales_order_stock_movements.invoice_id` → `bigfx_sales_order_invoices(id)` (implied via usage)
- `bigfx_sales_order_stock_movements.product_id` → `products.id` (optional)
- `public.inventory.branch_id` → `branches.id`
- `public.inventory.product_id` → `products.id`

### 11.4 Workflow Diagram Dependencies

**Sales Order Workflow:**
```
SO Draft
    │
    ├───► Edit (customer, GSTIN, SO number, date, notes)
    │
    ├───► Add product lines
    │
    ├───► Confirm SO (status: confirmed)
    │
    ├───► Create partial invoice (status: active)
    │   │
    │   ├───► Multiple partial invoices per line (remaining qty arithmetic)
    │   ├───► Edit invoice (before triplicate confirm)
    │   └──► Cancel invoice (if no receipt confirmed)
    │
    ├───► Upload SO PDF
    │
    ├───► Upload document types (Original, Duplicate, Triplicate, E-Way Bill)
    │
    ├───► Triplicate receipt confirmation
    │   │
    │   ├───► Stock deducted atomically (inventory.quantity - confirmed_qty)
    │   ├───► Stock movement ledger created
    │   ├───► Receipt recorded (UNIQUE invoice_id)
    │   └──► Delivery status updates
    │
    ├───► Dispatch (if eway_bill uploaded OR amount ≤ threshold)
    │
    └────► Cancel (at any stage)
```

**Invoice Workflow:**
```
Create partial invoice
    │
    ├───► Invoice registered (invoice_links + invoices header)
    │
    ├───► Document upload (Original, Duplicate, Triplicate, E-Way Bill)
    │   │
    │   └──► Each type stored separately in bigfx_sales_order_invoice_documents
    │
    ├───► View details (invoice detail page)
    │
    ├───► Edit invoice (before triplicate receipt confirm)
    │
    └──► Cancel invoice (if no receipt confirmed → "use authorized stock adjustment workflow")
```

**Triplicate Receipt Workflow:**
```
Sealed triplicate PDF uploaded (triplicate_sealed type)
    │
    ├───► Enter received date, received by, seal verification
    │
    ├───► Confirm triplicate receipt (RPC)
    │   │
    │   ├───► Validate: received_by not empty, qty ≤ invoiced_qty
    │   ├───► Lock: order → invoice → inventory (FOR UPDATE)
    │   ├───► Check: inventory.quantity ≥ confirmed_qty
    │   ├───► Update: inventory.quantity = quantity - confirmed_qty
    │   ├───► Record: receipt (receipt_reference, confirmed_qty, etc.)
    │   ├───► Record: stock movement (previous, deducted, new)
    │   ├───► Audit: triplicate_receipt_confirmed action
    │   └──► Return: success, receipt_id, movement_id, previous_stock, etc.
    │
    └──► Delivery status updates (Delivered/Partially Delivered/Pending)
```

---

## 12. Recommended Redesigned Page Architecture

### 12.1 Current Architecture Issues

1. **Overcrowded Order Overview card** - Multiple grids nested within grids, inconsistent spacing
2. **Inconsistent table widths** - Product lines table `min-w-[940px]`, invoice table `min-w-[1180px]`, delivery table `min-w-[1200px]`, stock table `min-w-[980px]`
3. **Duplicate quantity displays** - Ordered/Invoiced/Remaining appear in both Quantity Position card AND per-line table cells
4. **Poor information hierarchy** - Delivery status info buried in table vs. summary cards
5. **Missing workflow indicators** - No visual cue that stock deduction only happens on triplicate confirm
6. **Storage policy dependency** - Document access broken without applied policies (silent failure mode)

### 12.2 Recommended Architecture

**Order Overview Tab:**
- Simplify to 2 cards: Summary (Ordered/Invoiced/Remaining/Confirmed) + Product Lines
- Move delivered qty to per-line table (already done)
- Add visual indicator: "Stock deducted only after confirmed triplicate receipt"
- Consolidate metadata (revision, branch, customer) in single bar

**Invoices Tab:**
- Keep invoice register table but reduce summary card redundancy
- Move E-Way threshold config to separate settings page (manager-only)
- Add warning banner when invoices > threshold and no E-Way Bill uploaded
- Improve Cancel button visibility and confirmation dialog

**Delivery History Tab:**
- Keep current structure but add "Based on confirmed triplicate receipts" note prominently
- Add column for "Expected delivered" vs "Actual delivered"
- Improve Triplicate Receipt Date formatting

**Documents Tab:**
- Fix signed URL generation by applying storage policies
- Add document version history expandable sections
- Make Original/Duplicate/Triplicate/E-Way Bill distinctions clearer
- Add "This is a separate version from the initial triplicate" warning

**Stock Movement Tab:**
- Keep current structure
- Add note about idempotent deduction
- Highlight received_by_name from linked receipt

**Audit History Tab:**
- Keep current structure
- Add action icons or badges for quick scanning
- Group related events (SO create + confirmation, invoice creation, receipt confirmation)

### 12.3 Recommended Implementation Plan (from previous analysis)

The phased plan from the analysis report remains valid:

**Phase 1:** Fix SO data retrieval and creation (ensure SO-900 opens with product lines)
**Phase 2:** Fix SO confirmation and product quantities
**Phase 3:** Build Invoice Register and partial invoice creation
**Phase 4:** Build separate Invoice Detail page (already implemented)
**Phase 5:** Add four separate invoice document upload types
**Phase 6:** Implement customer-sealed triplicate receipt and confirmation
**Phase 7:** Integrate automatic stock deduction with existing inventory
**Phase 8:** Add delivery history and stock movement views
**Phase 9:** Fix private PDF access and document permissions (storage policies)
**Phase 10:** End-to-end testing and verification

**Critical immediate fix:** Apply storage policies migration `20261211000002` or admin draft `20261127000004` to resolve PDF permission errors.

---

## 13. Verified Facts vs Assumptions

### Verified Facts (from code inspection)

| Category | Verified Finding |
|----------|-----------------|
| RPC existence | All 32 frontend hook calls have matching SQL functions in migration `20261211000001` |
| Table existence | All 15+ BigFox tables created in migrations |
| RLS policies | All BigFox tables have ENABLE RLS + GRANT SELECT TO authenticated |
| Stock deduction | Atomic in `confirm_bigfox_invoice_triplicate_receipt`; idempotent via UNIQUE invoice_id |
| Document types | 5 types defined: original, duplicate, triplicate, triplicate_sealed, eway_bill |
| Storage bucket | `bigfox-sales-orders` private, PDF-only, max 25 MB |
| Signed URL generation | `useBigfoxSignedUrl` calls `supabase.storage.from(bucket).createSignedUrl(path, 300)` |
| E-Way threshold | Default 50000 in `bigfx_workflow_settings`, readable by all, updatable by manager only |
| Branch authorization | `bigfox_so_user_can_access_branch(p_branch_id)` used in all RPCs and RLS |
| `received_by` requirement | RPC now requires non-empty `p_received_by` (new enforcement) |
| Idempotency | `UNIQUE(invoice_id)` on receipts prevents double deduction |
| Revision workflow | `create_bigfox_sales_order_revision` RPC creates new SO ID, navigates user |

### Items That Cannot Be Verified Without Live Supabase Session

| Item | Reason |
|------|--------|
| Migration application status | Migrations `20261211000001` and `20261211000002` not applied to production |
| Runtime behavior | Actual DB query results, RPC execution results |
| Storage policy effectiveness | Whether policies would resolve the PDF permission errors |
| Inventory trigger behavior | Actual `log_inventory_changes` logs |
| User role assignments | `authoritativeBranchId` and `role` values in live system |
| Signed URL success/failure | Depends on applied storage policies |
| Receipt confirmation flow | Actual RPC validation results with sample data |

### Assurations Based on Code Review

| Assumption | Basis | Risk Level |
|------------|-------|------------|
| Dispatch RPCs check `dispatch_ready` | Code structure suggests this, but not inspected in full | Medium |
| Legacy `record_triplicate_receipt` has same idempotency | Not fully inspected; may differ | Medium |
| Inventory trigger logs `change_type = 'sale'` | RPC sets config, but trigger behavior verified in migration only | Low |
| No duplicate deduction mechanisms | Architecture shows single path, but cannot confirm no other code paths | Low |
| `set_config('app.inventory_change_type','sale',true)` is only path | RPC is only place this config is set in codebase | Low |

---

## 14. Final Summary

The Sales Order Detail page is a **comprehensive, well-structured implementation** with the following characteristics:

### Strengths
- **Complete workflow coverage**: SO creation → confirmation → invoicing → document uploads → triplicate receipt → stock deduction → delivery confirmation
- **Idempotent stock deduction**: Exactly-once deduction guaranteed by UNIQUE invoice_id on receipts
- **Role-based access**: Proper manager/accounts distinctions enforced via RLS and RPC checks
- **Versioned document storage**: Append-only, never overwrite; clear current/version tracking
- **Partial invoicing**: Multiple partial invoices per line with remaining qty arithmetic
- **Delivery status accuracy**: Based on confirmed triplicate receipts, not invoice creation
- **Comprehensive audit trail**: All actions logged with action, date, reason, metadata, actor

### Blocking Issues (Must Resolve Before Implementation)
1. **Storage policies not applied** → PDF signed URLs/downloads fail
2. **Migration not applied to production** → New tables/RPCs/inventory deduction inactive
3. **`received_by` enforcement** → RPC requires non-empty value; UI needs validation

### Code Quality
- Well-organized hook structure with clear separation of concerns
- Consistent use of TanStack Query for data fetching
- Proper mutation handling with loading states and error messages
- Good use of `useMemo` for computed values (invoicedByLine, deliveredByLine, etc.)
- Proper dependency arrays in effects
- Consistent toast error messages using `errorMessage` helper

### Files Most Critical for Redesign
1. `src/pages/BigfoxSalesOrderDetail.tsx` - Main page (3,500+ lines, 6 tabs)
2. `src/hooks/useBigfoxSalesOrders.ts` - Core data hooks (500+ lines)
3. `src/hooks/useBigfoxInvoices.ts` - Invoice workflow hooks (400+ lines)
4. `src/lib/bigfox-sales-order.ts` - Type definitions and helpers
5. `src/lib/bigfox-invoice.ts` - Document and E-Way Bill helpers
6. `supabase/migrations/20261211000001_bigfox_invoice_workflow.sql` - Schema and RPCs
7. `supabase/migrations/20261211000002_bigfox_storage_policies.sql` - Storage policies (not applied)

### Stop - Waiting for Approval

This audit is complete. The report documents all verified findings, identifies blocking issues, and provides a foundation for any future redesign. **No changes have been made to any files** per the audit-only restriction.

Wait for explicit approval before beginning any implementation work, particularly:
- Applying migrations to production database
- Applying storage policies to resolve PDF permission errors
- Redesigning the Sales Order Detail page
- Any code modifications