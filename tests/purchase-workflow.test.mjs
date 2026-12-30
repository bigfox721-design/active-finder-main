import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availableToOrder,
  purchaseRequestStatus,
  groupPurchaseRequests,
  receiptLines,
  purchaseStage,
  quantitySummary,
} from "../src/lib/purchase-workflow.ts";

test("requests move to Finished when fully ordered and reopen if commitments fall", () => {
  const row = {
    created_at: "2026-12-29T18:30:00Z",
    quantity: 20,
    received_qty: 10,
    status: "purchased",
  };
  const partial = { ...row, committed_qty: 0 };
  const covered = { ...row, committed_qty: 10 };
  const received = { ...row, received_qty: 20, status: "received" };
  const cancelled = { ...covered, status: "cancelled" };
  const groups = groupPurchaseRequests([partial, covered, received, cancelled]);
  assert.deepEqual(groups.Pending, [partial]);
  assert.deepEqual(groups.Finished, [covered, received]);
  assert.deepEqual(groups.Cancelled, [cancelled]);
  assert.deepEqual(groupPurchaseRequests([{ ...covered, committed_qty: 0 }]).Pending, [partial]);
});

test("requests from different dates stay visible together", () => {
  const rows = ["2025-01-01", "2026-12-30"].map((created_at) => ({
    created_at,
    quantity: 20,
    received_qty: 0,
    status: "pending",
  }));
  assert.deepEqual(groupPurchaseRequests(rows).Pending, rows);
});

test("partial purchases still have a balance to order", () => {
  const row = { status: "purchased", quantity: 20, received_qty: 10, committed_qty: 0 };
  assert.equal(purchaseRequestStatus(row), "partial");
  assert.equal(availableToOrder(row), 10);
  assert.equal(purchaseRequestStatus({ ...row, received_qty: 0, committed_qty: 10 }), "partial");
  assert.equal(purchaseRequestStatus({ ...row, committed_qty: 10 }), "purchased");
  assert.equal(purchaseRequestStatus({ ...row, received_qty: 20, status: "received" }), "received");
  assert.equal(purchaseRequestStatus({ ...row, status: "cancelled" }), "cancelled");
});

test("request balance excludes receipts and open commitments", () => {
  assert.equal(availableToOrder({ quantity: 100, received_qty: 40, committed_qty: "20" }), 40);
  assert.equal(availableToOrder({ quantity: 100, received_qty: 50, committed_qty: 55 }), 0);
});
const items = [
  { id: "steel", quantity: 10, received_qty: 7, unit: "kg" },
  { id: "pins", quantity: 50, received_qty: 0, unit: "pcs" },
];
test("partial delivery includes only quantities entered with their observed starting point", () => {
  assert.deepEqual(receiptLines(items, { steel: "3", pins: "" }), [
    { item_id: "steel", quantity: 3, expected_received: 7 },
  ]);
  assert.deepEqual(receiptLines(items, { steel: "", pins: "0" }), []);
  for (const value of ["4", "1.5", "-1", "3e0", "foo"])
    assert.throws(() => receiptLines(items, { steel: value }));
});
test("unlike units are never added together", () => {
  assert.equal(quantitySummary([...items, items[0]]), "20 kg · 50 pcs");
});
test("bill and order status take precedence consistently across both screens", () => {
  const current = { status: "draft", raw_material_id: null };
  assert.equal(purchaseStage(current, false), "awaiting_bill");
  assert.equal(purchaseStage(current, true), "ready_for_stock");
  assert.equal(purchaseStage({ ...current, status: "partially_received" }, true), "partial");
  assert.equal(purchaseStage({ ...current, status: "fully_received" }, true), "stock_updated");
  assert.equal(purchaseStage({ ...current, status: "cancelled" }, true), "cancelled");
  assert.equal(purchaseStage({ ...current, raw_material_id: "steel" }, true), "draft");
  assert.equal(
    purchaseStage({ ...current, status: "ordered", raw_material_id: "steel" }, false),
    "in_progress",
  );
});
