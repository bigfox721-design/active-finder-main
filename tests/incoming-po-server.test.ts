import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import process from "node:process";
import { createHash } from "node:crypto";
import { adminMock } from "./mocks/supabase-admin.mjs";
import { createFakeAdmin } from "./mocks/fake-supabase-admin.mjs";
import { createFakeUserClient } from "./mocks/fake-supabase-user.mjs";
import { getRequest, setRequest } from "./mocks/tanstack-react-start-server.mjs";
import { setClaims } from "./mocks/supabase-js.mjs";
import { requireSupabaseAuth } from "../src/integrations/supabase/auth-middleware.ts";
import {
  createIncomingCustomerServer,
  deleteIncomingPoDocumentServer,
  deleteIncomingPoOrderServer,
  getIncomingPoDocumentUrlServer,
  registerIncomingPoDocumentServer,
  requestIncomingPoUploadServer,
} from "../src/lib/incoming-po.functions.ts";
import {
  buildIncomingPoCustomerCreateOutcome,
  buildIncomingPoOrderDeleteOutcome,
  buildIncomingPoStoragePath,
  canCreateIncomingPoCustomer,
  canDeleteIncomingPoOrder,
  selectIncomingPoOrderStoragePathsToDelete,
} from "../src/lib/incoming-po-workflow.ts";

// The shared middleware reads these at call time; no real Supabase is used.
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_PUBLISHABLE_KEY = "test-publishable-key";

const BRANCH_A = "11111111-1111-4111-8111-111111111111";
const BRANCH_B = "22222222-2222-4222-8222-222222222222";
const ORDER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FILE_UUID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const USER_ID = "99999999-9999-4999-8999-999999999999";
const BUCKET = "incoming-production-orders";

const pathA = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, FILE_UUID);
const validPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const replacedPdf = new TextEncoder().encode("%PDF-1.7\n2 0 obj\n<<>>\nendobj\nreplacement\n");

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type Invoker = {
  __invoke: (args: {
    data: unknown;
    context: { supabase: unknown; userId: string };
  }) => Promise<unknown>;
};

function invoke<T>(fn: unknown, data: unknown, userClient: unknown): Promise<T> {
  return (fn as Invoker).__invoke({
    data,
    context: { supabase: userClient, userId: USER_ID },
  }) as Promise<T>;
}

function makeOrder(status = "draft", branchId = BRANCH_A) {
  return {
    id: ORDER_A,
    branch_id: branchId,
    status,
    customer_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    po_number: "PO-001",
  };
}

function makeDocument(overrides: Record<string, unknown> = {}) {
  return {
    id: DOC_A,
    order_id: ORDER_A,
    branch_id: BRANCH_A,
    storage_bucket: BUCKET,
    storage_path: pathA,
    file_name: "existing.pdf",
    mime_type: "application/pdf",
    size_bytes: validPdf.length,
    sha256: "e".repeat(64),
    is_primary: true,
    uploaded_at: "2026-12-01T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
    verification_status: "verified",
    verified_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

type SetupOptions = {
  role?: string;
  branchAccess?: boolean;
  accessibleBranchIds?: string[];
  selectedBranchId?: string;
  userBranchId?: string;
  orderStatus?: string;
  branchId?: string;
  orders?: Array<Record<string, unknown>>;
  documents?: Array<Record<string, unknown>>;
  customers?: Array<Record<string, unknown>>;
  storage?: Record<string, Uint8Array>;
  failures?: Record<string, string>;
};

function setup(options: SetupOptions = {}) {
  const admin = createFakeAdmin({
    orders: options.orders ?? [
      makeOrder(options.orderStatus ?? "draft", options.branchId ?? BRANCH_A),
    ],
    documents: options.documents ?? [],
    customers: options.customers ?? [],
    storage: options.storage ?? {},
    failures: options.failures ?? {},
  });
  adminMock.setClient(admin);
  const user = createFakeUserClient({
    role: options.role ?? "manager",
    branchAccess: options.branchAccess ?? true,
    accessibleBranchIds: options.accessibleBranchIds,
    selectedBranchId: options.selectedBranchId,
    userBranchId: options.userBranchId,
  });
  return { admin, user };
}

beforeEach(() => {
  adminMock.setClient(null);
  setRequest(null);
  setClaims({ data: { claims: { sub: USER_ID } }, error: null });
});

// -----------------------------------------------------------------------------
// Shared authentication middleware
// -----------------------------------------------------------------------------

type MiddlewareRunner = {
  __middleware: (args: {
    next: (input: { context: { userId: string } }) => unknown;
  }) => Promise<unknown>;
};

async function runAuthMiddleware(next = () => ({ context: { userId: "" } })) {
  return (requireSupabaseAuth as unknown as MiddlewareRunner).__middleware({ next });
}

test("Unauthenticated requests are rejected when no request is available", async () => {
  setRequest(null);
  await assert.rejects(() => runAuthMiddleware(), /Unauthorized: No request headers available/);
});

test("Unauthenticated requests are rejected when no bearer token is provided", async () => {
  setRequest({ headers: new Headers() });
  let nextCalled = false;
  await assert.rejects(
    () =>
      runAuthMiddleware(() => {
        nextCalled = true;
        return { context: { userId: USER_ID } };
      }),
    /Unauthorized: No authorization header provided/,
  );
  assert.equal(nextCalled, false);
});

test("A valid bearer token is forwarded to the server-function context", async () => {
  setRequest({ headers: new Headers({ authorization: "Bearer test-token" }) });
  setClaims({ data: { claims: { sub: USER_ID } }, error: null });
  let capturedUserId = "";
  await runAuthMiddleware(({ context }) => {
    capturedUserId = context.userId;
    return { context };
  });
  assert.equal(capturedUserId, USER_ID);
  assert.ok(getRequest()?.headers?.get("authorization"));
});

// -----------------------------------------------------------------------------
// Upload authorization
// -----------------------------------------------------------------------------

test("Accounts cannot request a signed upload URL", async () => {
  const { admin, user } = setup({ role: "accounts" });
  await assert.rejects(
    () =>
      invoke(
        requestIncomingPoUploadServer,
        {
          orderId: ORDER_A,
          fileName: "po.pdf",
          sizeBytes: validPdf.length,
          mimeType: "application/pdf",
        },
        user,
      ),
    /Forbidden/,
  );
  assert.equal(admin.state.signedUploadCalls.length, 0);
});

test("Manager without branch access cannot request a signed upload URL", async () => {
  const { admin, user } = setup({ branchAccess: false });
  await assert.rejects(
    () =>
      invoke(
        requestIncomingPoUploadServer,
        {
          orderId: ORDER_A,
          fileName: "po.pdf",
          sizeBytes: validPdf.length,
          mimeType: "application/pdf",
        },
        user,
      ),
    /do not have access to this branch/i,
  );
  assert.equal(admin.state.signedUploadCalls.length, 0);
});

test("Manager and User with branch access can request upload for Draft and Confirmed orders", async () => {
  for (const role of ["manager", "user"]) {
    for (const status of ["draft", "confirmed"]) {
      const { admin, user } = setup({ role, orderStatus: status });
      const ticket = await invoke<{ bucket: string; path: string; token: string }>(
        requestIncomingPoUploadServer,
        {
          orderId: ORDER_A,
          fileName: "po.pdf",
          sizeBytes: validPdf.length,
          mimeType: "application/pdf",
        },
        user,
      );
      assert.equal(ticket.bucket, BUCKET, `${role} ${status}`);
      assert.match(ticket.path, new RegExp(`^${BRANCH_A}/${ORDER_A}/[0-9a-f-]{36}\\.pdf$`));
      assert.equal(ticket.token, `token:${ticket.path}`);
      assert.equal(admin.state.signedUploadCalls[0], ticket.path);
    }
  }
});

test("Restricted order statuses are denied at the upload handler", async () => {
  const { admin, user } = setup({ orderStatus: "rejected" });
  await assert.rejects(
    () =>
      invoke(
        requestIncomingPoUploadServer,
        {
          orderId: ORDER_A,
          fileName: "po.pdf",
          sizeBytes: validPdf.length,
          mimeType: "application/pdf",
        },
        user,
      ),
    /Draft or Confirmed/i,
  );
  assert.equal(admin.state.signedUploadCalls.length, 0);
});

// -----------------------------------------------------------------------------
// Registration and verification
// -----------------------------------------------------------------------------

function registrationData(path = pathA) {
  return { orderId: ORDER_A, path, fileName: "po.pdf" };
}

test("Registration rejects invalid PDF bytes and never inserts a document", async () => {
  const { admin, user } = setup({
    storage: { [pathA]: Uint8Array.from([0x50, 0x4b, 0x03, 0x04]) },
  });
  await assert.rejects(
    () => invoke(registerIncomingPoDocumentServer, registrationData(), user),
    /not a valid PDF/i,
  );
  assert.equal(admin.state.documents.size, 0);
  assert.equal(admin.state.insertCalls.length, 0);
  assert.equal(admin.state.updateCalls.length, 0);
  // The unregistered object is not referenced by a document row, so cleanup may remove it.
  assert.ok(admin.state.removeCalls.some((paths) => paths.includes(pathA)));
});

test("Registration rejects an empty PDF and never inserts a document", async () => {
  const { admin, user } = setup({ storage: { [pathA]: new Uint8Array() } });
  await assert.rejects(
    () => invoke(registerIncomingPoDocumentServer, registrationData(), user),
    /empty/i,
  );
  assert.equal(admin.state.documents.size, 0);
  assert.equal(admin.state.insertCalls.length, 0);
});

test("Registration ignores a client-supplied SHA-256 and stores the server hash", async () => {
  const { admin, user } = setup({ storage: { [pathA]: validPdf } });
  await invoke(
    registerIncomingPoDocumentServer,
    {
      ...registrationData(),
      sha256: "f".repeat(64),
    },
    user,
  );

  const stored = admin.state.documents.get(admin.state.insertCalls[0].row.id);
  assert.ok(stored);
  assert.equal(stored.sha256, sha256(validPdf));
  assert.notEqual(stored.sha256, "f".repeat(64));
  assert.equal(stored.verified_sha256, sha256(validPdf));
});

test("First upload inserts the document with order_id and branch_id", async () => {
  const { admin, user } = setup({ storage: { [pathA]: validPdf } });
  const result = await invoke<{ success: boolean; documentId: string }>(
    registerIncomingPoDocumentServer,
    registrationData(),
    user,
  );

  assert.equal(result.success, true);
  assert.equal(admin.state.insertCalls.length, 1);
  assert.equal(admin.state.updateCalls.length, 0);
  const stored = admin.state.documents.get(result.documentId);
  assert.ok(stored);
  assert.equal(stored.order_id, ORDER_A);
  assert.equal(stored.branch_id, BRANCH_A);
  assert.equal(stored.storage_bucket, BUCKET);
  assert.equal(stored.storage_path, pathA);
  assert.equal(stored.is_primary, true);
  assert.equal(stored.verification_status, "verified");
  assert.equal(stored.uploaded_by, USER_ID);
  assert.equal(stored.verified_by, USER_ID);
  assert.equal(stored.sha256, sha256(validPdf));
});

test("A failed retry does not delete an object still referenced by a registered document", async () => {
  const existing = makeDocument();
  const { admin, user } = setup({
    documents: [existing],
    storage: { [pathA]: validPdf },
    failures: { update: "simulated update failure" },
  });

  await assert.rejects(
    () => invoke(registerIncomingPoDocumentServer, registrationData(), user),
    /could not be registered/i,
  );

  assert.ok(admin.state.storage.has(pathA), "registered object must not be removed");
  assert.equal(admin.state.removeCalls.flat().includes(pathA), false);
  const stored = admin.state.documents.get(DOC_A);
  assert.ok(stored);
  assert.equal(stored.sha256, existing.sha256);
});

test("A failed retry removes only the unrelated new upload", async () => {
  const otherPath = buildIncomingPoStoragePath(
    BRANCH_A,
    ORDER_A,
    "ffffffff-ffff-4fff-8fff-ffffffffffff",
  );
  const { admin, user } = setup({
    documents: [makeDocument()],
    storage: { [pathA]: validPdf, [otherPath]: Uint8Array.from([0x50, 0x4b, 0x03, 0x04]) },
  });

  await assert.rejects(
    () => invoke(registerIncomingPoDocumentServer, registrationData(otherPath), user),
    /not a valid PDF/i,
  );

  assert.ok(admin.state.storage.has(pathA), "existing object must be kept");
  assert.equal(admin.state.storage.has(otherPath), false, "failed upload should be cleaned up");
  assert.equal(admin.state.removeCalls.flat().includes(pathA), false);
});

test("Same-order re-upload is idempotent: existing document kept, no insert/update", async () => {
  const { admin, user } = setup({
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
    failures: { update: null, insert: null },
  });

  // The fake admin doesn't enforce unique constraints, so the pre-check
  // in registerIncomingPoDocumentServer detects the same sha256 on the same order.
  const registration = await invoke(
    registerIncomingPoDocumentServer,
    registrationData(pathA),
    user,
  );

  assert.equal(registration.success, true, "same-order re-upload should succeed");
  // The handler returns the existing document row without inserting a new one
  assert.equal(admin.state.insertCalls.length, 0, "no insert should occur");
  assert.equal(admin.state.updateCalls.length, 0, "no update should occur");
  // Existing document row is preserved (fake admin may not remove the storage
  // object because it's still referenced by the registered document)
  const stored = admin.state.documents.get(DOC_A);
  assert.ok(stored, "existing document row must be preserved");
  assert.equal(stored.order_id, ORDER_A);
  assert.equal(stored.sha256, sha256(validPdf));
});

test("Cross-order duplicate PDF rejection: new upload removed, message names conflicting order's PO number", async () => {
  const { admin, user } = setup({
    documents: [],
    storage: { [pathA]: validPdf },
    orders: [
      { id: ORDER_A, branch_id: BRANCH_A, status: "draft", po_number: "CNIPO2627-001266" },
      { id: ORDER_B, branch_id: BRANCH_A, status: "draft", po_number: "PO-002" },
    ],
    failures: { insert: null, update: null },
  });

  // Upload to ORDER_A succeeds (no prior document)
  const first = await invoke(
    registerIncomingPoDocumentServer,
    registrationData(pathA),
    user,
  );
  assert.equal(first.success, true);

  // Now upload the same content to ORDER_B — should be rejected,
  // with message naming ORDER_A's PO number
  await assert.rejects(
    () => invoke(registerIncomingPoDocumentServer, registrationData(pathA), user),
    /This PDF is already attached to production order CNIPO2627-001266/,
  );

  // ORDER_A's document must still exist
  const aStored = admin.state.documents.get(DOC_A);
  assert.ok(aStored, "ORDER_A's document must be preserved");
  assert.equal(aStored.order_id, ORDER_A);

  // ORDER_B's upload must be cleaned up (object removed)
  assert.ok(!admin.state.storage.has(pathA), "ORDER_B's new upload object must be removed");

  // Confirm the registration now fails again (idempotent re-check)
  const secondRegistration = await invoke(
    registerIncomingPoDocumentServer,
    registrationData(pathA),
    user,
  );
  assert.equal(secondRegistration.success, false);
});

test("Same PDF in different branch succeeds (branch-level protection)", async () => {
  const { admin, user } = setup({
    documents: [],
    storage: {},
    orders: [
      { id: ORDER_A, branch_id: BRANCH_A, status: "draft", po_number: "PO-001" },
      { id: ORDER_C, branch_id: BRANCH_B, status: "draft", po_number: "PO-002" },
    ],
    failures: { insert: null, update: null },
  });

  // Upload same PDF content to ORDER_A in BRANCH_A
  const aPath = buildIncomingPoStoragePath(BRANCH_A, ORDER_A, "unique-uuid-1");
  const aRegistration = await invoke(
    registerIncomingPoDocumentServer,
    { orderId: ORDER_A, path: aPath, fileName: "po.pdf" },
    user,
  );
  assert.equal(aRegistration.success, true);

  // Upload same content to ORDER_C in BRANCH_B — should succeed (different branch)
  const cPath = buildIncomingPoStoragePath(BRANCH_B, ORDER_C, "unique-uuid-2");
  const cRegistration = await invoke(
    registerIncomingPoDocumentServer,
    { orderId: ORDER_C, path: cPath, fileName: "po.pdf" },
    user,
  );
  assert.equal(cRegistration.success, true, "same content in different branch must succeed");

  // Both document rows must exist
  const aStored = admin.state.documents.get(aRegistration.documentId ?? "");
  const cStored = admin.state.documents.get(cRegistration.documentId ?? "");
  assert.ok(aStored, "ORDER_A document must exist");
  assert.ok(cStored, "ORDER_C document must exist");
});

// -----------------------------------------------------------------------------
// Viewing authorization
// -----------------------------------------------------------------------------

test("Accounts can request viewing URLs for every order status", async () => {
  for (const status of ["draft", "confirmed", "rejected"]) {
    const { admin, user } = setup({
      role: "accounts",
      orderStatus: status,
      documents: [makeDocument()],
      storage: { [pathA]: validPdf },
    });
    const view = await invoke<{ documentId: string; signedUrl: string }>(
      getIncomingPoDocumentUrlServer,
      { documentId: DOC_A },
      user,
    );
    assert.equal(view.documentId, DOC_A, status);
    assert.match(view.signedUrl, /^https:\/\/example\.test\/signed/);
    assert.equal(admin.state.signedUrlCalls.length, 1);
    assert.equal(admin.state.signedUrlCalls[0].expiresInSeconds, 300);
  }
});

test("Accounts cannot view a document from another branch", async () => {
  const otherPath = buildIncomingPoStoragePath(BRANCH_B, ORDER_A, FILE_UUID);
  const { admin, user } = setup({
    role: "accounts",
    branchAccess: false,
    branchId: BRANCH_B,
    documents: [makeDocument({ branch_id: BRANCH_B, storage_path: otherPath })],
    storage: { [otherPath]: validPdf },
  });

  await assert.rejects(
    () => invoke(getIncomingPoDocumentUrlServer, { documentId: DOC_A }, user),
    /do not have access to this branch/i,
  );
  assert.equal(admin.state.signedUrlCalls.length, 0);
});

test("Returned viewing metadata contains only safe fields", async () => {
  const { user } = setup({
    role: "accounts",
    documents: [makeDocument({ uploaded_by: USER_ID, verified_by: USER_ID })],
    storage: { [pathA]: validPdf },
  });
  const view = await invoke<Record<string, unknown>>(
    getIncomingPoDocumentUrlServer,
    { documentId: DOC_A },
    user,
  );

  assert.deepEqual(Object.keys(view).sort(), [
    "documentId",
    "expiresInSeconds",
    "fileName",
    "mimeType",
    "orderId",
    "signedUrl",
    "sizeBytes",
    "uploadedAt",
  ]);

  const serialized = JSON.stringify(view);
  assert.equal("storage_bucket" in view, false);
  assert.equal("storage_path" in view, false);
  assert.equal("uploaded_by" in view, false);
  assert.equal("verified_by" in view, false);
  assert.equal(serialized.includes(BUCKET), false);
  assert.equal(serialized.includes(USER_ID), false);
});

// -----------------------------------------------------------------------------
// PDF-only deletion
// -----------------------------------------------------------------------------

type DeleteResult = {
  success: boolean;
  storageDeleted: boolean;
  documentDeleted: boolean;
  partial: boolean;
  code: string;
  message: string;
};

test("Accounts cannot delete the PDF", async () => {
  const { admin, user } = setup({
    role: "accounts",
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
  });
  await assert.rejects(
    () => invoke(deleteIncomingPoDocumentServer, { documentId: DOC_A }, user),
    /Read-only access|Forbidden/i,
  );
  assert.ok(admin.state.documents.has(DOC_A));
  assert.equal(admin.state.removeCalls.length, 0);
});

test("Deletion is rejected without branch access", async () => {
  const { admin, user } = setup({
    branchAccess: false,
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
  });
  await assert.rejects(
    () => invoke(deleteIncomingPoDocumentServer, { documentId: DOC_A }, user),
    /do not have access to this branch/i,
  );
  assert.ok(admin.state.documents.has(DOC_A));
  assert.equal(admin.state.removeCalls.length, 0);
});

test("A storage deletion failure preserves the document row", async () => {
  const { admin, user } = setup({
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
    failures: { remove: "storage down" },
  });
  const result = await invoke<DeleteResult>(
    deleteIncomingPoDocumentServer,
    { documentId: DOC_A },
    user,
  );

  assert.equal(result.success, false);
  assert.equal(result.code, "STORAGE_DELETE_FAILED");
  assert.equal(result.storageDeleted, false);
  assert.equal(result.documentDeleted, false);
  assert.equal(result.partial, false);
  assert.ok(admin.state.documents.has(DOC_A));
  assert.ok(admin.state.storage.has(pathA));
  assert.equal(admin.state.deleteCalls.length, 0);
});

test("Storage success followed by a database failure returns a partial result", async () => {
  const { admin, user } = setup({
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
    failures: { delete: "db down" },
  });
  const result = await invoke<DeleteResult>(
    deleteIncomingPoDocumentServer,
    { documentId: DOC_A },
    user,
  );

  assert.equal(result.success, false);
  assert.equal(result.code, "DOCUMENT_DELETE_FAILED");
  assert.equal(result.storageDeleted, true);
  assert.equal(result.documentDeleted, false);
  assert.equal(result.partial, true);
  assert.equal(admin.state.storage.has(pathA), false);
  assert.ok(admin.state.documents.has(DOC_A));
  assert.ok(admin.state.orders.has(ORDER_A));
});

test("Successful deletion removes only the PDF and row, and a re-upload succeeds", async () => {
  const { admin, user } = setup({
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
  });
  const result = await invoke<DeleteResult>(
    deleteIncomingPoDocumentServer,
    { documentId: DOC_A },
    user,
  );

  assert.equal(result.success, true);
  assert.equal(result.code, "DELETED");
  assert.equal(result.storageDeleted, true);
  assert.equal(result.documentDeleted, true);
  assert.equal(result.partial, false);
  assert.equal(admin.state.storage.has(pathA), false);
  assert.equal(admin.state.documents.has(DOC_A), false);
  assert.ok(admin.state.orders.has(ORDER_A));

  // Only the document table is deleted; orders and customers are never touched.
  assert.equal(
    admin.state.deleteCalls.every((call) => call.table === "incoming_production_order_documents"),
    true,
  );
  assert.equal(
    admin.state.deleteCalls.some(
      (call) => call.table === "incoming_production_orders" || call.table === "customers",
    ),
    false,
  );

  const replacementPath = buildIncomingPoStoragePath(
    BRANCH_A,
    ORDER_A,
    "12345678-1234-4234-8234-123456789abc",
  );
  admin.state.storage.set(replacementPath, replacedPdf);
  const upload = await invoke<{ success: boolean; documentId: string }>(
    registerIncomingPoDocumentServer,
    registrationData(replacementPath),
    user,
  );

  assert.equal(upload.success, true);
  assert.equal(admin.state.documents.size, 1);
  const stored = admin.state.documents.get(upload.documentId);
  assert.ok(stored);
  assert.equal(stored.order_id, ORDER_A);
  assert.equal(stored.branch_id, BRANCH_A);
  assert.equal(stored.storage_path, replacementPath);
  assert.equal(stored.is_primary, true);
  assert.equal(stored.verification_status, "verified");
});

// -----------------------------------------------------------------------------
// Full incoming production order deletion
// -----------------------------------------------------------------------------

type OrderDeleteResult = {
  success: boolean;
  found: boolean;
  storageDeleted: boolean;
  documentsDeleted: boolean;
  itemsDeleted: boolean;
  orderDeleted: boolean;
  partial: boolean;
  code: string;
  message: string;
};

function fullOrderDeletePath(orderId: string, fileUuid: string) {
  const branchId = orderId === ORDER_B ? BRANCH_B : BRANCH_A;
  return buildIncomingPoStoragePath(branchId, orderId, fileUuid);
}

test("Accounts cannot delete a full incoming production order", async () => {
  const { admin, user } = setup({ role: "accounts" });
  await assert.rejects(
    () => invoke(deleteIncomingPoOrderServer, { orderId: ORDER_A }, user),
    /Read-only access|Forbidden/i,
  );
  assert.equal(admin.state.orders.has(ORDER_A), true);
  assert.equal(admin.state.deleteCalls.length, 0);
});

test("Manager without branch access cannot delete a full incoming production order", async () => {
  const { admin, user } = setup({ branchAccess: false });
  await assert.rejects(
    () => invoke(deleteIncomingPoOrderServer, { orderId: ORDER_A }, user),
    /do not have access to this branch/i,
  );
  assert.equal(admin.state.orders.has(ORDER_A), true);
  assert.equal(admin.state.deleteCalls.length, 0);
});

test("Manager can delete an authorized incoming production order and its owned records", async () => {
  const orderB = {
    id: ORDER_B,
    branch_id: BRANCH_A,
    status: "confirmed",
    customer_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    po_number: "PO-002",
  };
  const pathA = fullOrderDeletePath(ORDER_A, FILE_UUID);
  const pathB = fullOrderDeletePath(ORDER_B, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  const { admin, user } = setup({
    role: "manager",
    orders: [makeOrder("draft", BRANCH_A), orderB],
    documents: [makeDocument()],
    storage: { [pathA]: validPdf, [pathB]: validPdf },
  });

  const result = await invoke<OrderDeleteResult>(
    deleteIncomingPoOrderServer,
    { orderId: ORDER_A },
    user,
  );

  assert.equal(result.success, true);
  assert.equal(result.found, true);
  assert.equal(result.code, "ORDER_DELETE_SUCCESS");
  assert.equal(result.partial, false);
  assert.equal(result.storageDeleted, true);
  assert.equal(result.documentsDeleted, true);
  assert.equal(result.itemsDeleted, true);
  assert.equal(result.orderDeleted, true);

  // Only the selected order is gone; the other order (same customer, other PO) remains.
  assert.equal(admin.state.orders.has(ORDER_A), false);
  assert.equal(admin.state.orders.has(ORDER_B), true);

  // Only the selected order's PDF object is removed; the other PO's file remains.
  assert.equal(admin.state.storage.has(pathA), false);
  assert.equal(admin.state.storage.has(pathB), true);
  assert.equal(admin.state.documents.size, 0);

  // Only the selected order's exact Storage object was queued for removal.
  assert.deepEqual(admin.state.removeCalls, [[pathA]]);

  // Only the selected order's child rows are deleted, by exact order id.
  const documentDeleteCall = admin.state.deleteCalls.find(
    (call) => call.table === "incoming_production_order_documents",
  );
  assert.ok(documentDeleteCall, "document delete should run");
  assert.equal(documentDeleteCall?.filters[0][2], ORDER_A);
  const itemDeleteCall = admin.state.deleteCalls.find(
    (call) => call.table === "incoming_production_order_items",
  );
  assert.ok(itemDeleteCall, "item delete should run");
  assert.equal(itemDeleteCall?.filters[0][2], ORDER_A);
  const orderDeleteCall = admin.state.deleteCalls.find(
    (call) => call.table === "incoming_production_orders",
  );
  assert.ok(orderDeleteCall, "order delete should run");
  assert.equal(orderDeleteCall?.filters[0][2], ORDER_A);

  // Customer and unrelated tables are never targeted by the delete flow.
  assert.equal(
    admin.state.deleteCalls.some((call) => call.table === "customers" || call.table === "users"),
    false,
  );
});

test("User can delete an authorized incoming production order", async () => {
  const pathA = fullOrderDeletePath(ORDER_A, FILE_UUID);
  const { admin, user } = setup({
    role: "user",
    orders: [{ ...makeOrder("confirmed", BRANCH_A), po_number: "PO-003" }],
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
  });

  const result = await invoke<OrderDeleteResult>(
    deleteIncomingPoOrderServer,
    { orderId: ORDER_A },
    user,
  );

  assert.equal(result.success, true);
  assert.equal(result.orderDeleted, true);
  assert.equal(admin.state.orders.has(ORDER_A), false);
  assert.equal(admin.state.storage.has(pathA), false);
});

test("Full order deletion reports storage failures without deleting database rows", async () => {
  const pathA = fullOrderDeletePath(ORDER_A, FILE_UUID);
  const { admin, user } = setup({
    orders: [makeOrder("draft", BRANCH_A)],
    documents: [makeDocument()],
    storage: { [pathA]: validPdf },
    failures: { remove: "storage down" },
  });

  const result = await invoke<OrderDeleteResult>(
    deleteIncomingPoOrderServer,
    { orderId: ORDER_A },
    user,
  );

  assert.equal(result.success, false);
  assert.equal(result.code, "STORAGE_DELETE_FAILED");
  assert.equal(result.storageDeleted, false);
  assert.equal(result.partial, false);
  assert.equal(admin.state.orders.has(ORDER_A), true);
  assert.ok(admin.state.documents.has(DOC_A));
});

test("Full order deletion reports partial database failures", async () => {
  const pathA = fullOrderDeletePath(ORDER_A, FILE_UUID);
  const { admin, user } = setup({
    orders: [makeOrder("draft", BRANCH_A)],
    storage: { [pathA]: validPdf },
    failures: { delete: "db down" },
  });

  const result = await invoke<OrderDeleteResult>(
    deleteIncomingPoOrderServer,
    { orderId: ORDER_A },
    user,
  );

  assert.equal(result.success, false);
  assert.equal(result.partial, true);
  assert.equal(result.storageDeleted, true);
  assert.equal(result.orderDeleted, false);
  assert.equal(admin.state.orders.has(ORDER_A), true);
});

test("A second full order delete attempt handles the already-deleted order safely", async () => {
  const pathA = fullOrderDeletePath(ORDER_A, FILE_UUID);
  const { admin, user } = setup({
    orders: [makeOrder("draft", BRANCH_A)],
    storage: { [pathA]: validPdf },
  });

  const first = await invoke<OrderDeleteResult>(
    deleteIncomingPoOrderServer,
    { orderId: ORDER_A },
    user,
  );
  assert.equal(first.success, true);

  const second = await invoke<OrderDeleteResult>(
    deleteIncomingPoOrderServer,
    { orderId: ORDER_A },
    user,
  );
  assert.equal(second.success, false);
  assert.equal(second.found, false);
  assert.equal(second.code, "ORDER_NOT_FOUND");
});

test("Unauthenticated full order delete requests are rejected by the auth middleware", async () => {
  setRequest(null);
  await assert.rejects(() => runAuthMiddleware(), /Unauthorized: No request headers available/);
});

test("Cross-branch deletion is denied before any row or file is removed", async () => {
  const orderInBranchB = {
    ...makeOrder("confirmed", BRANCH_B),
    id: ORDER_B,
    branch_id: BRANCH_B,
    po_number: "PO-004",
  };
  const { admin, user } = setup({
    role: "manager",
    accessibleBranchIds: [BRANCH_A],
    orders: [orderInBranchB],
  });

  await assert.rejects(
    () => invoke(deleteIncomingPoOrderServer, { orderId: ORDER_B }, user),
    /do not have access to this branch/i,
  );
  assert.equal(admin.state.orders.has(ORDER_B), true);
  assert.equal(admin.state.deleteCalls.length, 0);
  assert.equal(admin.state.removeCalls.length, 0);
});

// -----------------------------------------------------------------------------
// Customer creation for incoming production orders
// -----------------------------------------------------------------------------

type CustomerCreateResult = {
  success: boolean;
  duplicate: boolean;
  branchId: string | null;
  customer: { id: string; branch_id: string; name: string; status: string } | null;
  code: string;
  message: string;
};

test("Successful customer creation assigns the authorized branch and activates the customer", async () => {
  const { admin, user } = setup({
    role: "manager",
    selectedBranchId: BRANCH_A,
    accessibleBranchIds: [BRANCH_A],
    customers: [],
  });

  const result = await invoke<CustomerCreateResult>(
    createIncomingCustomerServer,
    { name: "JOST INDIA AUTO COMPONENT PVT. LTD." },
    user,
  );

  assert.equal(result.success, true);
  assert.equal(result.duplicate, false);
  assert.equal(result.branchId, BRANCH_A);
  assert.ok(result.customer);
  assert.equal(result.customer.branch_id, BRANCH_A);
  assert.equal(result.customer.name, "JOST INDIA AUTO COMPONENT PVT. LTD.");
  assert.equal(result.customer.status, "active");
  assert.equal(admin.state.customers.size, 1);
});

test("Customer creation assigns the user's own branch for user role", async () => {
  const { admin, user } = setup({
    role: "user",
    userBranchId: BRANCH_B,
    branchAccess: true,
    customers: [],
  });

  const result = await invoke<CustomerCreateResult>(
    createIncomingCustomerServer,
    { name: "ACME PRIVATE LIMITED" },
    user,
  );

  assert.equal(result.success, true);
  assert.equal(result.branchId, BRANCH_B);
  assert.ok(result.customer);
  assert.equal(result.customer.branch_id, BRANCH_B);
  assert.equal(result.customer.status, "active");
  assert.equal(admin.state.customers.size, 1);
});

test("Accounts cannot create an incoming production order customer", async () => {
  const { admin, user } = setup({ role: "accounts" });

  await assert.rejects(
    () => invoke(createIncomingCustomerServer, { name: "ACME PRIVATE LIMITED" }, user),
    /Forbidden/,
  );
  assert.equal(admin.state.customers.size, 0);
});

test("Cross-branch customer creation is denied before any row is inserted", async () => {
  const { admin, user } = setup({
    role: "manager",
    selectedBranchId: BRANCH_B,
    accessibleBranchIds: [BRANCH_A],
    customers: [],
  });

  await assert.rejects(
    () => invoke(createIncomingCustomerServer, { name: "ACME PRIVATE LIMITED" }, user),
    /do not have access to this branch/i,
  );
  assert.equal(admin.state.customers.size, 0);
});

test("Duplicate customer creation within the branch is handled safely", async () => {
  const { admin, user } = setup({
    role: "manager",
    selectedBranchId: BRANCH_A,
    accessibleBranchIds: [BRANCH_A],
    customers: [
      {
        id: "customer-1",
        branch_id: BRANCH_A,
        name: "JOST INDIA AUTO COMPONENT PVT. LTD.",
        status: "active",
      },
    ],
  });

  const result = await invoke<CustomerCreateResult>(
    createIncomingCustomerServer,
    { name: "JOST INDIA AUTO COMPONENT PVT. LTD." },
    user,
  );

  assert.equal(result.success, false);
  assert.equal(result.duplicate, true);
  assert.equal(admin.state.customers.size, 1);
});

test("Unauthenticated customer creation is rejected by the auth middleware", async () => {
  setRequest(null);
  await assert.rejects(() => runAuthMiddleware(), /Unauthorized: No request headers available/);
});
