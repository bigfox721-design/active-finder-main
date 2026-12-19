import test from "node:test";
import assert from "node:assert/strict";
import {
  authorizeIncomingPoDocumentAction,
  buildIncomingPoCustomerCreateOutcome,
  buildIncomingPoDocumentRegistrationPayload,
  buildIncomingPoOrderDeleteOutcome,
  buildIncomingPoStoragePath,
  canCreateIncomingPoCustomer,
  canDeleteIncomingPoOrder,
  canRemoveUnregisteredIncomingPoUpload,
  canUploadPdfForStatus,
  classifyIncomingPoDeleteOutcome,
  describeIncomingPoVerificationStatus,
  getIncomingPoVerificationState,
  groupPrimaryIncomingPoDocumentsByOrder,
  inspectIncomingPoPdfBytes,
  isIncomingPoStorageObjectReferenced,
  isValidIncomingPoStoragePath,
  parseIncomingPoStoragePath,
  sanitizeIncomingPoFileName,
  selectIncomingPoOrderStoragePathsToDelete,
  selectPrimaryIncomingPoDocument,
  selectUnreferencedIncomingPoObjectPaths,
  toIncomingPoPdfView,
  toIncomingPoSafeDocument,
} from "../src/lib/incoming-po-workflow.ts";

const BRANCH_A = "11111111-1111-4111-8111-111111111111";
const BRANCH_B = "22222222-2222-4222-8222-222222222222";
const ORDER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FILE_UUID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const orderA = (status: string) => ({ id: ORDER_A, branch_id: BRANCH_A, status });
const orderB = (status: string) => ({ id: ORDER_B, branch_id: BRANCH_B, status });
const docA = { id: DOC_A, order_id: ORDER_A, branch_id: BRANCH_A };

test("Manager and User can upload to Draft and Confirmed orders", () => {
  for (const role of ["manager", "user"]) {
    for (const status of ["draft", "confirmed"]) {
      const decision = authorizeIncomingPoDocumentAction({
        action: "upload",
        role,
        order: orderA(status),
        hasBranchAccess: true,
      });
      assert.equal(decision.allowed, true, `${role} upload ${status}`);
    }
  }
});

test("Accounts cannot upload, replace or delete PDFs", () => {
  for (const action of ["upload", "delete"] as const) {
    const decision = authorizeIncomingPoDocumentAction({
      action,
      role: "accounts",
      order: orderA("confirmed"),
      document: docA,
      hasBranchAccess: true,
    });
    assert.equal(decision.allowed, false, action);
    if (!decision.allowed) assert.equal(decision.code, "FORBIDDEN");
  }
});

test("Uploads are rejected for Rejected orders and unsupported roles", () => {
  const rejected = authorizeIncomingPoDocumentAction({
    action: "upload",
    role: "manager",
    order: orderA("rejected"),
    hasBranchAccess: true,
  });
  assert.equal(rejected.allowed, false);
  if (!rejected.allowed) assert.equal(rejected.code, "INVALID_STATUS");

  const unknownRole = authorizeIncomingPoDocumentAction({
    action: "upload",
    role: "viewer",
    order: orderA("draft"),
    hasBranchAccess: true,
  });
  assert.equal(unknownRole.allowed, false);
  if (!unknownRole.allowed) assert.equal(unknownRole.code, "FORBIDDEN");
});

test("Accounts can view PDFs for every order status", () => {
  for (const status of ["draft", "confirmed", "rejected"]) {
    const decision = authorizeIncomingPoDocumentAction({
      action: "view",
      role: "accounts",
      order: orderA(status),
      document: docA,
      hasBranchAccess: true,
    });
    assert.equal(decision.allowed, true, status);
  }
});

test("Viewing rejects a document that belongs to another order", () => {
  const decision = authorizeIncomingPoDocumentAction({
    action: "view",
    role: "accounts",
    order: orderA("confirmed"),
    document: { ...docA, order_id: ORDER_B },
    hasBranchAccess: true,
  });
  assert.equal(decision.allowed, false);
  if (!decision.allowed) assert.equal(decision.code, "DOCUMENT_MISMATCH");
});

test("isMissingColumnError detects SQLSTATE 42703", () => {
  assert.equal(isMissingColumnError({ code: "42703", message: null }), true);
  assert.equal(isMissingColumnError({ code: null, message: "column sent_at does not exist" }), true);
  assert.equal(isMissingColumnError({ code: "42P02", message: "column sent_at does not exist" }), true);
  assert.equal(isMissingColumnError({ code: "42703", message: "some other error" }), true);
  assert.equal(isMissingColumnError(null), false);
  assert.equal(isMissingColumnError(undefined), false);
  assert.equal(isMissingColumnError({ code: "23505", message: "duplicate key" }), false);
});

test("formatIncomingPoDuplicateContentMessage with PO number", () => {
  const withNumber = formatIncomingPoDuplicateContentMessage("CNIPO2627-001266");
  assert.match(withNumber, /production order CNIPO2627-001266/);
  assert.match(withNumber, /cannot be attached/);

  const withTrimmed = formatIncomingPoDuplicateContentMessage("  CNIPO2627-001266  ");
  assert.match(withTrimmed, /production order CNIPO2627-001266/);
});

test("formatIncomingPoDuplicateContentMessage without PO number", () => {
  const withoutNumber = formatIncomingPoDuplicateContentMessage(undefined);
  assert.match(withoutNumber, /already attached to another production order/);
  assert.match(withoutNumber, /cannot be attached/);

  const withEmpty = formatIncomingPoDuplicateContentMessage("");
  assert.match(withEmpty, /already attached to another production order/);
});
  for (const role of ["manager", "user"]) {
    for (const status of ["draft", "confirmed"]) {
      const decision = authorizeIncomingPoDocumentAction({
        action: "delete",
        role,
        order: orderA(status),
        document: docA,
        hasBranchAccess: true,
      });
      assert.equal(decision.allowed, true, `${role} delete ${status}`);
    }
  }
});

test("Unauthorized deletion is denied", () => {
  const accounts = authorizeIncomingPoDocumentAction({
    action: "delete",
    role: "accounts",
    order: orderA("confirmed"),
    document: docA,
    hasBranchAccess: true,
  });
  assert.equal(accounts.allowed, false);

  const otherBranch = authorizeIncomingPoDocumentAction({
    action: "delete",
    role: "manager",
    order: orderB("confirmed"),
    document: docA,
    hasBranchAccess: true,
  });
  assert.equal(otherBranch.allowed, false);
  if (!otherBranch.allowed) assert.equal(otherBranch.code, "DOCUMENT_MISMATCH");

  const wrongDocument = authorizeIncomingPoDocumentAction({
    action: "delete",
    role: "manager",
    order: orderA("confirmed"),
    document: { ...docA, order_id: ORDER_B },
    hasBranchAccess: true,
  });
  assert.equal(wrongDocument.allowed, false);

  const noDocument = authorizeIncomingPoDocumentAction({
    action: "delete",
    role: "manager",
    order: orderA("confirmed"),
    document: null,
    hasBranchAccess: true,
  });
  assert.equal(noDocument.allowed, false);
  if (!noDocument.allowed) assert.equal(noDocument.code, "DOCUMENT_NOT_FOUND");
});

test("Branch isolation denies every action when branch access is missing", () => {
  for (const action of ["view", "upload", "delete"] as const) {
    const decision = authorizeIncomingPoDocumentAction({
      action,
      role: "manager",
      order: orderA("confirmed"),
      document: docA,
      hasBranchAccess: false,
    });
    assert.equal(decision.allowed, false, action);
    if (!decision.allowed) assert.equal(decision.code, "BRANCH_FORBIDDEN");
  }
});

test("Re-upload is permitted after the PDF was deleted", () => {
  assert.equal(canUploadPdfForStatus("draft"), true);
  assert.equal(canUploadPdfForStatus("confirmed"), true);
  assert.equal(canUploadPdfForStatus("rejected"), false);

  const decision = authorizeIncomingPoDocumentAction({
    action: "upload",
    role: "user",
    order: orderA("confirmed"),
    document: null,
    hasBranchAccess: true,
  });
  assert.equal(decision.allowed, true);
});

test("Registration payload includes order and branch ids for insert and re-upload", () => {
  const path = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, FILE_UUID);
  const sha256 = "a".repeat(64);
  const uploadedAt = "2026-12-07T10:00:00.000Z";
  const payload = buildIncomingPoDocumentRegistrationPayload({
    order: orderA("draft"),
    storageBucket: "incoming-production-orders",
    storagePath: path,
    fileName: "PO.pdf",
    sizeBytes: 1234,
    sha256,
    uploadedBy: "99999999-9999-4999-8999-999999999999",
    uploadedAt,
  });

  // Both composite-FK/NOT NULL columns must be present on every upload,
  // including the first upload and a re-upload after deletion.
  assert.equal(payload.order_id, ORDER_A);
  assert.equal(payload.branch_id, BRANCH_A);
  assert.equal(payload.storage_path, path);
  assert.equal(payload.storage_bucket, "incoming-production-orders");
  assert.equal(payload.file_name, "PO.pdf");
  assert.equal(payload.mime_type, "application/pdf");
  assert.equal(payload.size_bytes, 1234);
  assert.equal(payload.sha256, sha256);
  assert.equal(payload.is_primary, true);
  assert.equal(payload.uploaded_by, "99999999-9999-4999-8999-999999999999");
  assert.equal(payload.uploaded_at, uploadedAt);
  assert.equal(payload.verification_status, "verified");
  assert.equal(payload.verified_at, uploadedAt);
  assert.equal(payload.verified_sha256, sha256);
});

test("Failed-upload cleanup never removes a still-referenced object", () => {
  const bucket = "incoming-production-orders";
  const path = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, FILE_UUID);
  const otherPath = buildIncomingPoStoragePath(BRANCH_A, ORDER_B, FILE_UUID);

  assert.equal(
    canRemoveUnregisteredIncomingPoUpload({
      bucket,
      path,
      references: [{ storage_bucket: bucket, storage_path: path }],
    }),
    false,
  );
  assert.equal(
    canRemoveUnregisteredIncomingPoUpload({
      bucket,
      path,
      references: [{ storage_bucket: bucket, storage_path: otherPath }],
    }),
    true,
  );
  assert.equal(canRemoveUnregisteredIncomingPoUpload({ bucket, path, references: [] }), true);
  // A failed reference lookup must never be treated as "safe to delete".
  assert.equal(canRemoveUnregisteredIncomingPoUpload({ bucket, path, references: null }), false);

  assert.equal(
    isIncomingPoStorageObjectReferenced(
      [{ storage_bucket: bucket, storage_path: path }],
      bucket,
      path,
    ),
    true,
  );
});

test("Superseded path cleanup skips paths that surviving rows still reference", () => {
  const bucket = "incoming-production-orders";
  const pathA = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, FILE_UUID);
  const pathB = buildIncomingPoStoragePath(BRANCH_B, ORDER_B, FILE_UUID);

  const removable = selectUnreferencedIncomingPoObjectPaths(
    [pathA, pathB, pathA, ""],
    [{ storage_bucket: bucket, storage_path: pathB }],
    bucket,
  );
  assert.deepEqual(removable, [pathA]);
  assert.deepEqual(selectUnreferencedIncomingPoObjectPaths([pathA], [], bucket), [pathA]);
});

test("Only a primary document is treated as the active PDF", () => {
  const base = {
    id: "primary-doc",
    order_id: ORDER_A,
    branch_id: BRANCH_A,
    file_name: "primary.pdf",
    mime_type: "application/pdf",
    size_bytes: 10,
    is_primary: true,
    verification_status: "verified",
    uploaded_at: null,
    created_at: null,
  };
  const primary = base;
  const legacy = { ...base, id: "legacy-doc", is_primary: false };

  assert.equal(selectPrimaryIncomingPoDocument([legacy, primary])?.id, "primary-doc");
  assert.equal(selectPrimaryIncomingPoDocument([legacy]), null);
  assert.equal(selectPrimaryIncomingPoDocument([]), null);

  const grouped = groupPrimaryIncomingPoDocumentsByOrder([legacy, primary]);
  assert.equal(grouped.get(ORDER_A)?.id, "primary-doc");
  assert.equal(grouped.size, 1);

  const legacyOnly = groupPrimaryIncomingPoDocumentsByOrder([legacy]);
  assert.equal(legacyOnly.has(ORDER_A), false);
});

test("A missing is_primary flag is never promoted to the active PDF", () => {
  const safe = toIncomingPoSafeDocument({
    id: DOC_A,
    order_id: ORDER_A,
    branch_id: BRANCH_A,
    file_name: "PO.pdf",
    mime_type: "application/pdf",
    size_bytes: 1234,
    verification_status: "verified",
  });
  assert.equal(safe.is_primary, false);
  assert.equal(selectPrimaryIncomingPoDocument([safe]), null);
});

test("Verification badge never labels pending or failed PDFs as verified", () => {
  assert.equal(getIncomingPoVerificationState("verified"), "verified");
  assert.equal(getIncomingPoVerificationState("VERIFIED"), "verified");
  assert.equal(getIncomingPoVerificationState("pending"), "pending");
  assert.equal(getIncomingPoVerificationState("failed"), "failed");
  assert.equal(getIncomingPoVerificationState(null), "pending");
  assert.equal(getIncomingPoVerificationState(undefined), "pending");
  assert.equal(getIncomingPoVerificationState(""), "pending");
  assert.equal(getIncomingPoVerificationState("skipped"), "pending");

  const pending = describeIncomingPoVerificationStatus("pending");
  assert.equal(pending.state, "pending");
  assert.match(pending.label, /pending/i);
  assert.equal(/verified pdf/i.test(pending.label), false);

  const failed = describeIncomingPoVerificationStatus("failed");
  assert.equal(failed.state, "failed");
  assert.match(failed.label, /failed/i);
  assert.equal(/verified pdf/i.test(failed.label), false);

  const verified = describeIncomingPoVerificationStatus("verified");
  assert.equal(verified.state, "verified");
  assert.equal(verified.label, "Verified PDF");
});

test("Storage paths are server-shaped and validated", () => {
  const path = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, FILE_UUID);
  assert.equal(path, `${BRANCH_A}/${ORDER_A}/${FILE_UUID}.pdf`);
  assert.equal(isValidIncomingPoStoragePath(path, BRANCH_A, ORDER_A), true);
  assert.equal(isValidIncomingPoStoragePath(path, BRANCH_B, ORDER_A), false);
  assert.equal(isValidIncomingPoStoragePath(path, BRANCH_A, ORDER_B), false);
  assert.equal(parseIncomingPoStoragePath(path)?.fileName, `${FILE_UUID}.pdf`);

  assert.equal(parseIncomingPoStoragePath(`${BRANCH_A}/${ORDER_A}/not-a-uuid.pdf`), null);
  assert.equal(parseIncomingPoStoragePath(`${BRANCH_A}/${ORDER_A}/../${FILE_UUID}.pdf`), null);
  assert.equal(parseIncomingPoStoragePath(`${BRANCH_A}/${ORDER_A}/${FILE_UUID}.txt`), null);
});

test("File names are sanitized for display and downloads", () => {
  assert.equal(sanitizeIncomingPoFileName("C:\\temp\\PO#1.pdf"), "PO_1.pdf");
  assert.equal(sanitizeIncomingPoFileName("../../invoice.pdf"), "invoice.pdf");
  assert.equal(sanitizeIncomingPoFileName("   "), "production-order.pdf");
  assert.equal(sanitizeIncomingPoFileName("order.PDF"), "order.pdf");
});

test("PDF bytes are verified from the stored object, not client metadata", async () => {
  const encoder = new TextEncoder();
  const valid = encoder.encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  const result = await inspectIncomingPoPdfBytes(valid);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.sizeBytes, valid.length);
    assert.match(result.sha256, /^[0-9a-f]{64}$/);
  }

  const invalid = await inspectIncomingPoPdfBytes(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]));
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.reason, "NOT_PDF");

  const empty = await inspectIncomingPoPdfBytes(new Uint8Array());
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.reason, "EMPTY");

  const tooLarge = await inspectIncomingPoPdfBytes(
    Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]),
    4,
  );
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) assert.equal(tooLarge.reason, "TOO_LARGE");
});

test("Safe document metadata never includes storage paths, buckets or actor ids", () => {
  const safe = toIncomingPoSafeDocument({
    id: DOC_A,
    order_id: ORDER_A,
    branch_id: BRANCH_A,
    file_name: "PO.pdf",
    mime_type: "application/pdf",
    size_bytes: 1234,
    is_primary: true,
    verification_status: "verified",
    uploaded_at: "2026-12-07T10:00:00.000Z",
    created_at: "2026-12-07T10:00:00.000Z",
    storage_bucket: "incoming-production-orders",
    storage_path: `${BRANCH_A}/${ORDER_A}/${FILE_UUID}.pdf`,
    uploaded_by: "99999999-9999-4999-8999-999999999999",
    verified_by: "88888888-8888-4888-8888-888888888888",
    verified_sha256: "a".repeat(64),
  });

  const serialized = JSON.stringify(safe);
  assert.equal(serialized.includes("storage"), false);
  assert.equal(serialized.includes("99999999"), false);
  assert.equal(serialized.includes("88888888"), false);
  assert.equal(serialized.includes("incoming-production-orders"), false);
  assert.equal(safe.file_name, "PO.pdf");
});

test("Signed PDF metadata is limited to the safe view shape", () => {
  const view = toIncomingPoPdfView(
    {
      id: DOC_A,
      order_id: ORDER_A,
      file_name: "PO.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
      uploaded_at: "2026-12-07T10:00:00.000Z",
      storage_path: "sensitive/path.pdf",
      storage_bucket: "sensitive-bucket",
      uploaded_by: "actor-id",
    },
    "https://example.test/signed",
    300,
  );
  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes("storage"), false);
  assert.equal(serialized.includes("sensitive"), false);
  assert.equal(serialized.includes("actor-id"), false);
  assert.equal(view.signedUrl, "https://example.test/signed");
  assert.equal(view.expiresInSeconds, 300);
});

test("Deletion reports storage, database and partial failures explicitly", () => {
  const storageFailed = classifyIncomingPoDeleteOutcome({ storageDeleteError: "storage down" });
  assert.equal(storageFailed.success, false);
  assert.equal(storageFailed.storageDeleted, false);
  assert.equal(storageFailed.documentDeleted, false);
  assert.equal(storageFailed.partial, false);
  assert.equal(storageFailed.code, "STORAGE_DELETE_FAILED");

  const databaseFailed = classifyIncomingPoDeleteOutcome({
    documentDeleteError: "db down",
    documentDeleted: false,
  });
  assert.equal(databaseFailed.success, false);
  assert.equal(databaseFailed.storageDeleted, true);
  assert.equal(databaseFailed.documentDeleted, false);
  assert.equal(databaseFailed.partial, true);
  assert.equal(databaseFailed.code, "DOCUMENT_DELETE_FAILED");

  const missingRow = classifyIncomingPoDeleteOutcome({ documentDeleted: false });
  assert.equal(missingRow.success, false);
  assert.equal(missingRow.partial, true);

  const deleted = classifyIncomingPoDeleteOutcome({ documentDeleted: true });
  assert.equal(deleted.success, true);
  assert.equal(deleted.storageDeleted, true);
  assert.equal(deleted.documentDeleted, true);
  assert.equal(deleted.partial, false);
  assert.equal(deleted.code, "DELETED");
  assert.match(deleted.message, /order and customer were kept/i);

  const wrongBucket = classifyIncomingPoDeleteOutcome({ invalidBucket: true });
  assert.equal(wrongBucket.success, false);
  assert.equal(wrongBucket.code, "INVALID_BUCKET");
});

test("Full incoming customer creation is allowed for managers and users only", () => {
  for (const role of ["manager", "user"]) {
    const decision = canCreateIncomingPoCustomer({ role, hasBranchAccess: true });
    assert.equal(decision.allowed, true, `${role} create customer`);
  }

  const accounts = canCreateIncomingPoCustomer({ role: "accounts", hasBranchAccess: true });
  assert.equal(accounts.allowed, false);
  if (!accounts.allowed) assert.equal(accounts.code, "FORBIDDEN");

  const noBranch = canCreateIncomingPoCustomer({ role: "manager", hasBranchAccess: false });
  assert.equal(noBranch.allowed, false);
  if (!noBranch.allowed) assert.equal(noBranch.code, "BRANCH_FORBIDDEN");
});

test("Customer creation outcome builds success and duplicate outcomes", () => {
  const created = buildIncomingPoCustomerCreateOutcome({
    branchId: BRANCH_A,
    customer: { id: "customer-1", branch_id: BRANCH_A, name: "JOST INDIA", status: "active" },
    duplicate: false,
    success: true,
  });
  assert.equal(created.success, true);
  assert.equal(created.duplicate, false);
  assert.equal(created.branchId, BRANCH_A);
  assert.equal(created.code, "CUSTOMER_CREATE_SUCCESS");

  const duplicate = buildIncomingPoCustomerCreateOutcome({
    branchId: BRANCH_A,
    customer: { id: "customer-1", branch_id: BRANCH_A, name: "JOST INDIA", status: "active" },
    duplicate: true,
    success: false,
  });
  assert.equal(duplicate.success, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.code, "DUPLICATE_CUSTOMER");
  assert.equal(duplicate.customer?.id, "customer-1");

  const noBranch = buildIncomingPoCustomerCreateOutcome({
    branchId: null,
    customer: null,
    duplicate: false,
    success: false,
  });
  assert.equal(noBranch.success, false);
  assert.equal(noBranch.branchId, null);
  assert.equal(noBranch.code, "BRANCH_NOT_FOUND");
});

test("Full incoming order deletion is allowed for managers and users only", () => {
  for (const role of ["manager", "user"]) {
    const decision = canDeleteIncomingPoOrder({
      role,
      order: orderA("draft"),
      hasBranchAccess: true,
    });
    assert.equal(decision.allowed, true, `${role} delete order`);
  }

  const accounts = canDeleteIncomingPoOrder({
    role: "accounts",
    order: orderA("confirmed"),
    hasBranchAccess: true,
  });
  assert.equal(accounts.allowed, false);
  if (!accounts.allowed) assert.equal(accounts.code, "FORBIDDEN");

  const missingOrder = canDeleteIncomingPoOrder({
    role: "manager",
    order: null,
    hasBranchAccess: true,
  });
  assert.equal(missingOrder.allowed, false);
  if (!missingOrder.allowed) assert.equal(missingOrder.code, "ORDER_NOT_FOUND");

  const noBranch = canDeleteIncomingPoOrder({
    role: "manager",
    order: orderA("draft"),
    hasBranchAccess: false,
  });
  assert.equal(noBranch.allowed, false);
  if (!noBranch.allowed) assert.equal(noBranch.code, "BRANCH_FORBIDDEN");
});

test("Full incoming order deletion resolves only the selected order's storage paths", () => {
  const bucket = "incoming-production-orders";
  const pathA = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, FILE_UUID);
  const pathA2 = buildIncomingPoStoragePath(
    BRANCH_A,
    ORDER_A,
    "99999999-9999-4999-8999-999999999999",
  );
  const pathB = buildIncomingPoStoragePath(BRANCH_B, ORDER_B, FILE_UUID);

  const paths = selectIncomingPoOrderStoragePathsToDelete(
    [
      { storage_bucket: bucket, storage_path: pathA },
      { storage_bucket: bucket, storage_path: pathA2 },
      { storage_bucket: "other-bucket", storage_path: pathB },
      { storage_bucket: bucket, storage_path: null },
      { storage_bucket: bucket, storage_path: "" },
    ],
    bucket,
  );
  assert.deepEqual([...paths].sort(), [pathA, pathA2].sort());
});

test("Full incoming order deletion outcome classifies storage, database and not-found failures", () => {
  const storageFailed = buildIncomingPoOrderDeleteOutcome({
    orderExists: true,
    storageDeleteError: "storage down",
    storageDeleted: false,
    documentDeleted: true,
    itemDeleted: true,
    orderDeleted: true,
  });
  assert.equal(storageFailed.success, false);
  assert.equal(storageFailed.found, true);
  assert.equal(storageFailed.partial, false);
  assert.equal(storageFailed.code, "STORAGE_DELETE_FAILED");
  assert.equal(storageFailed.storageDeleted, false);

  const databaseFailed = buildIncomingPoOrderDeleteOutcome({
    orderExists: true,
    storageDeleteError: null,
    storageDeleted: true,
    documentDeleteError: "db down",
    documentDeleted: false,
    itemDeleted: true,
    orderDeleted: true,
  });
  assert.equal(databaseFailed.success, false);
  assert.equal(databaseFailed.partial, true);
  assert.equal(databaseFailed.code, "DOCUMENT_DELETE_FAILED");
  assert.equal(databaseFailed.storageDeleted, true);

  const orderFailed = buildIncomingPoOrderDeleteOutcome({
    orderExists: true,
    storageDeleteError: null,
    storageDeleted: true,
    documentDeleted: true,
    itemDeleted: true,
    orderDeleted: false,
  });
  assert.equal(orderFailed.success, false);
  assert.equal(orderFailed.partial, true);
  assert.equal(orderFailed.code, "ORDER_DELETE_FAILED");

  const success = buildIncomingPoOrderDeleteOutcome({
    orderExists: true,
    storageDeleteError: null,
    storageDeleted: true,
    documentDeleted: true,
    itemDeleted: true,
    orderDeleted: true,
  });
  assert.equal(success.success, true);
  assert.equal(success.found, true);
  assert.equal(success.partial, false);
  assert.equal(success.code, "ORDER_DELETE_SUCCESS");
  assert.equal(success.storageDeleted, true);
  assert.equal(success.orderDeleted, true);

  const missing = buildIncomingPoOrderDeleteOutcome({ orderExists: false });
  assert.equal(missing.success, false);
  assert.equal(missing.found, false);
  assert.equal(missing.code, "ORDER_NOT_FOUND");
});
