import test from "node:test";
import assert from "node:assert/strict";
import { filterInvoices, receiptStatus } from "../src/lib/accounts-invoices.ts";

const invoice = {
  invoice_number: "INV-207",
  order: { so_number: "SO-38", customer_name: "Example Supplies" },
  invoiced_qty: 10,
  receipt: null,
  documents: [{ document_type: "triplicate_sealed", is_current: true }],
};

test("only a current sealed triplicate is ready for review", () => {
  assert.equal(receiptStatus(invoice), "ready");
  assert.equal(
    receiptStatus({
      ...invoice,
      documents: [
        { document_type: "triplicate_sealed", is_current: false },
        { document_type: "triplicate", is_current: true },
      ],
    }),
    "waiting",
  );
});

test("short and complete receipts take precedence over document status", () => {
  assert.equal(receiptStatus({ ...invoice, receipt: [] }), "ready");
  assert.equal(
    receiptStatus({ ...invoice, receipt: [{ confirmed_qty: 2 }, { confirmed_qty: 3 }] }),
    "short",
  );
  assert.equal(
    receiptStatus({ ...invoice, receipt: [{ confirmed_qty: 2 }, { confirmed_qty: 8 }] }),
    "verified",
  );
  assert.equal(receiptStatus({ ...invoice, receipt: { confirmed_qty: 8 } }), "short");
  assert.equal(receiptStatus({ ...invoice, receipt: { confirmed_qty: 10 } }), "verified");
});

test("invoice, order and customer search respect the selected status", () => {
  for (const term of [" inv-207 ", "so-38", "supplies"]) {
    assert.deepEqual(filterInvoices([invoice], "ready", term), [invoice]);
    assert.deepEqual(filterInvoices([invoice], "waiting", term), []);
  }
  assert.equal(filterInvoices([{ ...invoice, order: null }], "all", "207").length, 1);
});
