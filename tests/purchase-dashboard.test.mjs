import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as workflow from "../src/lib/purchase-workflow.ts";

const require = createRequire(import.meta.url);
function component(path, bindings) {
  const source = readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  new Function("exports", "require", outputText)(
    exports,
    (name) => bindings[name] ?? require(name),
  );
  return exports;
}

function dashboard(failure) {
  const orders = [
    {
      id: "1",
      po_number: "DEMO-1",
      created_at: "2026-12-29",
      status: "fully_received",
      items: [{ quantity: 7, unit: "kg", raw_material: { name: "Steel" } }],
    },
  ];
  const bills = [{ purchase_order_id: "1", total_amount: 150, supplier_invoice_number: "SUP-1" }];
  const result = (key, data) => (key === failure ? { isError: true } : { data });
  const Box = ({ children }) => React.createElement("div", null, children);
  const bindings = {
    "@/integrations/supabase/client": { supabase: {} },
    "@tanstack/react-query": { useQuery: ({ queryKey: [key] }) => result(key, []) },
    "@tanstack/react-router": { Link: Box },
    "@/lib/utils": { cn: () => "" },
    "@/lib/purchase-workflow": workflow,
    "@/lib/format": { todayISO: () => "2026-12-29" },
    "@/hooks/useBranch": { useBranch: () => ({ branchId: "demo" }) },
    "@/components/AppShell": { AppShell: Box },
    "@/components/BranchBadge": { BranchBadge: Box },
    "@/components/NotificationBell": { NotificationBell: Box },
    "@/components/KpiCard": {
      KpiCard: ({ label, value }) => React.createElement("span", null, label + " " + value),
    },
    "@/components/ui/button": { Button: Box },
    "@/components/ui/card": { Card: Box },
    "@/components/ui/input": { Input: Box },
    "@/components/ui/progress": { Progress: Box },
  };
  const { getOrderItems } = component("hooks/usePurchaseOrders.ts", bindings);
  bindings["@/hooks/usePurchaseOrders"] = {
    getOrderItems,
    usePurchaseOrders: () => ({
      orders,
      ordersQuery: result("purchase_orders", orders),
      billsQuery: result("purchase_bills", bills),
      orderBillByPo: new Map([["1", bills[0]]]),
    }),
  };
  const Dashboard = component("pages/PurchaseDashboard.tsx", bindings).default;
  return renderToStaticMarkup(React.createElement(Dashboard));
}
test("completed orders show received quantities on the pre-migration schema", () => {
  const html = dashboard();
  assert.match(html, /DEMO-1/);
  assert.match(html, /Received 7 kg/);
  assert.match(html, /SUP-1/);
  assert.doesNotMatch(html, /Could not refresh/);
});
test("a stock query failure leaves invoices, orders and daily requests visible", () => {
  const html = dashboard("low_stock_materials");
  assert.match(html, /Could not refresh Low stock/);
  assert.match(html, /Low stock —/);
  assert.match(html, /DEMO-1/);
  assert.match(html, /Daily purchase requests/);
});
test("missing bills do not show a false zero total or hide other panels", () => {
  const html = dashboard("purchase_bills");
  assert.match(html, /Could not refresh Supplier bills/);
  assert.match(html, /Low stock materials/);
  assert.match(html, /Daily purchase requests/);
  assert.doesNotMatch(html, /Supplier bill value/);
});
test("older requests use open linked quantities, with committed_qty taking precedence", () => {
  const request = {
    quantity: 100,
    received_qty: 30,
    orders: [
      { quantity: 40, received_qty: 10, status: "partially_received" },
      { quantity: 15, received_qty: 0, status: "cancelled" },
    ],
  };
  assert.equal(workflow.availableToOrder(request), 40);
  assert.equal(workflow.availableToOrder({ ...request, committed_qty: 0 }), 70);
});
test("a partial delivery never invokes the old full-order command", () => {
  const order = [
    { id: "a", quantity: 10 },
    { id: "b", quantity: 20 },
  ];
  const short = workflow.receiptLines(order, { a: "7", b: "20" });
  assert.throws(() => workflow.stockPostingParams("po", order, short), /complete deliveries/);
  const full = workflow.receiptLines(order, { a: "10", b: "20" });
  assert.deepEqual(workflow.stockPostingParams("po", order, full), { p_po_id: "po" });
  assert.deepEqual(
    workflow.stockPostingParams(
      "po",
      order.map((line) => ({ ...line, received_qty: 0 })),
      short,
    ),
    { p_po_id: "po", p_lines: short },
  );
});
