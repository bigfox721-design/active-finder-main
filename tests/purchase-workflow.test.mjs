import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availableToOrder,
  receiptLines,
  purchaseStage,
  quantitySummary,
} from "../src/lib/purchase-workflow.ts";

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
