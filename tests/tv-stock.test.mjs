import { test } from "node:test";
import assert from "node:assert/strict";
import { tvStockRows } from "../src/lib/tv-stock.ts";

const today = "2026-12-30";
const data = {
  products: [{ id: "p", name: "Backhoe FG Pallet Metal" }],
  entries: [
    { product_id: "p", entry_date: today, target_qty: 5, completed_qty: 5 },
    { product_id: "p", entry_date: "2026-12-31", target_qty: 5, completed_qty: 0 },
  ],
  inventory: [
    {
      id: "i",
      product_id: "p",
      product_name: null,
      quantity: 0,
      plan_qty: 0,
      actual_complete_qty: 0,
    },
  ],
  accessories: [],
  accessoryInv: [],
  stockEntries: [],
};
test("sold-out products keep the name, production and zero balance on both slides", () => {
  const { daily, monthly } = tvStockRows(data, today);
  assert.deepEqual(
    daily.map((r) => [r.name, r.plan, r.actual, r.stock]),
    [["Backhoe FG Pallet Metal", 5, 5, 0]],
  );
  const row = monthly[0];
  assert.equal(row.name, daily[0].name);
  assert.deepEqual([row.totalPlan, row.totalActual, row.totalStock], [10, 5, 0]);
  assert.deepEqual(row.cells[29], { plan: 5, actual: 5 });
  assert.deepEqual(row.cells[30], { plan: 5, actual: 0 });
  assert.equal(row.cells[28], null);
});
test("inventory refresh changes both balances without double counting production", () => {
  const stockEntries = [
    {
      category: "product",
      product_id: "p",
      entry_date: today,
      plan_qty: 8,
      actual_complete_qty: 7,
      stock_qty: 100,
    },
  ];
  for (const quantity of [5, 2, 0]) {
    const { daily, monthly } = tvStockRows(
      { ...data, stockEntries, inventory: [{ ...data.inventory[0], quantity }] },
      today,
    );
    assert.deepEqual(
      [daily[0].stock, monthly[0].totalStock, monthly[0].totalActual],
      [quantity, quantity, 5],
    );
  }
});
test("missing inventory does not imply that completed units are on hand", () => {
  const { daily, monthly } = tvStockRows(
    {
      ...data,
      inventory: [],
      products: [],
      entries: [{ ...data.entries[0], product: { name: "Pallet" } }],
    },
    today,
  );
  assert.equal(daily[0].name, "Pallet");
  assert.equal(daily[0].stock, null);
  assert.equal(monthly[0].totalStock, null);
});
test("accessory and manually recorded data work across month boundaries", () => {
  const next = {
    ...data,
    entries: [],
    stockEntries: [
      {
        category: "accessory",
        accessory_id: "a",
        entry_date: "2027-02-28",
        plan_qty: 6,
        actual_complete_qty: 4,
      },
    ],
    accessories: [{ id: "a", name: "Brackets" }],
    accessoryInv: [{ accessory_id: "a", stock_qty: 3 }],
  };
  const { daily, monthly } = tvStockRows(next, "2027-02-28");
  assert.equal(monthly[0].cells.length, 28);
  const a = daily.find((r) => r.type === "Accessory");
  assert.deepEqual([a.name, a.plan, a.actual, a.stock], ["Brackets", 6, 4, 3]);
});
