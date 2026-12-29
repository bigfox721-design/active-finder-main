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

type PdfToken =
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "name"; value: string }
  | { kind: "op"; value: string }
  | { kind: "array"; items: PdfToken[] };

type TextMatrix = { a: number; b: number; c: number; d: number; e: number; f: number };

type PositionedText = {
  x: number;
  y: number;
  text: string;
  fontSize: number;
  width: number;
};

const identityMatrix = (): TextMatrix => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

function tokenizeContent(content: string): PdfToken[] {
  let index = 0;
  const length = content.length;

  const isWhitespace = (ch: string) => /\s/.test(ch);
  const isDelimiter = (ch: string) => isWhitespace(ch) || "()<>[]{}/%".includes(ch);

  const skipWhitespaceAndComments = () => {
    while (index < length) {
      const ch = content[index];
      if (isWhitespace(ch)) {
        index += 1;
        continue;
      }
      if (ch === "%") {
        while (index < length && content[index] !== "\n" && content[index] !== "\r") {
          index += 1;
        }
        continue;
      }
      break;
    }
  };

  const parseValue = (): PdfToken | null => {
    skipWhitespaceAndComments();
    if (index >= length) return null;
    const ch = content[index];

    if (ch === "(") {
      const start = index;
      let depth = 1;
      index += 1;
      while (index < length && depth > 0) {
        const current = content[index];
        if (current === "\\") {
          index += 2;
          continue;
        }
        if (current === "(") depth += 1;
        else if (current === ")") depth -= 1;
        index += 1;
      }
      return { kind: "string", value: decodePdfLiteral(content.slice(start, index)) };
    }

    if (ch === "<") {
      if (content[index + 1] === "<") {
        // Dictionary object: not needed for text extraction. Skip it whole.
        let depth = 0;
        while (index < length) {
          if (content[index] === "<" && content[index + 1] === "<") {
            depth += 1;
            index += 2;
            continue;
          }
          if (content[index] === ">" && content[index + 1] === ">") {
            depth -= 1;
            index += 2;
            if (depth <= 0) break;
            continue;
          }
          index += 1;
        }
        return null;
      }
      const end = content.indexOf(">", index + 1);
      if (end < 0) {
        index = length;
        return null;
      }
      const value = decodeHexString(content.slice(index, end + 1));
      index = end + 1;
      return { kind: "string", value };
    }

    if (ch === "[") {
      index += 1;
      const items: PdfToken[] = [];
      while (index < length) {
        skipWhitespaceAndComments();
        if (content[index] === "]") {
          index += 1;
          break;
        }
        const item = parseValue();
        if (item) items.push(item);
        else if (index < length && content[index] !== "]") index += 1;
      }
      return { kind: "array", items };
    }

    if (ch === "/") {
      const start = index;
      index += 1;
      while (index < length && !isDelimiter(content[index])) index += 1;
      return { kind: "name", value: content.slice(start + 1, index) };
    }

    const numberMatch = /^[+-]?(?:\d+\.?\d*|\.\d+)/.exec(content.slice(index));
    if (numberMatch) {
      index += numberMatch[0].length;
      return { kind: "number", value: Number(numberMatch[0]) };
    }

    const start = index;
    while (index < length && !isDelimiter(content[index])) index += 1;
    if (index === start) {
      index += 1;
      return null;
    }
    const word = content.slice(start, index);
    if (word === "BI") {
      // Inline image: skip the binary payload up to the EI marker.
      const end = content.indexOf("EI", index);
      index = end < 0 ? length : end + 2;
      return null;
    }
    return { kind: "op", value: word };
  };

  const tokens: PdfToken[] = [];
  while (index < length) {
    const token = parseValue();
    if (token) tokens.push(token);
  }
  return tokens;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    if (ch === " " || ch === "\t") units += 0.28;
    else if (/[0-9]/.test(ch)) units += 0.5;
    else if (/[A-Z]/.test(ch)) units += 0.62;
    else if (/[a-z]/.test(ch)) units += 0.5;
    else if (/[.,:;'|!]/.test(ch)) units += 0.26;
    else if (/[-/]/.test(ch)) units += 0.34;
    else units += 0.55;
  }
  return units * fontSize;
}

function contentStreamToRuns(content: string): PositionedText[] {
  const tokens = tokenizeContent(content);
  const runs: PositionedText[] = [];
  let matrix = identityMatrix();
  let lineMatrix = identityMatrix();
  let leading = 0;
  let fontSize = 10;
  let charSpacing = 0;
  let wordSpacing = 0;
  let operands: PdfToken[] = [];

  const operandNumbers = () =>
    operands
      .filter((token): token is { kind: "number"; value: number } => token.kind === "number")
      .map((token) => token.value);

  const lastString = (): string | null => {
    for (let i = operands.length - 1; i >= 0; i -= 1) {
      const token = operands[i];
      if (token.kind === "string") return token.value;
    }
    return null;
  };

  const lastArray = (): PdfToken[] | null => {
    for (let i = operands.length - 1; i >= 0; i -= 1) {
      const token = operands[i];
      if (token.kind === "array") return token.items;
    }
    return null;
  };

  const moveToNextLine = () => {
    lineMatrix = {
      ...lineMatrix,
      e: lineMatrix.e - leading * lineMatrix.c,
      f: lineMatrix.f - leading * lineMatrix.d,
    };
    matrix = { ...lineMatrix };
  };

  const show = (value: string) => {
    if (!value) return;
    const width = estimateTextWidth(value, fontSize);
    runs.push({ x: matrix.e, y: matrix.f, text: value, fontSize, width });
    const spaces = value.split(" ").length - 1;
    matrix = {
      ...matrix,
      e: matrix.e + width + charSpacing * value.length + wordSpacing * spaces,
    };
  };

  for (const token of tokens) {
    if (token.kind !== "op") {
      operands.push(token);
      continue;
    }

    const numbers = operandNumbers();
    switch (token.value) {
      case "BT":
        matrix = identityMatrix();
        lineMatrix = identityMatrix();
        break;
      case "ET":
        break;
      case "Tm": {
        const values = numbers.slice(-6);
        if (values.length === 6) {
          matrix = {
            a: values[0],
            b: values[1],
            c: values[2],
            d: values[3],
            e: values[4],
            f: values[5],
          };
          lineMatrix = { ...matrix };
        }
        break;
      }
      case "Td": {
        const [tx = 0, ty = 0] = numbers.slice(-2);
        lineMatrix = {
          ...lineMatrix,
          e: lineMatrix.e + tx * lineMatrix.a + ty * lineMatrix.c,
          f: lineMatrix.f + tx * lineMatrix.b + ty * lineMatrix.d,
        };
        matrix = { ...lineMatrix };
        break;
      }
      case "TD": {
        const [tx = 0, ty = 0] = numbers.slice(-2);
        leading = -ty;
        lineMatrix = {
          ...lineMatrix,
          e: lineMatrix.e + tx * lineMatrix.a + ty * lineMatrix.c,
          f: lineMatrix.f + tx * lineMatrix.b + ty * lineMatrix.d,
        };
        matrix = { ...lineMatrix };
        break;
      }
      case "T*":
        moveToNextLine();
        break;
      case "TL":
        leading = numbers.at(-1) ?? leading;
        break;
      case "Tf": {
        const size = numbers.at(-1);
        if (size && size > 0) fontSize = size;
        break;
      }
      case "Tc":
        charSpacing = numbers.at(-1) ?? 0;
        break;
      case "Tw":
        wordSpacing = numbers.at(-1) ?? 0;
        break;
      case "Tj": {
        const value = lastString();
        if (value) show(value);
        break;
      }
      case "TJ": {
        const items = lastArray();
        if (items) {
          for (const item of items) {
            if (item.kind === "string") show(item.value);
            else if (item.kind === "number") {
              // Positive TJ adjustments move the next glyph left.
              matrix = {
                ...matrix,
                e: matrix.e - (item.value / 1000) * fontSize,
              };
            }
          }
        }
        break;
      }
      case "'": {
        moveToNextLine();
        const value = lastString();
        if (value) show(value);
        break;
      }
      case '"': {
        const values = numbers.slice(-2);
        wordSpacing = values[0] ?? wordSpacing;
        charSpacing = values[1] ?? charSpacing;
        moveToNextLine();
        const value = lastString();
        if (value) show(value);
        break;
      }
      default:
        break;
    }

    operands = [];
  }

  return runs;
}

function positionedRunsToText(runs: PositionedText[]): string[] {
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; tolerance: number; runs: PositionedText[] }[] = [];

  for (const run of sorted) {
    const tolerance = Math.max(1.5, Math.min(8, run.fontSize * 0.6));
    let row = rows.find(
      (entry) => Math.abs(entry.y - run.y) <= Math.max(entry.tolerance, tolerance),
    );
    if (!row) {
      row = { y: run.y, tolerance, runs: [] };
      rows.push(row);
    }
    row.runs.push(run);
    row.y = row.runs.reduce((sum, entry) => sum + entry.y, 0) / row.runs.length;
    row.tolerance = Math.max(row.tolerance, tolerance);
  }

  return rows
    .map((row) => {
      const items = [...row.runs].sort((a, b) => a.x - b.x);
      let line = "";
      let previousEnd = Number.NEGATIVE_INFINITY;
      let previousFont = 10;

      for (const item of items) {
        const text = item.text.replace(/\r?\n/g, " ").replace(/^\s+|\s+$/g, "");
        if (!text) continue;
        if (!line) {
          line = text;
          previousEnd = item.x + item.width;
          previousFont = item.fontSize;
          continue;
        }

        const gap = item.x - previousEnd;
        const tight = Math.max(0.5, Math.min(previousFont, item.fontSize) * 0.12);
        const wide = Math.max(2, Math.min(previousFont, item.fontSize) * 0.8);
        let separator = "";
        if (gap > wide) separator = "  ";
        else if (gap > tight) separator = " ";

        // Never add a separator when the neighbouring run already supplies it.
        if (line.endsWith(" ") || text.startsWith(" ")) separator = "";
        line += separator + text;
        previousEnd = Math.max(previousEnd, item.x + item.width);
        previousFont = item.fontSize;
      }

      return line.trim();
    })
    .filter(Boolean);
}

export function contentStreamToText(content: string): string {
  return positionedRunsToText(contentStreamToRuns(content)).join("\n");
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

const PO_NUMBER_STOPWORDS = new Set([
  "mentioned",
  "mention",
  "refer",
  "reference",
  "above",
  "below",
  "attached",
  "enclosed",
  "same",
  "per",
  "as",
  "no",
  "number",
  "date",
  "order",
  "purchase",
]);

function isPlausiblePoNumber(value: string): boolean {
  if (value.length < 2 || value.length > 41) return false;
  if (!/\d/.test(value)) return false;
  if (PO_NUMBER_STOPWORDS.has(value.toLowerCase())) return false;
  return true;
}

export function extractPoNumber(text: string): string | null {
  // `[^\S\n]` is horizontal whitespace only. Using `\s` here would let the
  // pattern jump to the next line and capture the document heading instead of
  // the number (e.g. "Purchase Order\nPO Number: PO-1" -> "PO").
  const label =
    "(?:p\\.?[^\\S\\n]*o\\.?[^\\S\\n]*(?:no|number|#)\\.?|purchase[^\\S\\n]*order[^\\S\\n]*(?:no|number|#)\\.?|order[^\\S\\n]*(?:no|number|#)\\.?)";
  const patterns = [
    new RegExp(`${label}[^\\S\\n]*[:#-][^\\S\\n]*([A-Z0-9][A-Z0-9/_.-]{1,40})`, "gi"),
    new RegExp(`${label}[^\\S\\n]+([A-Z0-9][A-Z0-9/_.-]{1,40})`, "gi"),
  ];

  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1]?.replace(/[.,;:]+$/, "").trim();
      if (value && isPlausiblePoNumber(value)) return value;
    }
  }

  // Cell-per-line PDFs may put the label and value on different lines. Use the
  // same line first, then the immediately following line, but still validate
  // the candidate so a filler word can never be saved as the PO number.
  const lines = text.split(/\n+/);
  const labelRe = /\b(?:p\.?o\.?|purchase\s*order|order)\s*(?:no|number|#)\b/i;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!labelRe.test(line)) continue;
    const tail = line.replace(labelRe, " ");
    const candidates = [
      tail.split(/\s+/).find(Boolean) ?? "",
      lines[index + 1]?.split(/\s+/)[0] ?? "",
    ];
    for (const candidate of candidates) {
      const value = candidate.replace(/[.,;:]+$/, "").trim();
      if (value && isPlausiblePoNumber(value)) return value;
    }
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

const HEADER_START_RE =
  /^(?:page\s+\d+|sr\.?\s*no|s\.?\s*no|total|sub\s*total|grand\s*total|gst|tax|invoice)\b/i;
const HEADER_PHRASE_RE =
  /\b(?:po|purchase\s*order|order|invoice|delivery|due|quotation)\s*(?:no|number|date)\b|\b(?:gstin|cgst|sgst|igst|hsn|phone|email|terms|conditions|authori[sz]ed|signature)\b/i;
const UNIT_RE =
  /\b(pcs|nos?|units?|sets?|kg|kgs|boxes?|cartons?|meters?|mtrs?|liters?|ltrs?|rolls?|sheets?|pairs?|dozen|dz)\b/i;
const NUMBER_RE = /(?<![\w.])\d[\d,]*(?:\.\d+)?(?![\w.])/g;

type NumericToken = { raw: string; value: number; start: number; end: number };

export type ParsedProductRow = {
  description: string;
  quantity: number;
  unit: string | null;
  rate: number | null;
  amount: number | null;
  note: string | null;
};

function numericTokens(line: string): NumericToken[] {
  const tokens: NumericToken[] = [];
  for (const match of line.matchAll(NUMBER_RE)) {
    const raw = match[0];
    const value = parseNumber(raw);
    if (value === null) continue;
    const start = match.index ?? 0;
    tokens.push({ raw, value, start, end: start + raw.length });
  }
  return tokens;
}

function findLastUnit(line: string): { index: number; unit: string; length: number } | null {
  const re =
    /\b(pcs|nos?|units?|sets?|kg|kgs|boxes?|cartons?|meters?|mtrs?|liters?|ltrs?|rolls?|sheets?|pairs?|dozen|dz)\b/gi;
  let last: { index: number; unit: string; length: number } | null = null;
  for (const match of line.matchAll(re)) {
    last = {
      index: match.index ?? 0,
      unit: match[1],
      length: match[0].length,
    };
  }
  return last;
}

function lastNonUnitAlphabeticEnd(
  line: string,
  unit: { index: number; length: number } | null,
): number {
  let last = 0;
  for (const match of line.matchAll(/[A-Za-z]+/g)) {
    const start = match.index ?? 0;
    if (unit && start === unit.index) continue;
    last = start + match[0].length;
  }
  return last;
}

function findConsistentTriple(
  numbers: NumericToken[],
  minimumStart: number,
): { qty: NumericToken; rate: NumericToken; amount: NumericToken } | null {
  const tail = numbers.filter((token) => token.start >= minimumStart).slice(-6);
  let best: { qty: NumericToken; rate: NumericToken; amount: NumericToken; error: number } | null =
    null;

  for (let i = 0; i < tail.length - 2; i += 1) {
    for (let j = i + 1; j < tail.length - 1; j += 1) {
      for (let k = j + 1; k < tail.length; k += 1) {
        const qty = tail[i].value;
        const rate = tail[j].value;
        const amount = tail[k].value;
        if (qty <= 0 || qty > 999999999 || rate < 0 || amount < 0) continue;

        const error = Math.abs(qty * rate - amount) / Math.max(1, Math.abs(amount));
        if (error > 0.05) continue;

        const candidate = { qty: tail[i], rate: tail[j], amount: tail[k], error };
        if (
          !best ||
          candidate.error < best.error - 1e-9 ||
          (Math.abs(candidate.error - best.error) <= 1e-9 &&
            (candidate.qty.start < best.qty.start ||
              (candidate.qty.start === best.qty.start &&
                candidate.amount.start > best.amount.start)))
        ) {
          best = candidate;
        }
      }
    }
  }

  return best;
}

/**
 * Parse one extracted table row without assuming a fixed column order.
 *
 * The row is interpreted from the right: a consistent quantity/rate/amount
 * triple is preferred, then a unit token (quantity immediately before it), then
 * the last numeric columns. This avoids treating a rate or an amount as the
 * quantity when a full row is present.
 */
export function parseProductRow(rawLine: string): ParsedProductRow | null {
  const line = rawLine
    .replace(/\r/g, " ")
    .replace(/^\s*\d{1,3}[.)]\s+/, "")
    .trim();
  if (!line || line.length < 4) return null;

  if (HEADER_START_RE.test(line) || HEADER_PHRASE_RE.test(line)) return null;
  if (/^(?:rate|price|amount|qty|quantity|unit)\b/i.test(line) && !UNIT_RE.test(line)) {
    return null;
  }

  const numbers = numericTokens(line);
  if (!numbers.length) return null;

  const unitMatch = findLastUnit(line);
  const minimumStart = lastNonUnitAlphabeticEnd(line, unitMatch);
  const triple = findConsistentTriple(numbers, minimumStart);

  let quantityToken: NumericToken | null = null;
  let rateToken: NumericToken | null = null;
  let amountToken: NumericToken | null = null;
  let note: string | null = null;

  if (triple) {
    quantityToken = triple.qty;
    rateToken = triple.rate;
    amountToken = triple.amount;
  } else if (unitMatch) {
    const before = numbers.filter((token) => token.end <= unitMatch.index);
    const after = numbers.filter((token) => token.start >= unitMatch.index + unitMatch.length);
    const candidate = before.at(-1) ?? null;
    if (candidate && candidate.start >= minimumStart) {
      quantityToken = candidate;
      rateToken = after[0] ?? null;
      amountToken = after.length > 1 ? after[after.length - 1] : null;
    }
  }

  if (!quantityToken) {
    const tail = numbers.filter((token) => token.start >= minimumStart).slice(-3);
    if (tail.length >= 2) {
      quantityToken = tail[0];
      rateToken = tail[1];
      amountToken = tail.length > 2 ? tail[tail.length - 1] : null;
      note = "Quantity and rate inferred from the last numeric columns; verify.";
    } else if (tail.length === 1) {
      quantityToken = tail[0];
      note = "Only one numeric value was found; quantity inferred, rate not detected.";
    }
  }

  if (!quantityToken) return null;
  const quantity = quantityToken.value;
  if (quantity <= 0 || quantity > 999999999) return null;

  let description = line.slice(0, quantityToken.start).trim();
  description = description.replace(/[-–—:;,]+$/, "").trim();
  if (description.length < 2) return null;
  if (!/[A-Za-z]/.test(description) && !/\d{2,}/.test(description)) return null;
  if (description.length > 500) description = description.slice(0, 500);

  const rate = rateToken ? rateToken.value : null;
  const amount = amountToken ? amountToken.value : null;
  if (rate !== null && rate < 0) return null;
  if (amount !== null && amount < 0) return null;

  return {
    description,
    quantity,
    unit: unitMatch?.unit ?? null,
    rate,
    amount,
    note,
  };
}

function extractLines(
  text: string,
  products: Product[],
  subProducts: IncomingSubProduct[],
): ParsedPoLine[] {
  const lines = text.split(/\n+/);
  const results: ParsedPoLine[] = [];

  const pushParsed = (raw: string, row: ParsedProductRow) => {
    const description = row.description.replace(/\s+/g, " ").trim();
    if (!description) return;

    // The first token is usually the product code. Keep the whole description
    // as raw text so the reviewer can correct it.
    const leading = cleanToken(description.split(/\s+/)[0] ?? "");
    const codeCandidate =
      leading && /[A-Za-z]/.test(leading) && /\d/.test(leading) ? leading : null;

    const match = matchProductLine(codeCandidate, description, products, subProducts);
    const product = match.productId
      ? (products.find((entry) => entry.id === match.productId) ?? null)
      : null;
    const fallbackUnit = (UNIT_RE.exec(description)?.[1] ?? "").trim();
    const unit = row.unit || product?.unit || fallbackUnit || null;

    const key = `${(codeCandidate ?? "").toLowerCase()}|${row.quantity}|${row.rate ?? ""}|${description.toLowerCase()}`;
    if (results.some((entry) => String(entry.raw_payload.__key ?? "") === key)) return;

    const notes = [match.reason, row.note].filter(Boolean).join("; ") || null;

    results.push({
      raw_code: codeCandidate,
      raw_description: description,
      raw_quantity: row.quantity,
      raw_unit: unit,
      raw_rate: row.rate,
      raw_payload: {
        __key: key,
        raw_line: raw,
        amount: row.amount,
        extraction_note: row.note,
      },
      product_id: match.productId,
      sub_product_id: match.subProductId,
      match_status: match.status,
      match_confidence: match.confidence,
      quantity: row.quantity,
      unit,
      unit_price: row.rate ?? 0,
      notes,
    });
  };

  for (const line of lines) {
    const row = parseProductRow(line);
    if (row) pushParsed(line.trim(), row);
  }

  // Targeted fallback: a catalog code may be on its own line with the numeric
  // columns on the next line(s). Only runs when the normal row parser found
  // nothing, so it cannot override a good parse.
  if (results.length === 0) {
    for (const product of products) {
      const code = (product.code ?? "").trim();
      if (!code || code.length < 2) continue;

      const codeRe = new RegExp(`(^|\\s)${escapeRegExp(code)}(?=\\s|$)`, "i");
      const index = lines.findIndex((line) => codeRe.test(line));
      if (index < 0) continue;

      const windowText = [lines[index], lines[index + 1], lines[index + 2]]
        .filter(Boolean)
        .join(" ");
      const row = parseProductRow(`${code} ${product.name} ${windowText}`);
      if (row) pushParsed(windowText.trim(), row);
      if (results.length >= 200) break;
    }
  }

  return results.slice(0, 200);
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
