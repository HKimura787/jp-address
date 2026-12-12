import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import iconv from "iconv-lite";
import { CSV_CHUNK_BYTES, CsvRowParser, forEachCsvRow, neutralizeFormula, scanCsvFile } from "../src/csv.js";

test("CSV parser preserves quoted commas, newlines, and chunk boundaries", () => {
  const parser = new CsvRowParser(",");
  const rows = [
    ...parser.push('id,住所\r\n1,"広島県,神石高原町'),
    ...parser.push('（字）\n二丁目"\r\n2,北海道\r'),
    ...parser.push("\n")
  ];
  rows.push(...parser.finish());
  assert.deepEqual(rows, [["id", "住所"], ["1", "広島県,神石高原町（字）\n二丁目"], ["2", "北海道"]]);
});

test("streaming file scan detects BOM and CP932 without changing row order", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-csv-"));
  const utf8Path = join(root, "utf8.csv");
  writeFileSync(utf8Path, Buffer.from("id,住所\r\n1,東京都新宿区\r\n", "utf8"));
  const utf8Rows: string[][] = [];
  const utf8Scan = scanCsvFile(utf8Path, undefined);
  forEachCsvRow(utf8Path, undefined, ",", (row) => utf8Rows.push(row));
  assert.equal(utf8Scan.encoding, "utf-8");
  assert.equal(utf8Scan.row_count, 1);
  assert.deepEqual(utf8Rows[1], ["1", "東京都新宿区"]);

  const cp932Path = join(root, "cp932.csv");
  writeFileSync(cp932Path, iconv.encode("id,住所\r\n1,京都府京都市中京区\r\n", "cp932"));
  const cp932Rows: string[][] = [];
  const cp932Scan = scanCsvFile(cp932Path, undefined);
  forEachCsvRow(cp932Path, undefined, ",", (row) => cp932Rows.push(row));
  assert.equal(cp932Scan.encoding, "cp932");
  assert.deepEqual(cp932Rows[1], ["1", "京都府京都市中京区"]);
});

test("UTF-8 detection tolerates a code point split at the 64 KiB scan boundary", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-csv-boundary-"));
  const path = join(root, "boundary.csv");
  const header = Buffer.from("id,住所\r\n1,", "utf8");
  const filler = Buffer.alloc(64 * 1024 - header.length - 2, 0x61);
  writeFileSync(path, Buffer.concat([header, filler, Buffer.from([0xe3, 0x81, 0x82]), Buffer.from("\r\n", "utf8")]));
  const scan = scanCsvFile(path, undefined);
  assert.equal(scan.encoding, "utf-8");
  assert.equal(scan.row_count, 1);
});

test("CP932 characters on a read-chunk boundary are decoded intact", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-csv-cp932-boundary-"));
  const head = iconv.encode("id,住所\r\n1,", "cp932");
  // "亜" is 0x88 0x9F in CP932: its trail byte is also a valid lead byte, so
  // a decoder that inspects only the last byte of a chunk misreads it.
  const target = iconv.encode("亜", "cp932");
  assert.deepEqual([...target], [0x88, 0x9f]);
  const tail = iconv.encode("市\r\n2,京都府\r\n", "cp932");
  // offset 0: the character ends exactly at the boundary (trail byte last).
  // offset 1: the character straddles the boundary (lead byte last).
  for (const offset of [0, 1]) {
    const filler = Buffer.alloc(CSV_CHUNK_BYTES - head.length - target.length + offset, 0x61);
    const path = join(root, `boundary-${offset}.csv`);
    writeFileSync(path, Buffer.concat([head, filler, target, tail]));
    const rows: string[][] = [];
    assert.equal(forEachCsvRow(path, "cp932", ",", (row) => rows.push(row)), "cp932");
    assert.equal(rows.length, 3);
    assert.equal(rows[1]?.[1], `${"a".repeat(filler.length)}亜市`);
    assert.deepEqual(rows[2], ["2", "京都府"]);
  }
});

test("empty and header-only files are reported, not silently accepted", () => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-csv-empty-"));
  const empty = join(root, "empty.csv");
  writeFileSync(empty, "");
  assert.throws(() => scanCsvFile(empty, undefined), /no header row/);
  const headerOnly = join(root, "header.csv");
  writeFileSync(headerOnly, "id,住所\r\n", "utf8");
  assert.equal(scanCsvFile(headerOnly, undefined).row_count, 0);
});

test("formula triggers are neutralised while plain numbers are kept", () => {
  assert.equal(neutralizeFormula("=1+1"), "'=1+1");
  assert.equal(neutralizeFormula("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(neutralizeFormula("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
  assert.equal(neutralizeFormula("-2+3"), "'-2+3");
  assert.equal(neutralizeFormula("-12.5"), "-12.5");
  assert.equal(neutralizeFormula("+81"), "+81");
  assert.equal(neutralizeFormula("東京都"), "東京都");
  assert.equal(neutralizeFormula(""), "");
  assert.equal(neutralizeFormula(35.6), 35.6);
});
