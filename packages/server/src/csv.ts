import iconv from "iconv-lite";
import { closeSync, openSync, readSync } from "node:fs";

export type CsvEncoding = "utf-8" | "utf-8-bom" | "cp932";

/** Read size for streamed CSV input; also the encoding-detection prefix. */
export const CSV_CHUNK_BYTES = 64 * 1024;

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

export interface CsvFileScan {
  headers: string[];
  row_count: number;
  encoding: CsvEncoding;
}

function utf8CompletePrefix(input: Buffer): Buffer {
  let index = input.length - 1;
  while (index >= 0 && (input[index] & 0xc0) === 0x80) index -= 1;
  if (index < 0) return Buffer.alloc(0);
  const lead = input[index];
  const expected = lead < 0x80 ? 1 : lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
  return expected > 0 && input.length - index < expected ? input.subarray(0, index) : input;
}

export function detectEncoding(input: Buffer): CsvEncoding {
  if (input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) return "utf-8-bom";
  try {
    // Detection may receive only the first 64 KiB of a large file. Ignore a
    // single incomplete UTF-8 code point at that boundary; invalid bytes
    // earlier in the prefix still fail closed to CP932.
    new TextDecoder("utf-8", { fatal: true }).decode(utf8CompletePrefix(input));
    return "utf-8";
  } catch {
    return "cp932";
  }
}

export function decodeCsv(input: Buffer | string, encoding?: CsvEncoding): string {
  if (typeof input === "string") return input.replace(/^\uFEFF/u, "");
  const selected = encoding ?? detectEncoding(input);
  if (selected === "cp932") return iconv.decode(input, "cp932");
  if (selected === "utf-8-bom") {
    const hasBom = input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf;
    return input.subarray(hasBom ? 3 : 0).toString("utf8");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(input);
}

/** Stateful RFC-4180-ish parser used by both small and large CSV paths. */
export class CsvRowParser {
  private row: string[] = [];
  private field = "";
  private quoted = false;
  private afterQuote = false;
  private pendingQuote = false;
  private pendingCr = false;
  private readonly delimiter: string;

  constructor(delimiter = ",") {
    if (delimiter.length !== 1) throw new Error("CSV delimiter must be one character");
    this.delimiter = delimiter;
  }

  private finishRow(rows: string[][]): void {
    this.row.push(this.field);
    this.field = "";
    if (this.row.some((value) => value !== "")) rows.push(this.row);
    this.row = [];
    this.afterQuote = false;
  }

  push(text: string): string[][] {
    const rows: string[][] = [];
    let index = 0;
    if (this.pendingQuote) {
      this.pendingQuote = false;
      if (text[0] === '"') { this.field += '"'; index = 1; }
      else { this.quoted = false; this.afterQuote = true; }
    }
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (this.pendingCr) {
        this.pendingCr = false;
        if (char === "\n") continue;
      }
      if (this.quoted) {
        if (char === '"') {
          if (index + 1 < text.length && text[index + 1] === '"') { this.field += '"'; index += 1; }
          else if (index + 1 === text.length) this.pendingQuote = true;
          else { this.quoted = false; this.afterQuote = true; }
        } else this.field += char;
        continue;
      }
      if (this.afterQuote) {
        this.afterQuote = false;
        if (char === this.delimiter) this.row.push(this.field), this.field = "";
        else if (char === "\r" || char === "\n") { this.finishRow(rows); if (char === "\r") this.pendingCr = true; }
        else this.field += char;
        continue;
      }
      if (char === '"' && this.field.length === 0) this.quoted = true;
      else if (char === this.delimiter) this.row.push(this.field), this.field = "";
      else if (char === "\r" || char === "\n") { this.finishRow(rows); if (char === "\r") this.pendingCr = true; }
      else this.field += char;
    }
    return rows;
  }

  finish(): string[][] {
    if (this.pendingQuote) { this.pendingQuote = false; this.quoted = false; this.afterQuote = true; }
    if (this.quoted) throw new Error("CSV has an unterminated quoted field");
    const rows: string[][] = [];
    if (this.field !== "" || this.row.length > 0) this.finishRow(rows);
    return rows;
  }
}

function headersFor(row: string[]): string[] {
  return row.map((header, index) => header.trim() || `column_${index + 1}`);
}

export function alignCsvRow(values: string[], headers: string[]): string[] {
  return headers.map((_, index) => values[index] ?? "");
}

export function parseCsv(text: string, delimiter = ","): ParsedCsv {
  const parser = new CsvRowParser(delimiter);
  const rows = [...parser.push(text), ...parser.finish()];
  if (rows.length === 0) return { headers: [], rows: [] };
  const headers = headersFor(rows[0]);
  return { headers, rows: rows.slice(1).map((values) => alignCsvRow(values, headers)) };
}

/**
 * Yield CSV rows in original order while reading the file in bounded chunks.
 *
 * Both encodings go through a stateful decoder. A CP932 trail byte can have
 * the same value as a lead byte (0x88 0x9F), so the chunk boundary cannot be
 * found by looking at the last byte alone; the decoder keeps the state.
 */
export function* iterateCsvRows(path: string, encoding: CsvEncoding, delimiter = ","): Generator<string[], void, undefined> {
  const descriptor = openSync(path, "r");
  const parser = new CsvRowParser(delimiter);
  const cp932 = encoding === "cp932" ? iconv.getDecoder("cp932") : undefined;
  const utf8 = cp932 ? undefined : new TextDecoder("utf-8", { fatal: true });
  const buffer = Buffer.alloc(CSV_CHUNK_BYTES);
  let first = true;
  try {
    let bytesRead = 0;
    while ((bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      let raw = buffer.subarray(0, bytesRead);
      if (first && encoding === "utf-8-bom" && raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) raw = raw.subarray(3);
      first = false;
      const text = cp932 ? cp932.write(raw) : utf8!.decode(raw, { stream: true });
      if (text) yield* parser.push(text);
    }
    const tail = cp932 ? cp932.end() ?? "" : utf8!.decode();
    if (tail) yield* parser.push(tail);
    yield* parser.finish();
  } finally { closeSync(descriptor); }
}

/** Process a CSV in bounded chunks; callbacks are invoked in original row order. */
export function forEachCsvRow(path: string, requestedEncoding: CsvEncoding | undefined, delimiter: string, callback: (row: string[]) => void): CsvEncoding {
  const encoding = requestedEncoding ?? detectEncoding(readChunk(path, CSV_CHUNK_BYTES));
  for (const row of iterateCsvRows(path, encoding, delimiter)) callback(row);
  return encoding;
}

export function scanCsvFile(path: string, requestedEncoding: CsvEncoding | undefined, delimiter = ","): CsvFileScan {
  let headers: string[] = [];
  let rowCount = 0;
  const encoding = forEachCsvRow(path, requestedEncoding, delimiter, (row) => {
    if (headers.length === 0) headers = headersFor(row);
    else rowCount += 1;
  });
  if (headers.length === 0) throw new Error("CSV has no header row");
  return { headers, row_count: rowCount, encoding };
}

function readChunk(path: string, size: number): Buffer {
  const descriptor = openSync(path, "r");
  const buffer = Buffer.alloc(size);
  try { return buffer.subarray(0, readSync(descriptor, buffer, 0, size, 0)); }
  finally { closeSync(descriptor); }
}

export function escapeCsv(value: unknown): string {
  const text = value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value);
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Neutralise spreadsheet formula triggers in a cell that will be opened in
 * Excel or a similar tool. Plain signed numbers are left untouched so numeric
 * columns of the user's own CSV round-trip unchanged.
 */
export function neutralizeFormula(value: unknown): unknown {
  if (typeof value !== "string" || value.length === 0) return value;
  if (!/^[=+\-@\t\r]/u.test(value)) return value;
  if (/^[+-]?\d+(?:\.\d+)?$/u.test(value)) return value;
  return `'${value}`;
}

export function stringifyCsv(rows: string[][]): string {
  return `${rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n")}\r\n`;
}
