import type { Product } from "@/lib/types";
import {
  matchProductLine,
  type IncomingPoMatchStatus,
  type IncomingSubProduct,
} from "@/lib/incoming-po";

/**
 * Best-effort, dependency-free PDF text extraction.
 *
 * Limitations (documented in the Phase 1 report):
 *  - Only uncompressed streams and FlateDecode streams are handled.
 *  - Font encoding maps (ToUnicode) are not interpreted; text that uses a
 *    custom encoding may come out garbled. Such documents fall back to manual
 *    entry instead of being rejected.
 *  - Scanned PDFs contain no text layer. OCR is NOT performed in this build;
 *    the UI clearly asks the reviewer to enter the details manually.
 */

const latin1 = new TextDecoder("latin1");

export type PdfExtraction = {
  text: string;
  pageCount: number | null;
  scannedLikely: boolean;
  warnings: string[];
};

export type ParsedPoLine = {
  raw_code: string | null;
  raw_description: string | null;
  raw_quantity: number | null;
  raw_unit: string | null;
  raw_rate: number | null;
  raw_payload: Record<string, unknown>;
  product_id: string | null;
  sub_product_id: string | null;
  match_status: IncomingPoMatchStatus;
  match_confidence: number | null;
  quantity: number | null;
  unit: string | null;
  unit_price: number;
  notes: string | null;
};

export type ParsedProductionOrder = {
  customerName: string | null;
  customerId: string | null;
  poNumber: string | null;
  poDate: string | null;
  requiredDeliveryDate: string | null;
  lines: ParsedPoLine[];
  warnings: string[];
};

export type ExtractedProductionOrder = {
  extraction: PdfExtraction;
  parsed: ParsedProductionOrder;
  extractionStatus: "extracted" | "needs_review" | "failed" | "manual";
  extractionSource: "text" | "manual";
};

async function inflate(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof DecompressionStream === "undefined") return null;
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const stream = new Blob([bytes as unknown as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream(format));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // try the next format
    }
  }
  return null;
}

function decodePdfLiteral(raw: string): string {
  const inner = raw.slice(1, -1);
  return inner
    .replace(/\\\r?\n/g, "")
    .replace(/\\([nrtbf()\\])/g, (_m, ch: string) => {
      switch (ch) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "b":
          return "\b";
        case "f":
          return "\f";
        default:
          return ch;
      }
    })
    .replace(/\\([0-7]{1,3})/g, (_m, oct: string) => String.fromCharCode(parseInt(oct, 8) & 0xff))
    .replace(/\\(.)/g, "$1");
}

function decodeHexString(raw: string): string {
  let hex = raw.slice(1, -1).replace(/\s+/g, "");
  if (hex.length % 2 === 1) hex += "0";
  if (!hex) return "";
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  // Common pattern for UTF-16BE text: every high byte is zero.
  let highBytesZero = true;
  for (let i = 0; i < bytes.length; i += 2) {
    if (bytes[i] !== 0) {
      highBytesZero = false;
      break;
    }
  }
  if (highBytesZero && bytes.length >= 2) {
    try {
      return new TextDecoder("utf-16be").decode(bytes);
    } catch {
      // fall through to latin1
    }
  }
  return latin1.decode(bytes);
}

function contentStreamToText(content: string): string {
  const tokenRe =
    /\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]+>|Tj|TJ|Td|TD|T\*|BT|ET|'|"|-?\d+(?:\.\d+)?/g;

  let result = "";
  let pendingSpace = false;
  let lastTokenWasString = false;

  const append = (value: string) => {
    if (!value) return;
    if (pendingSpace && result && !result.endsWith("\n") && !result.endsWith(" ")) {
      result += " ";
    }
    result += value;
    pendingSpace = false;
    lastTokenWasString = true;
  };

  const newline = () => {
    if (result && !result.endsWith("\n")) result += "\n";
    pendingSpace = false;
  };

  for (const match of content.matchAll(tokenRe)) {
    const token = match[0];
    if (!token) continue;

    if (token.startsWith("(")) {
      append(decodePdfLiteral(token));
      continue;
    }
    if (token.startsWith("<") && token.endsWith(">")) {
      append(decodeHexString(token));
      continue;
    }

    switch (token) {
      case "Td":
      case "TD":
      case "T*":
      case "ET":
        newline();
        break;
      case "Tj":
      case "TJ":
        pendingSpace = false;
        break;
      case "'":
      case '"':
        newline();
        break;
      default:
        if (/^-?\d+(?:\.\d+)?$/.test(token)) {
          const amount = Number(token);
          if (lastTokenWasString && amount <= -120) pendingSpace = true;
        }
        break;
    }
  }

  return result
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function readableScore(text: string): number {
  const visible = text.replace(/\s+/g, "");
  if (!visible) return 0;
  let good = 0;
  for (const ch of visible) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 46 ||
      code === 44 ||
      code === 47 ||
      code === 45 ||
      code === 40 ||
      code === 41 ||
      code === 38
    ) {
      good += 1;
    }
  }
  return good / visible.length;
}

export async function extractPdfText(file: File): Promise<PdfExtraction> {
  const warnings: string[] = [];
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return {
      text: "",
      pageCount: null,
      scannedLikely: true,
      warnings: ["The file could not be read. Enter the order details manually."],
    };
  }

  const raw = latin1.decode(bytes);
  if (!raw.startsWith("%PDF-")) {
    warnings.push("The file does not start with a PDF signature; enter details manually.");
  }

  const pageMatches = raw.match(/\/Type\s*\/Page\b/g);
  const pageCount = pageMatches ? pageMatches.length : null;

  const streamRe = /stream\r?\n/g;
  const chunks: string[] = [];
  const seen = new Set<string>();

  for (const match of raw.matchAll(streamRe)) {
    const start = (match.index ?? 0) + match[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;

    const dictStart = raw.lastIndexOf("<<", match.index ?? 0);
    const dict = raw.slice(Math.max(0, dictStart), match.index);

    let data = bytes.slice(start, end);
    // Trim the EOL immediately before endstream.
    if (data.length && data[data.length - 1] === 10) data = data.slice(0, -1);
    if (data.length && data[data.length - 1] === 13) data = data.slice(0, -1);

    if (/\/FlateDecode/.test(dict)) {
      const inflated = await inflate(data);
      if (!inflated) continue;
      data = inflated;
    } else if (/\/Filter/.test(dict)) {
      // Other filters (LZW, ASCII85, JBIG2, DCT...) are not decoded here.
      continue;
    }

    const content = latin1.decode(data);
    if (!/\bBT\b/.test(content) || (!content.includes("Tj") && !content.includes("TJ"))) {
      continue;
    }

    const text = contentStreamToText(content);
    if (text && !seen.has(text)) {
      seen.add(text);
      chunks.push(text);
    }
  }

  let text = chunks.join("\n").trim();

  // Drop streams that decoded to noise rather than real text.
  if (text && readableScore(text) < 0.45) {
    warnings.push(
      "The PDF text layer could not be decoded reliably (custom font encoding). Enter details manually.",
    );
    text = "";
  }

  if (!text) {
    warnings.push(
      "No selectable text was found. This looks like a scanned PDF. OCR is not available in this build, so enter the details manually — the PDF is still preserved.",
    );
  }

  return {
    text,
    pageCount,
    scannedLikely: !text,
    warnings,
  };
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function normaliseDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw
    .trim()
    .replace(/(\d)(st|nd|rd|th)\b/gi, "$1")
    .replace(/,/g, " ");
  if (!value) return null;

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(value);
  if (match) {
    let year = Number(match[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    return isoDate(year, Number(match[2]), Number(match[1]));
  }

  match = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(value);
  if (match) {
    const month = MONTHS[match[2].toLowerCase()];
    if (month) return isoDate(Number(match[3]), month, Number(match[1]));
  }

  match = /^([A-Za-z]+)\s+(\d{1,2})\s+(\d{4})$/.exec(value);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    if (month) return isoDate(Number(match[3]), month, Number(match[2]));
  }

  return null;
}

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      const value = match[1].trim().replace(/\s{2,}/g, " ");
      if (value) return value;
    }
  }
  return null;
}

function extractCustomer(text: string): string | null {
  const labelled = firstMatch(text, [
    /(?:customer|buyer|client)\s*(?:name)?\s*[:-]\s*([^\n]{2,80})/i,
    /(?:bill\s*to|billed\s*to|ship\s*to)\s*[:-]\s*([^\n]{2,80})/i,
    /(?:m\/s\.?|messrs\.?)\s*[:-]?\s*([^\n]{2,80})/i,
  ]);
  if (labelled) return cleanLabelValue(labelled);

  // Fall back to a line that looks like a company name, but never a heading.
  const lines = text.split(/\n+/).map((l) => l.trim());
  for (const line of lines.slice(0, 20)) {
    if (!line || line.length < 3 || line.length > 80) continue;
    if (/\b(purchase|order|po\s*(?:no|number)|invoice|date|quotation)\b/i.test(line)) continue;
    if (/(pvt|private|limited|ltd|llp|industries|enterprises|traders|company|corp)\b/i.test(line)) {
      return cleanLabelValue(line);
    }
  }
  return null;
}

function cleanLabelValue(value: string): string {
  return value
    .replace(/\s{2,}.*$/, "")
    .replace(/[|;]+.*$/, "")
    .trim()
    .slice(0, 120);
}

function extractDateByLabels(text: string, labels: string[]): string | null {
  for (const label of labels) {
    const re = new RegExp(
      `${label}\\s*(?:date)?\\s*[:\\-]?\\s*([0-9]{1,4}[\\-/.]\\s*[0-9A-Za-z]{1,9}[\\-/.]?\\s*[0-9]{0,4}|[0-9]{1,2}\\s+[A-Za-z]{3,9}\\s+[0-9]{4}|[A-Za-z]{3,9}\\s+[0-9]{1,2}\\s*,?\\s*[0-9]{4})`,
      "i",
    );
    const match = re.exec(text);
    if (match?.[1]) {
      const parsed = normaliseDate(match[1]);
      if (parsed) return parsed;
    }
  }
  return null;
}

function extractPoNumber(text: string): string | null {
  // `[^\S\n]` is horizontal whitespace only. Using `\s` here would let the
  // pattern jump to the next line and capture the document heading instead of
  // the number (e.g. "Purchase Order\nPO Number: PO-1" -> "PO").
  const patterns = [
    /(?:p\.?[^\S\n]*o\.?[^\S\n]*(?:no|number|#)\.?|purchase[^\S\n]*order[^\S\n]*(?:no|number|#)\.?)[^\S\n]*[:#-][^\S\n]*([A-Z0-9][A-Z0-9/_.-]{1,40})/i,
    /(?:p\.?[^\S\n]*o\.?[^\S\n]*(?:no|number|#)\.?)[^\S\n]*(?:[:#-][^\S\n]*)?([A-Z0-9][A-Z0-9/_.-]{1,40})/i,
    /(?:order[^\S\n]*(?:no|number|#)\.?)[^\S\n]*[:#-]?[^\S\n]*([A-Z0-9][A-Z0-9/_.-]{1,40})/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const value = match?.[1]?.replace(/[.,;:]+$/, "").trim();
    if (value) return value;
  }
  return null;
}

function cleanToken(value: string): string {
  return value.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").trim();
}

function parseNumber(raw: string): number | null {
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  return value;
}

const IGNORE_LINE_RE =
  /\b(total|sub\s*total|grand\s*total|gst|tax|invoice|po\s*(?:no|number)|purchase\s*order|date|terms|conditions|authori[sz]ed|signature|thank|address|phone|email|gstin|pan|cgst|sgst|igst|hsn|amount|rate|price|delivery|payment|bank)\b/i;

function extractLines(
  text: string,
  products: Product[],
  subProducts: IncomingSubProduct[],
): ParsedPoLine[] {
  const lines = text.split(/\n+/);
  const results: ParsedPoLine[] = [];

  const pushLine = (raw: string, descriptionRaw: string, quantityRaw: string, unitRaw?: string) => {
    const description = descriptionRaw.replace(/\s{2,}/g, " ").trim();
    if (!description || description.length > 120) return;
    if (IGNORE_LINE_RE.test(description) && !products.some((p) => sameName(p.code, description))) {
      return;
    }

    const quantity = parseNumber(quantityRaw);
    if (quantity === null || quantity <= 0 || quantity > 999999999) return;

    // The first token is usually the product code. Keep the whole description
    // as raw text so the reviewer can correct it.
    const leading = cleanToken(description.split(/\s+/)[0] ?? "");
    const codeCandidate =
      leading && /[A-Za-z]/.test(leading) && /\d/.test(leading) ? leading : null;

    const match = matchProductLine(codeCandidate, description, products, subProducts);

    const product = match.productId
      ? (products.find((p) => p.id === match.productId) ?? null)
      : null;
    const unit =
      unitRaw?.trim() ||
      product?.unit ||
      (/\b(pcs|nos|units?|sets?|kg|box|cartons?)\b/i.exec(description)?.[1] ?? "").trim() ||
      null;

    const key = `${(codeCandidate ?? "").toLowerCase()}|${quantity}|${description.toLowerCase()}`;
    if (results.some((r) => r.raw_payload.__key === key)) return;

    results.push({
      raw_code: codeCandidate,
      raw_description: description,
      raw_quantity: quantity,
      raw_unit: unit,
      raw_rate: null,
      raw_payload: { __key: key, raw_line: raw },
      product_id: match.productId,
      sub_product_id: match.subProductId,
      match_status: match.status,
      match_confidence: match.confidence,
      quantity,
      unit,
      unit_price: 0,
      notes: match.reason ?? null,
    });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length < 4) continue;
    if (/^(page\s+\d+|sr\.?\s*no|s\.?\s*no|item|description|qty|quantity|unit)\b/i.test(trimmed)) {
      continue;
    }

    // Preferred: at least two spaces separate description and quantity.
    let match =
      /^(?:\d{1,3}[.)]\s+)?([A-Za-z0-9][A-Za-z0-9 &./_()#-]{1,80}?)\s{2,}(\d{1,6}(?:[.,]\d{1,3})?)\s*(pcs|nos?|units?|sets?|kg|boxes?|cartons?)?\b/i.exec(
        trimmed,
      );
    if (!match) {
      // Fallback: the LAST number on the line is the quantity. The description
      // group is greedy so an embedded number ("Chair 12") is not mistaken for
      // the quantity, and the unit is optional.
      match =
        /^(?:\d{1,3}[.)]\s+)?([A-Za-z0-9][A-Za-z0-9 &./_()#-]{1,80})\s+(\d{1,6}(?:[.,]\d{1,3})?)\s*(pcs|nos?|units?|sets?|kg|boxes?|cartons?)?\s*$/i.exec(
          trimmed,
        );
    }
    if (match) {
      pushLine(trimmed, match[1], match[2], match[3]);
    }
  }

  // Targeted fallback: look for known product codes on their own line and take
  // the last number on that line as the quantity. This runs only when nothing
  // above matched, so it cannot override normal parsing.
  if (results.length === 0) {
    for (const product of products) {
      const code = (product.code ?? "").trim();
      if (!code || code.length < 2) continue;

      const codeRe = new RegExp(`(^|\\s)${escapeRegExp(code)}(?=\\s|$)`, "i");
      const line = lines.map((l) => l.trim()).find((l) => codeRe.test(l));
      if (!line) continue;

      const tail = line.replace(codeRe, " ").trim();
      const numbers = tail.match(/\d{1,6}(?:[.,]\d{1,3})?/g);
      if (!numbers?.length) continue;

      const unitMatch = /\b(pcs|nos?|units?|sets?|kg|boxes?|cartons?)\b/i.exec(tail);
      pushLine(line, `${code} ${product.name}`, numbers[numbers.length - 1], unitMatch?.[1]);
      if (results.length >= 200) break;
    }
  }

  return results.slice(0, 200);
}

function sameName(a: string | null | undefined, b: string): boolean {
  const left = (a ?? "").trim().toLowerCase();
  const right = b.trim().toLowerCase();
  return !!left && (left === right || right.includes(left) || left.includes(right));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parsePoText(
  text: string,
  products: Product[],
  subProducts: IncomingSubProduct[],
  customers: { id: string; name: string }[] = [],
): ParsedProductionOrder {
  const warnings: string[] = [];
  if (!text.trim()) {
    return {
      customerName: null,
      customerId: null,
      poNumber: null,
      poDate: null,
      requiredDeliveryDate: null,
      lines: [],
      warnings: ["No readable text was found in the PDF. Enter the order manually."],
    };
  }

  const customerName = extractCustomer(text);
  let customerId: string | null = null;
  if (customerName) {
    const matches = customers.filter(
      (c) => c.name.trim().toLowerCase() === customerName.trim().toLowerCase(),
    );
    if (matches.length === 1) customerId = matches[0].id;
    else if (matches.length > 1) {
      warnings.push("More than one customer matches the extracted name; select one manually.");
    }
  }

  const poNumber = extractPoNumber(text);
  if (!poNumber) warnings.push("PO number was not detected; enter it manually.");

  const poDate = extractDateByLabels(text, ["p\\.?o\\.?\\s*date", "order\\s*date"]);
  if (!poDate) warnings.push("PO date was not detected; enter it manually.");

  const requiredDeliveryDate = extractDateByLabels(text, [
    "required\\s*delivery",
    "delivery\\s*date",
    "due\\s*date",
    "expected\\s*delivery",
  ]);

  const lines = extractLines(text, products, subProducts);
  if (lines.length === 0) {
    warnings.push(
      "No product lines could be detected automatically. Add the product lines manually.",
    );
  } else {
    const unresolved = lines.filter((l) => !l.product_id).length;
    if (unresolved > 0) {
      warnings.push(
        `${unresolved} line(s) could not be matched to a product. Resolve them before confirmation.`,
      );
    }
    const ambiguous = lines.filter((l) => l.match_status === "ambiguous").length;
    if (ambiguous > 0) {
      warnings.push(`${ambiguous} line(s) matched more than one product; choose the correct one.`);
    }
  }

  return {
    customerName,
    customerId,
    poNumber,
    poDate,
    requiredDeliveryDate,
    lines,
    warnings,
  };
}

export async function extractAndParsePdf(
  file: File,
  products: Product[],
  subProducts: IncomingSubProduct[],
  customers: { id: string; name: string }[] = [],
): Promise<ExtractedProductionOrder> {
  const extraction = await extractPdfText(file);
  const parsed = parsePoText(extraction.text, products, subProducts, customers);

  let extractionStatus: ExtractedProductionOrder["extractionStatus"] = "extracted";
  if (!extraction.text) extractionStatus = "failed";
  else if (parsed.lines.length === 0 || parsed.warnings.length > 0)
    extractionStatus = "needs_review";

  return {
    extraction,
    parsed: { ...parsed, warnings: [...extraction.warnings, ...parsed.warnings] },
    extractionStatus,
    extractionSource: extraction.text ? "text" : "manual",
  };
}
