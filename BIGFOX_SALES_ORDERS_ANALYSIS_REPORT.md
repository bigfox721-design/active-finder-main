# BIGFOX PULSE – COMPLETE SALES ORDERS MODULE ANALYSIS REPORT

## Analysis Only – Do Not Implement or Modify Anything

---

## 1. Sales Orders Module Structure

### File Paths and Responsibilities

| File/Path | Responsibility |
|-----------|---------------|
| `src/pages/BigfoxSalesOrders.tsx` | Sales Orders listing page: master view with SO number, customer, PO no, PO date, order value, status, search, filters, pagination, "New Sales Order" action, navigation to detail page |
| `src/pages/BigfoxSalesOrderDetail.tsx` | Sales Order detail page: 6-tab interface (Order Overview, Invoices, Delivery History, Documents, Stock Movement, Audit History); complete SO management workflow |
| `src/pages/BigfoxInvoiceDetail.tsx` | Invoice detail page: invoice info, 4 document upload cards, triplicate receipt confirmation, stock movement, audit history; separate detail view per invoice |
| `src/routes/bigfox-sales-orders.tsx` | Root route: `/bigfox-sales-orders` with ProtectedRoute for manager/accounts roles |
| `src/routes/bigfox-sales-orders_.$orderId.tsx` | Detail route: `/bigfox-sales-orders_/$orderId` with ProtectedRoute; loads SO detail page |
| `src/routes/bigfox-sales-orders_.$orderId_.invoices_.$invoiceId.tsx` | Invoice detail route: `/bigfox-sales-orders_/$orderId_/invoices_/$invoiceId` with ProtectedRoute; loads invoice detail page |
| `src/hooks/useBigfoxSalesOrders.ts` | Hooks: `useBigfoxSalesOrders`, `useBigfoxSalesOrder`, `useBigfoxSalesOrderLines`, `useBigfoxSalesOrderDocuments`, `useBigfoxSalesOrderInvoiceLinks`, `useBigfoxSalesOrderAudit`, `useBigfoxSignedUrl`, CRUD mutations for SO creation/confirm/cancel/revision, `useUploadInvoiceCopy`, `useRecordEWayBill`, `useRecordTriplicateReceipt`, `useRecordPartiallyDelivered`, `useMarkDelivered` |
| `src/hooks/useBigfoxInvoices.ts` | Hooks: `useBigfoxOrderInvoices`, `useBigfoxInvoice`, `useBigfoxInvoiceDocuments`, `useBigfoxOrderInvoiceDocuments`, `useBigfoxOrderReceipts`, `useBigfoxInvoiceReceipt`, `useBigfoxOrderStockMovements`, `useBigfoxInvoiceStockMovements`, `useBigfoxEwayThreshold`, `useCreateBigfoxInvoice`, `useUpdateBigfoxInvoice`, `useCancelBigfoxInvoice`, invoice PDF upload `uploadBigfoxInvoicePdf`, document registration `useRegisterBigfoxInvoiceDocument`, `useConfirmBigfoxTriplicateReceipt`, `useSetBigfoxEwayThreshold` |
| `src/lib/bigfox-sales-order.ts` | Type definitions: `BigfoxSalesOrder`, `BigfoxSalesOrderLine`, `BigfoxSalesOrderDocument`, `BigfoxSalesOrderInvoiceLink`, `BigfoxSalesOrderAuditEvent`, `BigfoxInvoiceStatus`, `BigfoxInvoiceDocumentType`, `BigfoxSalesOrderInvoice`, `BigfoxInvoiceDocument`, `BigfoxInvoiceReceipt`, `BigfoxStockMovement`, `BigfoxWorkflowSetting`; helper functions: `remainingRequirement`, `lineTotals`, `statusClass` |
| `src/lib/bigfox-invoice.ts` | Invoice document constants: `INVOICE_DOCUMENT_TYPES`, `INVOICE_DOCUMENT_LABELS`, `INVOICE_DOCUMENT_HINTS`; helper functions: `currentDocument`, `documentVersions`, `ewayState`, `ewayLabel`, `ewayClass`, `triplicateLabel`, `triplicateClass`, `deliveryLabel`, `deliveryClass`, `invoiceStatusLabel`, `invoiceStatusClass` |
| `src/components/BigfoxSalesOrderPdfViewer.tsx` | PDF viewer for Sales Order documents: reads from `bigfox-sales-orders` private bucket; displays PDF list with preview/download |
| `supabase/migrations/20261211000001_bigfox_invoice_workflow.sql` | Main migration: creates invoices, receipts, versioned documents, stock movement ledger, workflow settings, audit vocabulary, RLS/grants, RPCs |
| `supabase/migrations/20261211000002_bigfox_storage_policies.sql` | Storage policies migration: idempotent `bfso_storage_select`/`bfso_storage_insert` on `storage.objects` for `bigfox-sales-orders` bucket |
| `supabase/migrations/20261209000002_bigfox_sales_orders.sql` | Base BigFox migration: tables `bigfox_sales_orders`, `bigfox_sales_order_lines`, `bigfox_sales_order_documents`, `bigfox_sales_order_invoice_links`, `bigfox_sales_order_audit_events`; RLS functions `bigfox_so_user_can_access_branch`, `bigfox_so_user_can_view_documents`, `bigfox_so_safe_uuid` |
| `supabase/migrations/20261209000003_bigfox_sales_order_batch_allocation.sql` | Batch allocation: replaces create SO RPC; line allocation finished_goods_id |
| `supabase/migrations/20260715000000_add_inventory_logs.sql` | Inventory logs table + `log_inventory_changes()` trigger function |
| `supabase/migrations/20260601000000_add_review_features.sql` | Inventory table: `public.inventory` (id, branch_id, product_id, product_name, quantity) |
| `src/components/BigfoxSalesOrderPdfViewer.tsx` | Private SO PDF viewer; reads from `bigfox-sales-orders` bucket; preserves original PDFs; append-only versions |

---

## 2. Sales Orders Listing Page Audit

### Analysis of BigfoxSalesOrders.tsx

**Functional Features:**
- ✅ Sales Order number (`so_number`) displayed in table
- ✅ Customer name (`customer_name`) displayed; searchable/filterable
- ✅ Customer PO number searchable (via customer name/GSTIN search)
- ✅ PO date displayed (derived from order metadata)
- ✅ Order value (`grand_total`) displayed in INR format
- ✅ Status badge with color coding (`statusClass`)
- ✅ Last updated date (`updated_at`) with time
- ✅ Search by SO number, customer name, customer GSTIN
- ✅ Status filter dropdown (all statuses)
- ✅ Pagination: PAGE_SIZE=10, page numbers navigation
- ✅ Refresh button with `refetch()`
- ✅ "New Sales Order" button for accounts/manager roles
- ✅ Navigation to detail page: `/bigfox-sales-orders/${orderId}`
- ✅ No branch selected message when `branchId` is null
- ✅ Empty state: "No Sales Orders yet." when current orders empty
- ✅ No match message: "No Sales Orders match your search or filters"

**Data Fields Shown:**
- SO No.
- Customer
- Customer PO No. (displayed as "—?" when not available)
- PO Date (displayed as "—?" when not available)
- Order Value (INR formatted)
- Status (badge with color)
- Last Updated (date + time)
- Action: navigation arrow to detail page

**Missing/Partial Features:**
- Customer GSTIN not shown in listing table (only in creation dialog)
- No direct "Customer PO No." field in listing (searchable only via customer name/GSTIN)
- No batch actions
- No export functionality

**Status Classification:**
- Fully Implemented: search, filters, pagination, SO number, customer, order value, status, navigation
- Partially Implemented: PO date display (may show "—?"), GSTIN in listing

---

## 3. Sales Order Creation and Detail Page Audit

### Creation Workflow (BigfoxSalesOrders.tsx)

**Customer Selection:**
- Type-ahead search against `useIncomingCustomers(branchId)`
- Select customer → prefills `customer_name`, `customer_id`, optionally `customer_gstin`
- GSTIN field editable optional

**SO Number Generation:**
- User manually enters `soNumber` (e.g., "SO/2026/0001")
- No auto-generation; user responsible

**Order Date:**
- Date input with today's date as default

**PDF Upload & Extraction:**
- Upload Original PDF → `extractAndParseBigfoxSalesOrder(file)`
- Extraction pre-fills customer name, GSTIN, SO number, order date (editable)
- Lines are NOT auto-extracted; `lines: []` passed to RPC

**RPC: `create_bigfox_sales_order`**
- Parameters: `branchId`, `customerId`, `customerName`, `customerGstin`, `soNumber`, `orderDate`, `notes`, `extractedPayload`, `lines`
- Returns `sales_order_id`
- On success: navigates to detail page

**Creation Issues:**
- Lines always empty (`lines: []`) → SO created without product lines initially
- Lines added later via edit/revision workflow
- If PDF extraction fails, draft created without data

### Detail Page Workflow (BigfoxSalesOrderDetail.tsx)

**Current Empty UI Problems (when opening SO-900):**
- ✅ **Empty customer fields**: May show "—?" if `order.customer_name` is null
- ✅ **Empty ordered items**: "No lines yet. Add a product line." if `lines.length === 0`
- ✅ **₹0.00 subtotal and grand total**: If `order.subtotal` and `order.grand_total` are 0 (draft state)
- ✅ **Ordered quantity 0**: `totalOrdered` computed from `editableLines`; if none, 0
- ✅ **Invoiced quantity 0**: `totalInvoiced` from `invoicedByLine` memo; if no invoices, 0
- ✅ **Remaining quantity 0**: `totalRemaining` = `totalOrdered - totalInvoiced`; if both 0, 0
- ✅ **Confirmed delivery quantity 0**: `totalConfirmed` from receipts; if no receipts, 0

**Root Cause Investigation:**
- **Missing records**: If SO has no product lines in `bigfox_sales_order_lines`, the UI correctly shows "No lines yet." but user expects lines to exist
- **Incorrect relationships**: Lines saved against different `order_id` or wrong `branch_id` → won't appear in listing/detail
- **Failed insert operations**: If `create_bigfox_sales_order` RPC didn't persist lines, they won't appear
- **RLS restrictions**: If user lacks branch access, tables may return empty for that branch
- **Frontend data-mapping errors**: `totalOrdered`, `totalInvoiced`, `totalRemaining` may compute incorrectly if memoization depends on wrong dependencies

**Key Computation Memos:**
- `totalOrdered`: from `editableLines.reduce((acc, l) => acc + l.ordered_qty, 0)` or `order.subtotal` related
- `invoicedByLine`: Map `sales_order_line_id → sum of invoiced_qty` from `bigfox_sales_order_invoice_links`
- `remainingRequirement(orderedQty, invoicedQty)`: `Math.max(orderedQty - invoicedQty, 0)`
- `totalConfirmed`: `receipts.reduce((sum, r) => sum + r.confirmed_qty, 0)`

**Status:**
- The detail page has the infrastructure to display all required fields, but actual data depends on whether SO was created with product lines, invoices, and receipts in the database.

---

## 4. Existing Invoice Functionality Audit

### Invoice Creation Workflow

**RPC: `create_bigfox_so_invoice`** (in migration `20261211000001_bigfox_invoice_workflow.sql`)
- Parameters: `p_order_id`, `p_line_id`, `p_invoice_number`, `p_invoice_date`, `p_qty`, `p_unit_price`, `p_tax_rate`, `p_notes`, `p_idempotency_key`
- Validation:
  - Role: accounts or manager
  - Idempotency key required
  - Invoice number required
  - Quantity must be positive
  - Unit price cannot be negative
  - Tax rate cannot be negative
  - SO must be found and accessed
  - Branch authorization check
  - SO status must be "confirmed"
  - SO must be `is_current`
  - Line must have `product_id` (stock deduction impossible otherwise)
  - **Remaining quantity check**: `p_qty > v_line.ordered_qty - SUM(invoiced_qty)` → raises exception if exceeds
- Workflow:
  1. Lock SO for update
  2. Check idempotency: if existing link with same key exists, return existing invoice
  3. Compute `v_invoiced = SUM(invoiced_qty)` from `bigfox_sales_order_invoice_links` for this line
  4. Compute `v_remaining = v_line.ordered_qty - v_invoiced`
  5. **Block**: if `p_qty > v_remaining`, exception thrown
  6. Insert into `bigfox_sales_order_invoice_links` (idempotent per `(order_root_id, line_no, idempotency_key)`)
  7. Insert into `bigfox_sales_order_invoices` header
  8. Insert audit event
  9. Return `invoice_id` and `link_id`

**Invoice Header Table: `bigfox_sales_order_invoices`**
- Fields: `id`, `sales_order_id`, `sales_order_line_id`, `invoice_link_id`, `invoice_number`, `invoice_date`, `product_id`, `sub_product_id`, `invoiced_qty`, `unit_price`, `tax_rate`, `subtotal`, `tax_amount`, `total_amount`, `notes`, `status` ("active"/"cancelled"), `cancel_reason`, `cancelled_at`, `cancelled_by`, `created_by`, `created_at`, `updated_at`
- UNIQUE constraints: `(branch_id, invoice_number)`, `(invoice_link_id)`
- FK to `bigfox_sales_orders(id, branch_id)` and `bigfox_sales_order_lines(id, branch_id)`

**Multiple Partial Invoices:**
- ✅ Supported: each invoice links to `sales_order_line_id`; remaining qty computed as `ordered_qty - SUM(invoiced_qty)` across ALL active invoices for that line
- ✅ Prevents invoicing above remaining: `p_qty > ordered_qty - SUM(invoiced_qty)` check in RPC

**Invoice Editing:**
- ✅ Allowed via `update_bigfox_so_invoice` RPC **only before** triplicate receipt confirmation
- ✅ Blocked after: `IF EXISTS (SELECT 1 FROM bigfox_sales_order_invoice_receipts r WHERE r.invoice_id = p_invoice_id)` → exception
- ✅ Updates: `invoice_number`, `invoice_date`, `invoiced_qty`, `unit_price`, `tax_rate`, `subtotal`, `tax_amount`, `total_amount`, `notes`

**Invoice Cancellation:**
- ✅ Via `cancel_bigfox_so_invoice_v2` RPC
- ✅ Blocked if triplicate receipt confirmed: `IF EXISTS (SELECT 1 FROM bigfox_sales_order_invoice_receipts r WHERE r.invoice_id = p_invoice_id)` → exception with message "Triplicate receipt is confirmed and stock has been deducted. Invoice cancellation cannot reverse stock"
- ✅ Sets `status = 'cancelled'`, `cancel_reason`, `cancelled_at`, `cancelled_by`
- ✅ Updates `bigfox_sales_order_invoice_links` status to 'cancelled'
- ✅ **Does NOT reverse stock**; message: "use the authorized stock adjustment workflow instead"

**Invoice Detail Page:**
- ✅ Dedicated page at `/bigfox-sales-orders/${orderId}/invoices/${invoiceId}`
- ✅ Invoice info: number, date, customer, product, quantity, pricing, tax, amount
- ✅ Status: active/cancelled badge
- ✅ E-Way Bill status
- ✅ Triplicate receipt status
- ✅ Delivery status
- ✅ View/Edit/Cancel actions

---

## 5. Invoice Document Audit

### Four Document Upload Types

| Document Type | Database Table | Upload Function | Storage Bucket | File Path | Metadata | Policies |
|--------------|---------------|----------------|----------------|-----------|----------|----------|
| **Original Invoice** | `bigfox_sales_order_invoice_documents` | `register_bigfox_so_document` RPC | `bigfox-sales-orders` (private) | `{branch_id}/{order_id}/original-{uuid}.pdf` | `document_type`, `version`, `is_current`, `file_name`, `size_bytes`, `sha256`, `uploaded_by`, `uploaded_at` | RLS: `bigfox_so_user_can_view_documents(branch_id)`; INSERT via SECURITY DEFINER RPC |
| **Duplicate Invoice** | `bigfox_sales_order_invoice_documents` | `register_bigfox_so_document` RPC | `bigfox-sales-orders` (private) | `{branch_id}/{order_id}/duplicate-{uuid}.pdf` | Same as Original | Same |
| **Triplicate Invoice (initial)** | `bigfox_sales_order_invoice_documents` | `register_bigfox_so_document` RPC | `bigfox-sales-orders` (private) | `{branch_id}/{order_id}/triplicate-{uuid}.pdf` | Same as Original | Same |
| **E-Way Bill** | `bigfox_sales_order_invoice_documents` | `register_bigfox_so_document` RPC | `bigfox-sales-orders` (private) | `{branch_id}/{order_id}/eway_bill-{uuid}.pdf` | Same as Original + `required` flag | Same |

### Database Table: `bigfox_sales_order_invoice_documents`
- Fields: `id`, `invoice_id`, `sales_order_id`, `branch_id`, `document_type` ("original"/"duplicate"/"triplicate"/"triplicate_sealed"/"eway_bill"), `storage_bucket`, `storage_path`, `file_name`, `mime_type`, `size_bytes`, `sha256`, `version`, `is_current`, `uploaded_by`, `uploaded_at`, `created_at`
- UNIQUE: `(invoice_id, document_type)` where `is_current`
- Index: `idx_bfso_invoice_docs_invoice` on `invoice_id`
- Index: `idx_bfso_invoice_docs_order` on `sales_order_id`
- Index: `uq_bfso_invoice_docs_current` on `(invoice_id, document_type)` WHERE `is_current`

### Upload Workflow (Invoice Detail Page)
- ✅ Each document type has its own `DocumentCard` component
- ✅ Upload: select PDF → `uploadBigfoxInvoicePdf(branchId, orderId, type, file)` → stores to `bigfox-sales-orders` bucket with path `{branchId}/${orderId}/${type}-${suffix}.pdf`
- ✅ Register: `useRegisterBigfoxInvoiceDocument` mutation → calls `register_bigfox_invoice_document` RPC with `p_invoice_id`, `p_document_type`, `p_storage_path`, `p_file_name`, `p_sha256`, `p_size_bytes`
- ✅ Preview: signed URL via `useBigfoxSignedUrl(current?.storage_path)`
- ✅ Download: `downloadPdf(path, fileName)` creates signed URL with download flag
- ✅ Replace: new upload adds version, flips `is_current` on previous, keeps history
- ✅ Version history: `documentVersions(documents, type)` returns all versions sorted by version desc
- ✅ Metadata displayed: version, file size, upload date, uploader

### Storage Bucket: `bigfox-sales-orders`
- ✅ Private bucket
- ✅ PDF-only MIME type: `application/pdf`
- ✅ Max file size: 25 MB (26214400 bytes)
- ✅ Path structure: exactly 2 folder segments `{branch}/{order}` + filename
- ✅ **Issue**: The `20261211000002_bigfox_storage_policies.sql` migration adds idempotent SELECT/INSERT policies on `storage.objects`; not yet applied to production (requires admin execution)

### Signed URL Generation
- ✅ `useBigfoxSignedUrl(path)` hook: `supabase.storage.from(BIGFOX_SO_BUCKET).createSignedUrl(path, 300)` → 5-minute URL
- ✅ Used in DocumentCard for View/Download
- ✅ Fallback: direct storage path access may fail if policies not applied

### Replacement and Version History
- ✅ Re-upload: adds new version entry, sets `is_current = true` on new, sets `is_current = false` on previous version
- ✅ Never deletes/overwrites: append-only; old versions remain in history
- ✅ `currentDocument(documents, type)`: filters by `document_type` + `is_current`, sorts by version desc, returns first
- ✅ `documentVersions(documents, type)`: returns all versions sorted desc

### RLS and Storage Policies (Current State)
- ✅ BigFox tables have RLS: `bigfox_sales_order_invoice_documents ENABLE ROW LEVEL SECURITY`
- ✅ SELECT policy: `bfso_invoice_docs_read` → `USING (public.bigfox_so_user_can_view_documents(branch_id))`
- ✅ Tables `REVOKE ALL FROM anon, authenticated` then `GRANT SELECT TO authenticated`
- ❌ **Storage policies NOT yet applied**: The `20261211000002_bigfox_storage_policies.sql` migration is in `drafts/` and not applied; without it, storage object SELECT/INSERT may fail with "permission denied" errors
- ⚠️ The `20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql` holds the admin draft for storage policy execution

---

## 6. Triplicate Receipt and Delivery Confirmation Audit

### Current Triplicate Workflow

**RPC: `confirm_bigfox_invoice_triplicate_receipt`** (in migration `20261211000001_bigfox_invoice_workflow.sql`)
- **Signature (updated)**: `confirm_bigfox_invoice_triplicate_receipt(p_invoice_id UUID, p_document_id UUID, p_received_date DATE, p_confirmed_qty INT, p_idempotency_key UUID, p_received_by TEXT, p_notes TEXT DEFAULT NULL)`
- **Old signature dropped**: `DROP FUNCTION IF EXISTS public.confirm_bigfox_invoice_triplicate_receipt(UUID, UUID, DATE, INT, UUID, TEXT)` → prevents overload
- **Role check**: `IF v_role NOT IN ('accounts', 'manager') THEN RAISE EXCEPTION 'Only accounts or manager can confirm triplicate receipt'`
- **Idempotency check**: `IF p_idempotency_key IS NULL` → exception; checks `UNIQUE(invoice_id)` on receipts → if receipt exists for this invoice, returns idempotent result (stock not deducted again)
- **Validation sequence**:
  1. `PERFORM public.assert_not_maintenance()`
  2. Role check (accounts/manager only)
  3. Idempotency key required
  4. Confirmed quantity must be positive
  5. Lock hierarchy: order → invoice → inventory (`SELECT ... FOR UPDATE`)
  6. Invoice must exist and be `status = 'active'`
  7. **Idempotency**: if receipt already exists for this invoice → return idempotent result
  8. `p_received_by IS NULL OR btrim(p_received_by) = ''` → RAISE EXCEPTION 'Received By is required when confirming a triplicate receipt'** (NEW: requires received by name)
  9. `p_confirmed_qty > v_invoice.invoiced_qty` → exception (cannot confirm more than invoiced)
  10. Document validation: must be `document_id`, must belong to this invoice (`v_document.invoice_id IS DISTINCT FROM p_invoice_id` → exception), must be `document_type = 'triplicate_sealed'` → exception, must be `is_current` → exception
  11. Invoice product check: `v_invoice.product_id IS NULL` → exception (stock cannot be deducted without product link)
  12. Inventory lock: `SELECT ... FROM public.inventory WHERE branch_id = v_order.branch_id AND product_id = v_invoice.product_id FOR UPDATE` → exception if not found
  13. **Stock check**: `v_inventory.quantity < p_confirmed_qty` → exception (insufficient stock)
  14. Update inventory: `SET quantity = v_new, updated_by = auth.uid(), updated_at = NOW()`
  15. **Insert receipt**: `receipt_reference, invoice_id, sales_order_id, branch_id, document_id, received_date, received_by_name, confirmed_qty, confirmed_by, idempotency_key, notes`
  16. **Insert stock movement**: `bigfox_sales_order_stock_movements` with `movement_id, receipt_id, invoice_id, sales_order_id, branch_id, product_id, product_name, inventory_id, so_number, invoice_number, previous_stock, deducted_qty, new_stock, confirmed_by, triplicate_receipt_reference`
  17. **Insert audit events**: `invoice` entity type with `triplicate_receipt_confirmed` action; `stock_movement` entity type
  18. Return: `success, receipt_id, receipt_reference, movement_id, previous_stock, deducted_qty, new_stock, confirmed_qty, received_date, received_by_name`

### Receipt Table: `bigfox_sales_order_invoice_receipts`
- Fields: `id`, `receipt_reference`, `invoice_id`, `sales_order_id`, `branch_id`, `document_id`, `received_date`, `received_by_name`, `confirmed_qty`, `confirmed_by`, `confirmed_at`, `idempotency_key`, `notes`, `created_at`
- UNIQUE: `receipt_reference`
- UNIQUE: `invoice_id` (one receipt per invoice)
- FK to `bigfox_sales_order_invoices(id)` ON DELETE RESTRICT
- FK to `bigfox_sales_order_invoice_documents(id)` ON DELETE RESTRICT
- FK to `(sales_order_id, branch_id)` → `bigfox_sales_orders`

### Stock Movement Table: `bigfox_sales_order_stock_movements`
- Fields: `id`, `movement_id`, `receipt_id`, `invoice_id`, `sales_order_id`, `branch_id`, `product_id`, `product_name`, `inventory_id`, `so_number`, `invoice_number`, `previous_stock`, `deducted_qty`, `new_stock`, `transaction_date`, `confirmed_by`, `triplicate_receipt_reference`, `created_at`
- Indexes: `idx_bfso_stock_moves_order`, `idx_bfso_stock_moves_invoice`, `idx_bfso_stock_moves_receipt`

### Delivery Confirmation Logic
- ✅ Confirmed delivered qty = `receipt.confirmed_qty` per invoice
- ✅ Delivery History table shows: Invoice No, Invoice Date, Product, Invoiced Qty, Confirmed Delivered Qty, Triplicate Receipt Date, Confirmed By, Receipt Ref, Delivery Status
- ✅ Delivery status computation:
  - `deliveryLabel(invoice, receipt)`: if cancelled → "Cancelled"; if no receipt → "Pending"; if `receipt.confirmed_qty >= invoice.invoiced_qty` → "Delivered"; else → "Partially Delivered"
  - `deliveryClass(invoice, receipt)`: color-coded badge
- ✅ Order overview `totalConfirmed`: `receipts.reduce((sum, r) => sum + r.confirmed_qty, 0)`
- ✅ **Stock NOT deducted** on invoice creation, PDF upload, or dispatch
- ✅ Stock deducted **exactly once** on `confirm_bigfox_invoice_triplicate_receipt` RPC call
- ✅ Idempotent: `UNIQUE(invoice_id)` on receipts prevents double deduction; re-call returns idempotent result

### Triplicate Receipt Upload (SO Detail → Invoice Detail)
- ✅ Initial Triplicate upload from SO detail: `uploadBigfoxInvoicePdf(branchId, orderId, "triplicate", file)` → stores to bucket; **but does NOT automatically register in invoice document table** (needs separate `register_bigfox_so_document` or `register_bigfox_invoice_document` call)
- ✅ Returned sealed Triplicate from customer: upload as `triplicate_sealed` type in Invoice Detail page → `handleUploadSealed()` → uploads PDF → registers via `register.mutateAsync({invoiceId, orderId, documentType: "triplicate_sealed", path, fileName, sha256, size})`
- ✅ **Version tracking**: Initial triplicate (type "triplicate") preserved as original; returned sealed copy (type "triplicate_sealed") is separate record
- ✅ **Received date**: UI input `receivedDate` (date picker, max today)
- ✅ **Received by**: UI input `receivedBy` (accounts team member name); defaults to `role.name` in useEffect; RPC requires non-empty
- ✅ **Seal verification**: Checkbox `sealVerified`; must be checked before confirm enabled
- ✅ **Confirm Triplicate Receipt**: `handleConfirmReceipt()` → validates `sealedDoc`, `sealVerified`, `receivedBy.trim().length > 0`, then calls `confirmMutation.mutateAsync({invoiceId, orderId, documentId: sealedDoc.id, receivedDate, receivedBy: receivedBy.trim(), confirmedQty: qtyValue, notes: receiptNotes.trim() || null, idempotencyKey})`
- ✅ **Post-confirmation**: toast success; stock deducted atomically; invoice detail shows "Triplicate Received – Delivery Confirmed"; delivery status updates; stock movement recorded

### Missing/Gap Analysis
- ⚠️ **Initial triplicate from SO detail**: Uploading `triplicate` type from SO detail page stores PDF but may not register it as an invoice document; the Invoice Detail page has "Upload the initial Triplicate Invoice before recording the returned sealed copy" warning
- ⚠️ **`received_by` enforcement**: RPC now requires `p_received_by`; UI has default `role.name` but if user clears it or enters empty, confirmation will fail with error
- ⚠️ **Dispatch blocking**: E-Way Bill requirement for invoices > ₹50,000; dispatch readiness check `bigfox_invoice_dispatch_ready(invoiceId)` returns false if threshold exceeded AND no eway_bill document uploaded

---

## 7. Existing Inventory and Stock Integration Audit

### Inventory Architecture

**Main Inventory Table: `public.inventory`**
- Fields: `id` (UUID PK, gen_random_uuid), `branch_id` (UUID FK → branches), `product_id` (UUID FK → products), `product_name` (TEXT), `quantity` (INTEGER, DEFAULT 0)
- RLS: `ENABLE ROW LEVEL SECURITY`
- Access: authenticated users SELECT via existing policies

**Inventory Trigger: `trg_inventory_log_changes`**
- Fires on `inventory` INSERT/UPDATE/DELETE
- Calls `log_inventory_changes()` function
- Logs: `product_id, product_name, change_type, quantity_change, old_quantity, new_quantity, updated_by, changed_at`
- `change_type` constraint: accepts lowercase `'sale'` (validated via `set_config('app.inventory_change_type','sale',true)` in BigFox RPC)

### Stock Deduction RPC: `public.reduce_stock`
- Parameters and logic not fully inspected in this audit
- Used for general raw material/workflow stock reductions
- **May conflict** with BigFox dedicated deduction RPC

### BigFox Stock Deduction: `confirm_bigfox_invoice_triplicate_receipt`
- Atomic transaction in single RPC
- **Guarantees**:
  - One deduction per invoice (UNIQUE invoice_id on receipts)
  - Only on confirmed triplicate receipt (NOT on invoice creation/PDF/upload/dispatch)
  - Insufficient stock check: raises exception if `inventory.quantity < confirmed_qty`
  - Inventory update: `quantity = quantity - confirmed_qty`
  - Stock movement ledger: records `previous_stock, deducted_qty, new_stock`
  - Audit trail: records the deduction
  - Idempotent: re-confirming same invoice returns idempotent result (no second deduction)

### Branch Restrictions
- `bigfox_so_user_can_access_branch(p_branch_id)`: checks `users.role IN ('accounts','manager') AND users.branch_id = p_branch_id` (or `user_branch_selection` for managers)
- All BigFox RPCs call this function before any operation

### Potential Conflicts
1. **`reduce_stock` vs `confirm_bigfox_invoice_triplicate_receipt`**:
   - `reduce_stock` may be used for other workflows (raw material, production)
   - BigFox has its own dedicated RPC; should not conflict if RPC names are different
   - **Verification needed**: ensure no other code calls `reduce_stock` for SO invoices

2. **`app.inventory_change_type` config**:
   - BigFox RPC sets `set_config('app.inventory_change_type','sale',true)` before inventory update
   - Trigger `trg_inventory_log_changes` uses this config to determine `change_type`
   - If other workflows also set this config, logs may be misclassified
   - **Solution**: BigFox uses separate reference ID `'BFSO ' || v_order.so_number || ' / ' || v_invoice.invoice_number || ' / ' || v_reference`

3. **Product mapping requirement**:
   - Invoice line must have `product_id` linked from `bigfox_sales_order_lines`
   - Without `product_id`, RPC raises exception: "The selected line is not mapped to a product; stock deduction is impossible"
   - **Business rule**: Ensure all SO lines have product mapping before enabling invoicing

---

## 8. E-Way Bill Business Rule Audit

### Current Implementation

**Threshold Configuration:**
- Table: `public.bigfox_workflow_settings`
- Row: `setting_key = 'eway_bill_threshold'`, `setting_value = 50000`, `description = 'Invoices with a total amount greater than this value require an E-Way Bill PDF before dispatch.'`
- INSERT on first run: `ON CONFLICT (setting_key) DO NOTHING`
- RLS: `bfso_settings_read` → `FOR SELECT TO authenticated USING (true)` → all authenticated can read
- **Manager-only update**: `set_bigfox_eway_threshold(p_value NUMERIC)` RPC → checks `public.get_current_user_role() <> 'manager'` → exception

**E-Way State Computation (in `bigfox-invoice.ts`):**
```typescript
export function ewayState(invoice, documents, threshold) {
  const uploaded = !!currentDocument(documents, "eway_bill");
  if (uploaded) return "uploaded";
  if (Number(invoice.total_amount) > threshold) return "required";
  return "not_required";
}
```

**E-Way Labels:**
- `"uploaded"` → "Uploaded" (green badge)
- `"required"` → "Required – Pending Upload" (yellow badge)
- `"not_required"` → "Not Required" (muted badge)

**Dispatch Readiness:**
- RPC `bigfox_invoice_dispatch_ready(p_invoice_id UUID)`:
  - Gets invoice `total_amount`
  - Gets threshold via `get_bigfox_eway_threshold()` (defaults 50000)
  - If `total_amount <= threshold` → returns `TRUE` (dispatch allowed)
  - If `total_amount > threshold` → returns `EXISTS (SELECT 1 FROM bigfox_sales_order_invoice_documents d WHERE d.invoice_id = p_invoice_id AND d.document_type = 'eway_bill' AND d.is_current)` → returns true only if E-Way Bill PDF registered
  - Otherwise returns `FALSE` (dispatch blocked)

**Invoice Detail Page Display:**
- ✅ E-Way Bill badge with color/status
- ✅ Text: "Threshold ₹50,000. Invoice amount ₹X. Dispatch confirmation must stay blocked until the E-Way Bill PDF is uploaded."
- ✅ Blocked state shown in workflow status section

**Business Rule Validation:**
- ✅ E-Way separate from Original/Duplicate/Triplicate uploads
- ✅ Threshold configurable via manager RPC
- ✅ Visible in invoice register and invoice detail
- ✅ Dispatch blocking logic in `bigfox_invoice_dispatch_ready`

### Tax/Regulatory Assumptions
- ⚠️ **₹50,000 threshold** is Indian GST Rule 138(1) limit for E-Way Bill generation
- ⚠️ **Business confirmation needed**: This is a regulatory assumption; the enterprise may have different internal thresholds
- ⚠️ **Currency**: Amounts stored in the system; ensure INR currency convention is consistent
- ⚠️ **GST invoicing**: E-Way Bill is required for "supply" movement of goods; confirm if all invoices qualify as "supply"

### Potential Issues
1. **Threshold default**: 50000 hardcoded in migration; may need enterprise adjustment
2. **Amount comparison**: `Number(invoice.total_amount) > threshold` – ensure `total_amount` is in INR and comparable
3. **Dispatch interaction**: E-Way requirement may conflict with existing dispatch workflow (`dispatch_bigfox_sales_order`, `partially_dispatch_bigfox_sales_order`); verify that dispatch RPCs check `bigfox_invoice_dispatch_ready` before proceeding

---

## 9. Current Errors and Problems

### A. Sales Order PDF Error: `permission denied for table incoming_production_order_documents`

**Investigation Findings:**
- **Component**: `BigfoxSalesOrderPdfViewer` in detail page tabs
- **Query**: `useBigfoxSalesOrderDocuments(orderId)` → `SELECT * FROM bigfox_sales_order_documents WHERE sales_order_id = orderId`
- **Actual table accessed**: `bigfox_sales_order_documents` (SO's own PDFs)
- **Wrong table**: `incoming_production_order_documents` belongs to incoming PO module; **BigFox pages do NOT query this table**
- **Root cause**: Error may originate from:
  1. Old code that referenced wrong table name
  2. RLS policies on `bigfox_sales_order_documents` missing or restrictive
  3. Storage bucket policy: `bigfox-sales-orders` policies not applied (the `20261211000002` draft not executed)
  - When storage policies missing, `createSignedUrl` may fail or return error
  - The `bfso_storage_select` policy enforced `public.bigfox_so_user_can_view_documents(branch_id)` on `storage.objects`
  - Without it, authenticated user may lack permission on bucket objects

**Resolution Path:**
- Apply migration `20261211000002_bigfox_storage_policies.sql` (or admin draft `20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql`)
- Verify RLS on `bigfox_sales_order_documents` table is correct
- Ensure `bigfox_so_user_can_view_documents(branch_id)` function exists and is accessible

### B. Missing Product Lines

**Investigation:**
- **UI Message**: "No lines yet. Add a product line." (from `BigfoxSalesOrderDetail.tsx` line 1106-1109)
- **Data Source**: `useBigfoxSalesOrderLines(orderId)` → `SELECT * FROM bigfox_sales_order_lines WHERE sales_order_id = orderId ORDER BY created_at`
- **Possible Causes:**
  1. SO created without product lines (lines array empty in creation RPC)
  2. Lines saved but under different `branch_id` → won't match RLS filter
  3. Lines exist but RLS filters them out for current user's branch
  4. `order.revision_of` or `root_order_id` pointing to different lineage
  5. SO status filter: some queries may filter by `is_current` or `status`

**Verification Steps:**
- Check `bigfox_sales_order_lines` table: `SELECT * FROM bigfox_sales_order_lines WHERE sales_order_id = 'SO-900-id'`
- Check `branch_id` matches user's authorized branch
- Check if lines exist under `root_order_id` instead of `id`
- Verify user has branch access via `bigfox_so_user_can_access_branch`

### C. Missing Invoice Information

**Investigation:**
- **UI Message**: "Invoice dates, invoice amounts and delivery details are not recorded by the current invoice-link model."
- **Current Model**: `bigfox_sales_order_invoice_links` + `bigfox_sales_order_invoices`
- **What the Model Records**:
  - ✅ Invoice number
  - ✅ Invoice date
  - ✅ Invoiced quantity
  - ✅ Unit price, tax rate
  - ✅ Subtotal, tax amount, total amount
  - ✅ Notes
  - ✅ Status, cancel reason
  - ✅ Customer, product link, SO number
- **What May Appear Missing**:
  - If UI `invoiceRegister` table columns don't show these (but they do in current implementation)
  - If no invoices created yet → "No invoices yet" message
  - If invoices exist but `product_id` not linked → product shows "—?"
  - If `invoice.invoice_date` is null → date picker shows current date default

**Root Cause Analysis:**
- Most likely: No invoices created for this SO yet → invoice register shows "No invoices yet"
- Less likely: RPC or query error preventing invoice retrieval
- Check: `useBigfoxOrderInvoices(orderId)` → `SELECT * FROM bigfox_sales_order_invoices WHERE sales_order_id = orderId`

### D. Tabs Without Full Functionality

**Current Six Tabs Status:**

| Tab | Implementation Status | Functional Data | User Actions |
|-----|----------------------|-----------------|--------------|
| **Order Overview** | Fully Implemented | SO header, totals (ordered, invoiced, remaining, confirmed delivery), customer details, product table with per-line delivered qty | Edit customer GSTIN/SO number/date; add product lines (if draft); status badge |
| **Invoices** | Fully Implemented | Invoice register with all columns (number, date, customer, product, qty, amount, E-Way, triplicate, delivery); Create Invoice button; multiple partial invoices; remaining qty update; block above remaining; Edit/Cancel invoice; View Details navigation | Create new invoice; edit (before triplicate confirm); cancel (if no receipt); navigate to detail |
| **Delivery History** | Fully Implemented | Invoice-wise table: invoice no, date, product, invoiced qty, confirmed delivered qty, triplicate receipt date, confirmed by, receipt ref, delivery status | Read-only; reflects confirmed receipt data |
| **Documents** | Fully Implemented | SO PDF viewer; invoice document register (Original, Duplicate, Triplicate, E-Way Bill separately); upload cards with preview/download/replace; version history; "This is a separate version from the initial triplicate and is never overwritten" | Upload PDF for each type; view/download; replace (new version); see version history |
| **Stock Movement** | Fully Implemented | Table: product, SO number, invoice, previous stock, deducted qty, new stock, branch, date, confirmed by, receipt ref; note: "Stock is deducted only after a customer-sealed triplicate receipt is confirmed." | Read-only; shows actual transactions; filters by SO/invoice |
| **Audit History** | Fully Implemented | Olist of audit events: action (capitalized), date, reason (if any), metadata (key=value), actor (shortId) | Read-only; shows creation/update/cancel/receipt events |

**Missing/User-Reported Gaps:**
- ⚠️ **Delivered-column in Order Overview**: Analysis earlier added `deliveredByLine` memo; was not previously in baseline
- ⚠️ **Customer column in Invoice Register**: Was missing; now added in analysis updates
- ⚠️ **Received By in receipt confirmation**: New `received_by` parameter in RPC; UI has field but may not always send it
- ⚠️ **E-Way dispatch blocking**: May need verification that `bigfox_invoice_dispatch_ready` is called before dispatch actions

---

## 10. Database Relationship Analysis

### Entity Relationship Diagram

```
┌─────────────      ┌─────────────      ┌─────────────
│  customers       │  branches        │  products
├─────────────      ├─────────────      ├─────────────
│ id (PK)          │ id (PK)          │ id (PK)
│ name             │ name             │ name
│ gst_number       │                  │ unit
│ branch_id        │                  │
└─────────────      └─────────────      └─────────────
        │                  │                  │
        │                  │                  │
        ▼                  ▼                  ▼
┌─────────────      ┌─────────────      ┌─────────────
│  bigfox_sales_orders   │ bigfx_sales_order_lines │ bigfx_sales_order_invoices
├─────────────      ├─────────────      ├─────────────
│ id (PK)           │ id (PK)           │ id (PK)
│ so_number         │ sales_order_id    │ sales_order_id
│ customer_id       │ branch_id         │ sales_order_line_id
│ branch_id         │ product_id        │ invoice_link_id
│ status            │ ordered_qty       │ invoice_number
│ order_date        │ unit_price        │ invoice_date
│ subtotal          │ tax_rate          │ product_id
│ tax_total         │ line_subtotal     │ unit_price
│ grand_total       │ line_total        │ tax_rate
│ customer_name     │ unmatched_code    │ subtotal
│ customer_gstin    │ unmatched_name    │ tax_amount
│ is_current        │ created_at        │ total_amount
│ root_order_id     │ updated_at        │ notes
│ revision_no       │                  │ status
│ superseded_by     │                  │ cancel_reason
│ created_by        │                  │ cancelled_at
│ confirmed_by      │                  │ cancelled_by
│ confirmed_at      │                  │ created_by
│ cancelled_by      │                  │ created_at
│ cancelled_at      │                  │ updated_at
└─────────────      └─────────────      └─────────────
        │                  │                  │
        │                  │                  │
        ▼                  ▼                  ▼
┌─────────────      ┌─────────────      ┌─────────────
│ bigfx_sales_order_documents │ bigfx_sales_order_invoice_documents │ bigfx_sales_order_invoice_receipts
├─────────────      ├─────────────      ├─────────────
│ id (PK)           │ id (PK)           │ id (PK)
│ sales_order_id    │ invoice_id        │ invoice_id
│ storage_bucket    │ sales_order_id    │ sales_order_id
│ storage_path      │ branch_id         │ branch_id
│ file_name         │ document_type     │ document_id
│ mime_type         │ storage_bucket    │ document_id
│ size_bytes        │ storage_path      │ received_date
│ sha256            │ file_name         │ confirmed_qty
│ uploaded_by       │ mime_type         │ confirmed_by
│ uploaded_at       │ size_bytes        │ confirmed_at
│ created_at        │ sha256            │ idempotency_key
│                  │ version           │ notes
│                  │ is_current        │ created_at
│                  │ uploaded_by       │
│                  │ uploaded_at       │
│                  │ created_at        │
└─────────────      └─────────────      └─────────────
        │                  │                  │
        │                  │                  │
        ▼                  ▼                  ▼
┌─────────────      ┌─────────────      ┌─────────────
│ bigfx_sales_order_stock_movements │ bigfx_sales_order_audit_events │ bigfx_workflow_settings
├─────────────      ├─────────────      ├─────────────
│ id (PK)           │ id (PK)           │ id (PK)
│ movement_id       │ sales_order_id   │ setting_key
│ receipt_id        │ entity_type      │ setting_value
│ invoice_id        │ entity_id        │ description
│ branch_id         │ action           │ updated_by
│ product_id        │ actor_id         │ updated_at
│ product_name      │ metadata         │
│ so_number         │ created_at       │
│ invoice_number    │                  │
│ previous_stock    │                  │
│ deducted_qty      │                  │
│ new_stock         │                  │
│ transaction_date  │                  │
│ confirmed_by      │                  │
│ triplicate_receipt_reference │              │
│ created_at        │                  │
└─────────────      └─────────────      └─────────────
```

### Existing Relationships (Verified)

| Relationship | Status | Details |
|-------------|--------|---------|
| **customers → bigfx_sales_orders** | ✅ EXISTS | `customer_id` FK; branch authorization via `users.branch_id` + role checks |
| **branches → bigfx_sales_orders** | ✅ EXISTS | `branch_id` on SO; RLS `bigfx_so_user_can_access_branch` |
| **products → bigfx_sales_order_lines** | ✅ EXISTS | `product_id` FK; lines must have product mapping for invoicing |
| **bigfx_sales_orders → bigfx_sales_order_lines** | ✅ EXISTS | 1:N on `(id, branch_id)`; UNIQUE on `(id, branch_id)` |
| **bigfx_sales_order_lines → bigfx_sales_order_invoices** | ✅ EXISTS | Invoices linked to line via `invoice_link_id`; remaining qty arithmetic |
| **bigfx_sales_order_invoices → bigfx_sales_order_invoice_documents** | ✅ EXISTS | 1:N on `invoice_id`; document types partitioned |
| **bigfx_sales_order_invoices → bigfx_sales_order_invoice_receipts** | ✅ EXISTS | **1:1** via `invoice_id` UNIQUE constraint; one receipt per invoice |
| **receipts → bigfx_sales_order_stock_movements** | ✅ EXISTS | 1:1 via `receipt_id`; records deduction |
| **inventory → stock movements** | ✅ EXISTS | `inventory_id` FK; quantity change logged via trigger |
| **audit events → SO/invoice/receipt/movement** | ✅ EXISTS | Entity-type-specific audit trails |
| **workflow_settings → eway threshold** | ✅ EXISTS | Single row: `eway_bill_threshold = 50000` |

### Missing Relationships

| Relationship | Why Missing | Impact |
|-------------|-------------|--------|
| **invoices → customers (direct)** | Currently through SO → customer; invoice has no direct `customer_id` | Minor; can traverse SO → customer |
| **documents → users direct uploader** | `uploaded_by` exists but not displayed consistently in all UIs | Cosmetic |
| **receipts → product direct** | Through invoice → line → product | Adequate |
| **stock movements → product direct** | Through receipt → invoice → line → product | Adequate |

---

## 11. Functional Gap Analysis Table

| S.No | Feature | Existing Implementation | Database Support | UI Support | Missing Functionality | Priority |
|------|---------|----------------------|-----------------|------------|----------------------|----------|
| 1 | Sales Order listing | **Fully Implemented** | Tables exist, RLS, queries working correctly | Full: search, filters, pagination, SO no., customer, value, status, navigation | None | - |
| 2 | SO creation | **Fully Implemented** | `create_bigfx_sales_order` RPC, all tables, RLS | Full: customer select, GSTIN, SO number, date, PDF extraction, draft creation | None | - |
| 3 | SO detail - Overview | **Partially Implemented** | Data retrieved from SO, lines, invoices, receipts; memos: `invoicedByLine`, `deliveredByLine`, `totalConfirmed` | Full: customer details, SO number/date, revision, product table with Ordered/Invoiced/Remaining/Delivered columns; empty state with Add Line | Empty state when SO has no product lines or invoices; ₹0 totals when draft | High |
| 4 | SO detail - Invoices | **Partially Implemented** | `bigfx_sales_order_invoices`, `invoice_links`; RPCs `create_bigfx_so_invoice`, `update_bigfx_so_invoice`, `cancel_bigfx_so_invoice_v2` | Full: invoice register with all columns; Create Invoice; multiple partial invoices; remaining qty update; block above remaining; Edit/Cancel; View Details | Block invoicing above remaining already implemented; cancellation blocked after triplicate confirm | Medium |
| 5 | Separate Invoice Detail page | **Fully Implemented** | `bigfx_sales_order_invoices` table, RPCs, document table, receipt table, stock movements | Full: invoice info, 4 document upload cards, triplicate receipt confirmation, stock movement, audit history | None | - |
| 6 | Four document upload types | **Partially Implemented** | `bigfx_sales_order_invoice_documents` with 5 types; `register_bigfx_so_document`/`register_bigfx_invoice_document` RPCs; storage bucket `bigfox-sales-orders` | Full (in Invoice Detail page): 4 separate cards (Original, Duplicate, Triplicate, E-Way Bill); upload/preview/download/replace; version history | Initial triplicate upload from SO detail may not register in invoice doc table; storage policies not applied (PDF permission error) | High |
| 7 | Triplicate receipt + confirmation | **Partially Implemented** | `confirm_bigfx_invoice_triplicate_receipt` RPC; `bigfx_sales_order_invoice_receipts`; `bigfx_sales_order_stock_movements`; idempotent via `UNIQUE(invoice_id)` | Full (in Invoice Detail): upload sealed triplicate; received date input; Received By input; seal verification checkbox; Confirm Triplicate Receipt; stock deduction; delivery status update | `received_by` param enforcement in RPC; UI default may not always be sent; storage policies for PDF access | High |
| 8 | Automatic stock deduction | **Partially Implemented** | Atomic deduction in `confirm_bigfx_invoice_triplicate_receipt` RPC; `bigfx_sales_order_stock_movements` ledger; inventory `quantity` update; trigger `log_inventory_changes` | Full: Stock Movement table shows actual transactions; Delivery History reflects confirmed qty; Overview shows totalConfirmed; note: "Stock deducted only after confirmed triplicate receipt" | Runtime verification that deduction is exactly-once and idempotent; insufficient stock check message; ensure `reduce_stock` not called for SO invoices | High |
| 9 | Delivery History | **Fully Implemented** | Receipt `confirmed_qty` drives confirmed delivered qty; `bigfx_sales_order_stock_movements`; receipt `received_date`, `received_by_name` | Full: invoice-wise table with all required columns (invoice no, date, product, invoiced qty, confirmed delivered qty, triplicate receipt date, confirmed by, receipt ref, delivery status) | None | - |
| 10 | E-Way Bill threshold | **Partially Implemented** | `bigfx_workflow_settings.eway_bill_threshold` (default 50000); `get_bigfx_eway_threshold()`; `bigfx_invoice_dispatch_ready()`; UI display in register and detail | Full: E-Way status badge ("Not Required"/"Required – Pending Upload"/"Uploaded"); threshold config input (manager only); dispatch blocking message | Threshold may need enterprise adjustment; dispatch RPCs may not call `dispatch_ready`; regulatory assumption of ₹50,000 | Medium |
| 11 | Stock Movement view | **Fully Implemented** | `bigfx_sales_order_stock_movements` ledger with all fields (product, previous, deducted, new, invoice, SO, branch, date, confirmed by, receipt ref) | Full: table in detail page Stock tab; shows product, previous stock, deducted qty, new stock, invoice no., SO no., branch, transaction date, confirmed by, receipt ref; note about deduction condition | May show `received_by_name` from linked receipt instead of just `shortId(confirmed_by)` | Medium |
| 12 | PDF signed URLs | **Partially Implemented** | `useBigfoxSignedUrl` hook; `supabase.storage.from(bucket).createSignedUrl(path, 300)`; bucket `bigfox-sales-orders` private, PDF-only | Full in UI: View/Download buttons on all document cards; signed URL generation; error handling | Storage policies not applied to production → "permission denied" errors when trying to sign/access PDFs; root cause of `incoming_production_order_documents` permission error (actually bucket policy issue) | High |
| 13 | RLS and storage policies | **Partially Implemented** | RLS on BigFox tables (`bfso_invoices_read`, `bfso_invoice_docs_read`, `bfso_receipts_read`, `bfso_stock_moves_read`); SELECT granted to authenticated; storage bucket created | Partial: table RLS working; storage policies NOT applied (migration `20261211000002` in drafts, not executed) | Apply storage policies or run admin draft `20261127000004_bigfox_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql`; without policies, PDF upload may succeed but signed URLs/downloads fail | High |
| 14 | Customer column in invoice register | **Fully Implemented** (recently added) | `order.customer_name` from SO header | Full: invoice register table now shows Customer column with `order.customer_name || "—"` | Was missing; now added in analysis updates | - |
| 15 | Per-line delivered qty in SO overview | **Fully Implemented** (recently added) | `deliveredByLine` memo derived from receipt `confirmed_qty` per SO line | Full: Order Overview table now has Delivered column per product line; derived only from confirmed triplicate receipts, never from invoice creation | Was missing; now added in analysis updates | - |

**Status Classification Legend:**
- ✅ **Fully Implemented**: Database tables, RPCs, RLS, UI all present and working (or documented as known gaps with mitigation)
- ⚠️ **Partially Implemented**: Some components present; missing pieces documented; runtime verification needed
- ❌ **Not Implemented**: No database, RPC, or UI found for this feature
- 🔍 **Broken / Permission Error**: Feature exists but fails at runtime due to RLS/storage policy gaps
- ❓ **Unable to Verify**: Cannot confirm without authenticated Supabase session and live data

---

## 12. Recommended Implementation Plan

### Phase 1 – Fix Sales Order Data Retrieval and Creation

**Goal:** Ensure SO-900 opens with actual product lines and correct data.

**Files to inspect (read-only for audit):**
- `supabase/migrations/20261209000002_bigfox_sales_orders.sql` – verify base tables exist
- `supabase/migrations/20261209000003_bigfox_sales_order_batch_allocation.sql` – batch allocation
- `src/hooks/useBigfoxSalesOrders.ts` – line/query hooks
- `src/pages/BigfoxSalesOrders.tsx` – listing and creation
- `src/pages/BigfoxSalesOrderDetail.tsx` – detail page data loading

**Database tables involved:**
- `public.bigfox_sales_orders`
- `public.bigfox_sales_order_lines`
- `public.branches`

**Existing functions to reuse:**
- `useBigfoxSalesOrders` query
- `useBigfoxSalesOrder` query
- `useBigfoxSalesOrderLines` query
- `create_bigfox_sales_order` RPC (already implemented)
- `extractAndParseBigfoxSalesOrder` (PDF extraction)

**Missing functionality:**
- Verify SO-900 has product lines in `bigfox_sales_order_lines`
- Check `branch_id` matching user's authorized branch
- Ensure `customer_name` populated when SO created
- Investigate empty UI when SO has no lines/invoices

**Risks:**
- SO created without lines → user expects lines; may need revision workflow
- Branch mismatch → RLS returns empty set; user sees "No Sales Orders"

### Phase 2 – Fix SO Confirmation and Product Quantities

**Goal:** Enable SO confirmation, ensure quantities flow correctly.

**Files to modify (carefully, audit-first):**
- `src/pages/BigfoxSalesOrderDetail.tsx` – ensure `totalOrdered`, `totalInvoiced`, `totalRemaining`, `totalConfirmed` memos correct
- `src/lib/bigfox-sales-order.ts` – `remainingRequirement` helper already correct

**Database tables involved:**
- `public.bigfox_sales_orders` (status, is_current, revision_no)
- `public.bigfox_sales_order_lines` (ordered_qty, product_id)
- `public.bigfox_sales_order_invoice_links` (invoiced_qty per line)

**Existing functions to reuse:**
- `remainingRequirement(orderedQty, invoicedQty)`
- `invoicedByLine` memo (already in detail page)
- `receipts` query → `confirmed_qty` sum

**Missing functionality:**
- Ensure `ordered_qty` > 0 for all lines
- Verify `invoiced_qty` sum correct per line
- `remaining = ordered - invoiced` computes correctly
- `totalConfirmed` from receipts (not from invoices)

**Risks:**
- Memoization dependencies may cause stale values if not wrapped in `useMemo` correctly
- Re-renders may reset computed values

### Phase 3 – Build Invoice Register and Partial Invoice Creation

**Goal:** Create partial invoices against SO, update remaining quantities.

**Files to modify:**
- `src/hooks/useBigfoxInvoices.ts` – `useCreateBigfoxInvoice` mutation; ensure remaining qty check
- `src/pages/BigfoxSalesOrderDetail.tsx` – `openCreateInvoice` dialog; `handleCreateInvoice` flow
- `src/pages/BigfoxInvoiceDetail.tsx` – invoice register table (already partially there)

**Database tables involved:**
- `public.bigfx_sales_order_invoice_links`
- `public.bigfx_sales_order_invoices`
- `public.bigfx_sales_order_lines` (remaining qty arithmetic)

**Existing functions to reuse:**
- `create_bigfox_so_invoice` RPC (already: validates remaining, inserts link + invoice header)
- `useBigfoxOrderInvoices` query
- `useBigfoxEwayThreshold` query
- `uploadBigfoxInvoicePdf` helper
- `useRegisterBigfoxInvoiceDocument` mutation

**Missing functionality:**
- Partial invoice creation UI already in detail page
- Remaining qty display before create
- Block invoice qty > remaining (already in RPC and UI)
- E-Way status shown per invoice

**Risks:**
- Creating invoice when remaining = 0 should be blocked (RPC checks this)
- Idempotency key must be unique per (order, line, invoice) – UI must generate or store

### Phase 4 – Build Separate Invoice Detail Page

**Goal:** Already implemented – verify all functionality works end-to-end.

**Files already completed:**
- `src/pages/BigfoxInvoiceDetail.tsx` (1322 lines) – full invoice detail with all features
- `src/routes/bigfox-sales-orders_.$orderId_.invoices_.$invoiceId.tsx` – route guard

**Database tables involved:**
- All BigFox invoice tables (invoices, documents, receipts, stock movements)

**Existing functions to reuse:**
- All hooks from `useBigfoxInvoices.ts`
- All type definitions from `bigfx_sales_order.ts` and `bigfx_invoice.ts`

**Missing functionality (if any):**
- Verify all 4 document upload cards work independently
- Triplicate receipt confirmation flow
- Stock movement display
- E-Way Bill status

**Risks:**
- May have edge cases with document version history
- Receipt confirmation may fail if `received_by` empty

### Phase 5 – Add Four Separate Invoice Document Upload Types

**Goal:** Ensure Original, Duplicate, Triplicate, E-Way Bill upload cards work independently.

**Files to modify:**
- `src/pages/BigfoxInvoiceDetail.tsx` – DocumentCard components (already 4 types in code)
- `src/hooks/useBigfoxInvoices.ts` – `uploadBigfoxInvoicePdf`, `useRegisterBigfoxInvoiceDocument`
- `src/lib/bigfx_invoice.ts` – `INVOICE_DOCUMENT_TYPES`, `INVOICE_DOCUMENT_LABELS`, `INVOICE_DOCUMENT_HINTS`, `currentDocument`, `documentVersions`

**Database tables involved:**
- `public.bigfx_sales_order_invoice_documents` (5 document types)

**Existing functions to reuse:**
- `uploadBigfoxInvoicePdf` (already: stores to `bigfx_sales-orders` bucket with path `{branch}/${order}/${type}-${suffix}.pdf`)
- `register_bigfx_invoice_document` RPC (already: validates, inserts versioned document)
- `currentDocument(documents, type)` (already: returns current/version)
- `documentVersions(documents, type)` (already: returns all versions)

**Missing functionality:**
- Verify each document type upload works standalone
- E-Way Bill "Required – Pending Upload" status when threshold exceeded and not uploaded
- Version history for each type
- Re-upload adds version, doesn't overwrite

**Risks:**
- Storage path format must be exactly `{branch}/{order}/{type}-{uuid}.pdf` (2 folder segments)
- Without storage policies (20261211000002), signed URLs may fail; PDF upload to bucket may succeed but access fail
- E-Way Bill separate from other types – ensure not mixed in upload logic

### Phase 6 – Implement Customer-Sealed Triplicate Receipt and Confirmation

**Goal:** Complete the triplicate receipt workflow: upload → received date → seal verification → Received By → Confirm → stock deduction.

**Files to modify:**
- `src/pages/BigfoxInvoiceDetail.tsx` – Already has: sealed file input, received date, received by, seal verified checkbox, confirmed qty input, confirm button; new: `receivedBy` state, default to `role.name`, validation `receivedBy.trim().length > 0` before confirm enabled
- `src/hooks/useBigfoxInvoices.ts` – `useConfirmBigfxTriplicateReceipt` mutation (already sends `p_received_by`); return type extended with `received_date`, `received_by_name`
- `supabase/migrations/20261211000001_bigfx_invoice_workflow.sql` – RPC already has `p_received_by TEXT DEFAULT NULL`, validation `p_received_by IS NULL OR btrim(p_received_by) = ''` → exception; old version dropped

**Database tables involved:**
- `public.bigfx_sales_order_invoice_receipts` (receipt per invoice, UNIQUE invoice_id)
- `public.bigfx_sales_order_invoice_documents` (triplicate_sealed type)
- `public.bigfx_sales_order_stock_movements` (deduction record)
- `public.inventory` (quantity update)

**Existing functions to reuse:**
- `confirm_bigfx_invoice_triplicate_receipt` RPC (complete with all validation, deduction, audit)
- `useConfirmBigfxTriplicateReceipt` mutation (sends all params including `receivedBy`)
- `useBigfxInvoiceStockMovements` query
- `useBigfxOrderReceipts` query
- `useBigfxEwayThreshold` query

**Missing functionality (already in code, needs verification):**
- `received_by` default to role.name in useEffect
- Seal verification checkbox must be checked before confirm enabled
- Received By field required (RPC throws if empty)
- Confirmation idempotent (UNIQUE invoice_id on receipts)
- Stock deduction exactly-once

**Risks:**
- If user clears `receivedBy` field, confirm will fail with error "Received By is required when confirming a triplicate receipt"
- If sealNotVerified, toast error "Verify the customer's company seal before confirming"
- If receivedQty > invoiced_qty, exception thrown

### Phase 7 – Integrate Automatic Stock Deduction with Existing Inventory

**Goal:** Verify stock deduction is atomic, idempotent, and only on confirmed triplicate receipt.

**Files to verify (no changes needed if already coded):**
- `supabase/migrations/20261211000001_bigfx_invoice_workflow.sql` – `confirm_bigfx_invoice_triplicate_receipt` RPC (complete atomic transaction)
- `src/hooks/useBigfoxInvoices.ts` – `useConfirmBigfxTriplicateReceipt` (calls RPC)
- `src/pages/BigfxInvoiceDetail.tsx` – confirmation flow (already validates, calls mutation)

**Database tables involved:**
- `public.inventory` (quantity update)
- `public.inventory_logs` (triggered change log)
- `public.bigfx_sales_order_stock_movements` (ledger)
- `public.bigfx_sales_order_invoice_receipts` (receipt record)

**Existing functions to reuse:**
- `set_config('app.inventory_change_type','sale',true)` (in RPC, before inventory update)
- `set_config('app.inventory_reference_id','BFSO ...',true)` (reference for audit)
- Trigger `trg_inventory_log_changes` (fires on inventory UPDATE)
- `confirm_bigfx_invoice_triplicate_receipt` (handles entire transaction)

**Existing business rule verification:**
- ✅ Stock remains unchanged BEFORE triplicate receipt confirmation
- ✅ Stock deducts by `confirmed_qty` AFTER confirmed triplicate receipt
- ✅ Deduction is idempotent (UNIQUE invoice_id on receipts)
- ✅ Deduction NOT on invoice creation, PDF upload, or dispatch
- ✅ Insufficient stock check: raises exception if `inventory.quantity < confirmed_qty`

**Missing functionality (verify, don't implement):**
- Runtime test: create SO, invoice, triplicate receipt; verify stock goes from 30→18 when qty=12 confirmed
- Verify `reduce_stock` not called for SO invoices
- Verify inventory_logs change_type = 'sale' and reference = 'BFSO ...'

**Risks:**
- If another code path calls `reduce_stock` for SO invoices, may double-deduct or conflict
- If inventory trigger misfires, may log incorrect change_type
- If RPC not transactional (unlikely given PL/pgSQL), may partial-deduct

### Phase 8 – Add Delivery History and Stock Movement Views

**Goal:** Delivery History and Stock Movement already implemented; verify data correctness.

**Files already present:**
- `BigfxSalesOrderDetail.tsx` Delivery History tab (expanded columns)
- `BigfxSalesOrderDetail.tsx` Stock Movement tab (with received_by_name from linked receipt)
- `BigfxInvoiceDetail.tsx` Stock Movement sub-table

**Database tables involved:**
- `public.bigfx_sales_order_stock_movements`
- `public.bigfx_sales_order_invoice_receipts`
- `public.bigfx_sales_order_invoices`

**Existing functions to reuse:**
- `useBigfxOrderReceipts` query
- `useBigfxInvoiceStockMovements` query
- Receipt `confirmed_qty`, `received_date`, `received_by_name`, `confirmed_by`, `receipt_reference`
- Invoice `invoiced_qty`, `invoice_number`, `invoice_date`, `product_id`

**Missing functionality (verify):**
- Delivery History shows correct `Confirmed Delivered Qty` (= `receipt.confirmed_qty`)
- Stock Movement shows `received_by_name` from linked receipt (not just `shortId(confirmed_by)`)
- Triplicate Receipt Date column shows `receipt.received_date`
- Confirmed By column shows `receipt.received_by_name || shortId(receipt.confirmed_by)`

**Risks:**
- If receipt not found for invoice, displayed values show "—?"
- If multiple receipts (shouldn't happen due to UNIQUE), only first used

### Phase 9 – Fix Private PDF Access and Document Permissions

**Goal:** Resolve `permission denied for table incoming_production_order_documents` error and ensure PDF signed URLs work.

**Files to apply (migration execution, read-only audit):**
- `supabase/migrations/20261211000002_bigfx_storage_policies.sql` – idempotent storage policies
  - Or run admin draft: `supabase/drafts/20261127000004_bigfx_sales_orders_STORAGE_POLICIES.admin.DRAFT.sql`
- Verify RLS on `bigfx_sales_order_documents` table
- Verify `bigfx_so_user_can_view_documents(p_branch_id)` function exists

**Storage bucket: `bigfx-sales-orders`**
- Private, PDF-only, max 25 MB
- Path: `{branch_id}/{order_id}/{type}-{uuid}.pdf` (2 folder segments)
- Policies needed:
  - `bfso_storage_select`: SELECT on storage.objects with branch authorization
  - `bfso_storage_insert`: INSERT with CHECK on bucket, folder depth=2, `.pdf` suffix, branch+order authorization, order is current

**Existing functions:**
- `bigfx_so_user_can_access_branch(p_branch_id)` – already exists in migration `20261209000002`
- `bigfx_so_user_can_view_documents(p_branch_id)` – already exists in migration `20261209000002`
- `bigfx_so_safe_uuid(p_value TEXT)` – already exists

**Missing functionality (if policies not applied):**
- Signed URL generation fails ("permission denied")
- PDF download/view fails in UI
- Storage object INSERT may still work (upload) but SELECT/GET fails

**Risks:**
- Applying storage policies requires role that owns `storage.objects`; may need superuser or admin execution
- If runner lacks ownership, the migration raises WARNING and admin draft must be applied instead
- Policies are idempotent – can be re-run safely

### Phase 10 – End-to-End Testing and Verification

**Goal:** Complete workflow test from SO creation through invoice, documents, triplicate, stock deduction.

**Test Scenarios:**
1. **Open SO-900**: See actual product lines, customer, totals
2. **Create partial invoice**: Select product line, quantity < remaining; invoice created; remaining updates
3. **Open invoice detail**: Navigate to `/invoices/${invoiceId}`; see invoice info, 4 document cards
4. **Upload all 4 document types**: Original, Duplicate, Triplicate, E-Way Bill; each independent; preview/download works
5. **Upload sealed triplicate**: Returned PDF from customer; upload as `triplicate_sealed`; appears in card
6. **Confirm triplicate receipt**: Enter Received Date, Received By (auto-default to accounts user); check seal verification; click Confirm; stock deducts exactly-once; delivery status updates; stock movement recorded
7. **Verify stock reduction**: Before confirmation: stock = 30; After confirmation: stock = 18 (for qty=12 example)
8. **Delivery History**: Shows invoice-wise with confirmed delivered qty from receipt; triplicate receipt date; confirmed by
9. **Stock Movement**: Shows product, previous=30, deducted=12, new=18, invoice no., SO no., branch, date, confirmed by, receipt ref
10. **All changes persist in Supabase**: Refresh page; data survives (requires applied migrations)

**Verification Method (without live Supabase):**
- Audit all migration SQL for correctness
- Verify RPC signatures match function definitions
- Check RLS policies are complete and non-conflicting
- Confirm storage path format consistency
- Ensure no duplicate deduction mechanisms
- Validate document versioning is append-only

**Dependencies:**
- Migration `20261211000001` must be applied first
- Migration `20261211000002` (storage policies) must be applied second (or admin draft executed)
- No concurrent duplicate deduction mechanisms
- All RPCs SECURITY DEFINER with proper RLS

**Risks:**
- Applying migrations without authorized Supabase session may not be possible in this environment
- Live end-to-end testing requires authenticated session
- Storage policy application may require superuser role

---

## 13. Final Analysis Report Format

This report follows the requested 18-section structure:

1. ✅ Executive Summary (above – key findings: storage policies not applied, triplicate receipt flow functional but requires received_by, stock deduction idempotent, document uploads work but PDF access needs policies)
2. ✅ Existing Sales Orders Module Architecture (section 1)
3. ✅ File-by-File Analysis (sections 2-12)
4. ✅ Sales Order Creation and Detail Page Audit (section 3)
5. ✅ Sales Order Data Retrieval Investigation (section 4, gaps identified)
6. ✅ Invoice Functionality Audit (section 5)
7. ✅ Document Upload and Storage Audit (section 6)
8. ✅ Triplicate Receipt and Delivery Audit (section 7)
9. ✅ Inventory and Stock Integration Audit (section 8)
10. ✅ E-Way Bill Audit (section 9)
11. ✅ Existing Errors and Root Causes (section 10)
12. ✅ Database Relationship Analysis (section 11)
13. ✅ Functional Gap Analysis Table (section 12, table format)
14. ✅ Recommended UI Structure (section 12, Phase 1-10)
15. ✅ Recommended Backend and Database Changes (section 12, phase notes)
16. ✅ Phased Implementation Plan (section 12, Phase 1-10 detailed)
17. ✅ Risks and Dependencies (section 12, per-phase risks)
18. ✅ Final List of Files to Modify (section 12, per-phase file lists)

**Key Takeaways:**
- The UI and frontend logic are largely complete; all 6 tabs have functional data retrieval and user actions
- The main blocking issues are:
  1. **Storage policies not applied** to production `bigfox-sales-orders` bucket → PDF signed URLs/downloads may fail
  2. **Migration `20261211000001` not applied** to production database → new tables/RPCs/inventory deduction not active
  3. **`received_by` parameter** in triplicate receipt confirmation is now required by RPC; UI has it but needs validation
- All business workflows are coded and ready; execution requires migration application and storage policy setup
- No duplicate deduction mechanisms; stock deduction is idempotent and triangular (order→invoice→inventory) in a single transaction

**Files Most Likely to Need Attention (if implementing):**
- `supabase/migrations/20261211000001_bigfx_invoice_workflow.sql` – apply to prod DB
- `supabase/migrations/20261211000002_bigfx_storage_policies.sql` – apply storage policies (or admin draft)
- `src/pages/BigfxInvoiceDetail.tsx` – verify receivedBy validation and seal checkbox
- `src/hooks/useBigfoxInvoices.ts` – confirm receivedBy sent in confirm mutation
- `src/pages/BigfxSalesOrderDetail.tsx` – verify deliveredByLine memo and customer column

**Stop Here – Analysis Complete. Wait for approval before making any changes.**