import { extractPdfText } from "./pdf-text";

export type BigfoxParsedLine = {
  product_code: string | null;
  description: string | null;
  quantity: number | null;
  unit_price: number | null;
  tax_rate: number | null;
  tax_amount: number | null;
  subtotal: number | null;
  total: number | null;
  uncertain: boolean;
};

export type BigfoxParsedSalesOrder = {
  customer_name: string | null;
  customer_gstin: string | null;
  so_number: string | null;
  order_date: string | null;
  subtotal: number | null;
  tax_total: number | null;
  grand_total: number | null;
  lines: BigfoxParsedLine[];
  uncertain_fields: string[];
  warnings: string[];
};

/**
 * Shape expected by the `create_bigfox_sales_order` / `update_bigfox_sales_order`
 * RPC `p_lines` argument. Quantities are integers (the database column is INT
 * with a `> 0` check), prices/totals are numeric.
 */
export type BigfoxRpcLine = {
  line_no: number;
  product_id: string | null;
  sub_product_id: string | null;
  unmatched_code: string | null;
  unmatched_name: string | null;
  original_requested_qty: number;
  ordered_qty: number;
  unit_price: number;
  tax_rate: number;
  line_subtotal: number;
  line_total: number;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

const positiveNumber = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Convert PDF-extracted lines into the RPC line payload. Lines without a usable
 * positive integer quantity are dropped because the database rejects
 * `ordered_qty <= 0`.
 */
export function parsedLinesToRpcLines(
  lines: BigfoxParsedLine[] | null | undefined,
): BigfoxRpcLine[] {
  if (!Array.isArray(lines)) return [];
  const mapped: BigfoxRpcLine[] = [];
  for (const line of lines.slice(0, 500)) {
    const qtyRaw = Number(line?.quantity);
    if (!Number.isFinite(qtyRaw)) continue;
    const qty = Math.round(qtyRaw);
    if (qty < 1) continue;
    const unitPrice = round2(positiveNumber(line?.unit_price));
    const taxRate = round2(positiveNumber(line?.tax_rate));
    const subtotal =
      line?.subtotal != null && Number.isFinite(Number(line.subtotal))
        ? round2(Math.max(Number(line.subtotal), 0))
        : round2(qty * unitPrice);
    const totalRaw = Number(line?.total);
    const lineTotal = Number.isFinite(totalRaw) && totalRaw > 0
      ? round2(totalRaw)
      : round2(subtotal + subtotal * (taxRate / 100));
    const code = line?.product_code?.trim() || null;
    const description = line?.description?.trim() || null;
    mapped.push({
      line_no: mapped.length + 1,
      product_id: null,
      sub_product_id: null,
      unmatched_code: code ? code.slice(0, 120) : null,
      unmatched_name: description ? description.slice(0, 500) : code,
      original_requested_qty: qty,
      ordered_qty: qty,
      unit_price: unitPrice,
      tax_rate: taxRate,
      line_subtotal: subtotal,
      line_total: lineTotal,
    });
  }
  return mapped;
}

export function totalsFromRpcLines(lines: BigfoxRpcLine[]): {
  subtotal: number;
  tax_total: number;
  grand_total: number;
} {
  let subtotal = 0;
  let grandTotal = 0;
  for (const line of lines) {
    subtotal += line.line_subtotal;
    grandTotal += line.line_total;
  }
  subtotal = round2(subtotal);
  grandTotal = round2(grandTotal);
  const tax = round2(Math.max(grandTotal - subtotal, 0));
  return { subtotal, tax_total: tax, grand_total: round2(subtotal + tax) };
}

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/;

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

function parseNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[, ]/g, "").replace(/[^\d.]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export async function extractAndParseBigfoxSalesOrder(file: File): Promise<{
  extraction: { text: string; pageCount: number | null; scannedLikely: boolean; warnings: string[] };
  parsed: BigfoxParsedSalesOrder;
}> {
  const extraction = await extractPdfText(file);
  const text = extraction.text || "";
  const uncertain: string[] = [];

  const customer_name = firstMatch(text, [
    /customer\s*name\s*[:\-]\s*(.+)/i,
    /buyer\s*[:\-]\s*(.+)/i,
    /m\/s\.?\s*(.+)/i,
  ]);
  if (!customer_name) uncertain.push("customer_name");

  const gstinMatch = text.match(GSTIN_RE);
  const customer_gstin = gstinMatch ? gstinMatch[0] : null;
  if (!customer_gstin) uncertain.push("customer_gstin");

  const so_number = firstMatch(text, [
    /sales\s*order\s*(?:no|number|#)\s*[:\-]\s*([A-Z0-9\-\/]+)/i,
    /order\s*(?:no|number|#)\s*[:\-]\s*([A-Z0-9\-\/]+)/i,
    /so\s*(?:no|number|#)\s*[:\-]\s*([A-Z0-9\-\/]+)/i,
    /proforma\s*(?:no|number|#)\s*[:\-]\s*([A-Z0-9\-\/]+)/i,
  ]);
  if (!so_number) uncertain.push("so_number");

  const dateRaw = firstMatch(text, [
    /date\s*[:\-]\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i,
    /order\s*date\s*[:\-]\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i,
  ]);
  const order_date = dateRaw;
  if (!order_date) uncertain.push("order_date");

  const subtotal = parseNumber(firstMatch(text, [/sub\s*total\s*[:\-]?\s*([\d,\.]+)/i]));
  const tax_total = parseNumber(firstMatch(text, [/tax\s*(?:total|amount)?\s*[:\-]?\s*([\d,\.]+)/i, /gst\s*[:\-]?\s*([\d,\.]+)/i]));
  const grand_total = parseNumber(firstMatch(text, [/grand\s*total\s*[:\-]?\s*([\d,\.]+)/i, /total\s*amount\s*[:\-]?\s*([\d,\.]+)/i, /total\s*[:\-]?\s*([\d,\.]+)/i]));
  if (subtotal === null) uncertain.push("subtotal");
  if (grand_total === null) uncertain.push("grand_total");

  // Line parsing: look for lines containing at least two numbers (qty + price)
  const lines: BigfoxParsedLine[] = [];
  const textLines = text.split(/\r?\n/);
  for (const rawLine of textLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const numbers = trimmed.match(/[\d,]+\.?\d*/g);
    if (!numbers || numbers.length < 2) continue;
    // Heuristic: first token may be product code
    const tokens = trimmed.split(/\s+/);
    const codeCandidate = /^[A-Z0-9\-\/]{3,}$/i.test(tokens[0]) ? tokens[0] : null;
    const qty = parseNumber(numbers[0]);
    const price = parseNumber(numbers.length >= 3 ? numbers[numbers.length - 2] : null);
    const total = parseNumber(numbers[numbers.length - 1]);
    // Only accept if qty looks like a quantity (integer-ish) and total present
    if (qty === null || total === null) continue;
    lines.push({
      product_code: codeCandidate,
      description: codeCandidate ? tokens.slice(1).join(" ") : trimmed,
      quantity: qty,
      unit_price: price,
      tax_rate: null,
      tax_amount: null,
      subtotal: price !== null ? qty * price : null,
      total,
      uncertain: true,
    });
  }

  if (lines.length === 0) {
    uncertain.push("lines");
  }

  const parsed: BigfoxParsedSalesOrder = {
    customer_name,
    customer_gstin,
    so_number,
    order_date,
    subtotal,
    tax_total,
    grand_total,
    lines,
    uncertain_fields: uncertain,
    warnings: extraction.warnings,
  };

  return { extraction, parsed };
}