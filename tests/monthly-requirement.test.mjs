import test from "node:test";
import assert from "node:assert/strict";
import { monthlyRequirement } from "../src/lib/monthly-requirement.ts";

function december(stock, quantity) {
  return monthlyRequirement(
    10,
    stock,
    [
      { entry_date: "2026-11-30", completed_qty: 5 },
      { entry_date: "2026-12-29", completed_qty: quantity },
      { entry_date: "2027-01-01", completed_qty: 4 },
    ],
    "2026-12-01",
    "2026-12-31",
  );
}

test("invoicing finished units does not reopen production demand", () => {
  for (const stock of [3, 1, 0]) {
    assert.deepEqual(december(stock, 3), {
      completed: 3,
      extraStock: 0,
      planTarget: 10,
      productionRequired: 7,
    });
  }
});
test("stock beyond completions reduces demand and remaining demand never goes negative", () => {
  assert.equal(december(4, 0).productionRequired, 6);
  assert.equal(december(4, 3).productionRequired, 6);
  assert.equal(december(1, 11).productionRequired, 0);
});
