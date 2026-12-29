import test from "node:test";
import assert from "node:assert/strict";
import {
  contentStreamToText,
  extractPoNumber,
  parsePoText,
  parseProductRow,
} from "../src/lib/pdf-text.ts";

const FILLERS = ["mentioned", "refer", "above", "below", "attached", "enclosed", "same", "per"];

test("PO number extraction rejects filler words", () => {
  for (const filler of FILLERS) {
    assert.equal(extractPoNumber(`PO No. ${filler}`), null, filler);
    assert.equal(extractPoNumber(`PO Number: ${filler}`), null, filler);
  }
});

test("PO number extraction accepts a real identifier", () => {
  assert.equal(extractPoNumber("PO No: JOST/2026/123"), "JOST/2026/123");
  assert.equal(extractPoNumber("Purchase Order No. - ABC-2026-001"), "ABC-2026-001");
  assert.equal(extractPoNumber("Order Number # 4500123456"), "4500123456");
});

test("PO number extraction reads a value on the following line", () => {
  assert.equal(extractPoNumber("PO No.\nJOST/2026/123"), "JOST/2026/123");
  assert.equal(extractPoNumber("PO No.\nmentioned"), null);
});

test("product row extracts description, quantity, unit and rate", () => {
  const row = parseProductRow("Widget A 10 PCS 125.50 1255.00");
  assert.ok(row);
  assert.equal(row.description, "Widget A");
  assert.equal(row.quantity, 10);
  assert.equal(row.unit, "PCS");
  assert.equal(row.rate, 125.5);
  assert.equal(row.amount, 1255);
});

test("product row supports a long description", () => {
  const description =
    "Heavy duty stainless steel industrial conveyor belt assembly with adjustable guide rails and anti vibration mounts";
  const row = parseProductRow(`${description} 12 NOS 250.00 3000.00`);
  assert.ok(row);
  assert.equal(row.description, description);
  assert.equal(row.quantity, 12);
  assert.equal(row.unit, "NOS");
  assert.equal(row.rate, 250);
  assert.equal(row.amount, 3000);
});

test("product row keeps an amount column instead of discarding the row", () => {
  const row = parseProductRow("Bolt M8 100 PCS 5.00 500.00");
  assert.ok(row);
  assert.equal(row.quantity, 100);
  assert.equal(row.unit, "PCS");
  assert.equal(row.rate, 5);
  assert.equal(row.amount, 500);
  assert.ok(row.description.includes("Bolt M8"));
});

test("positioned PDF cells using Tm are grouped into one row with gaps", () => {
  const content = [
    "BT /F1 10 Tf",
    "1 0 0 1 40 720 Tm (ACME INDUSTRIES) Tj",
    "1 0 0 1 40 690 Tm (Widget A) Tj",
    "1 0 0 1 300 690 Tm (10) Tj",
    "1 0 0 1 350 690 Tm (PCS) Tj",
    "1 0 0 1 420 690 Tm (125.50) Tj",
    "1 0 0 1 500 690 Tm (1255.00) Tj",
    "ET",
  ].join("\n");

  const text = contentStreamToText(content);
  assert.match(text, /ACME INDUSTRIES/);
  assert.match(text, /Widget A\s{2,}10\s{2,}PCS\s{2,}125\.50\s{2,}1255\.00/);

  const row = parseProductRow(text.split("\n")[1]);
  assert.ok(row);
  assert.equal(row.description, "Widget A");
  assert.equal(row.quantity, 10);
  assert.equal(row.unit, "PCS");
  assert.equal(row.rate, 125.5);
});

test("positioned PDF cells using Td/T* still preserve rows", () => {
  const content = [
    "BT /F1 10 Tf 12 TL",
    "1 0 0 1 40 700 Tm (Widget A) Tj",
    "1 0 0 1 300 700 Tm (10) Tj",
    "1 0 0 1 350 700 Tm (PCS) Tj",
    "T*",
    "1 0 0 1 40 688 Tm (Widget B) Tj",
    "1 0 0 1 300 688 Tm (20) Tj",
    "1 0 0 1 350 688 Tm (PCS) Tj",
    "ET",
  ].join("\n");

  const text = contentStreamToText(content);
  assert.match(text, /Widget A\s{2,}10/);
  assert.match(text, /Widget B\s{2,}20/);
});

test("end-to-end text parsing rejects mentioned and keeps the real line", () => {
  const text = [
    "Customer: JOST INDIA AUTO COMPONENT PVT. LTD.",
    "PO No. mentioned",
    "PO Date: 29/10/2026",
    "Widget A 10 PCS 125.50 1255.00",
  ].join("\n");

  const parsed = parsePoText(text, [], [], []);
  assert.equal(parsed.poNumber, null);
  assert.equal(parsed.lines.length, 1);
  assert.equal(parsed.lines[0].raw_description, "Widget A");
  assert.equal(parsed.lines[0].quantity, 10);
  assert.equal(parsed.lines[0].raw_rate, 125.5);
  assert.equal(parsed.lines[0].unit_price, 125.5);
});
