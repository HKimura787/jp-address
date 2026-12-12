import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import Papa from "papaparse";
import { readWorkbook, writeWorkbook } from "../src/workbook.ts";

test("XLSX keeps sheet names, text, formatting for codes and cached results", async () => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("空");
  const sheet = book.addWorksheet("駅と住所");
  sheet.addRow(["検索キーワード", "ID", "備考"]);
  sheet.addRow(["東京　新宿駅", 21, 'a,"b"\n改行']);
  sheet.getCell("B2").numFmt = "00000";
  sheet.addRow([{ formula: '"川越市"&" 連雀町"', result: "川越市 連雀町" }, "001", null]);
  const second = book.addWorksheet("観光");
  second.addRow(["キーワード"]);
  second.addRow([{ richText: [{ text: "東京" }, { text: "タワー" }] }]);
  const sheets = await readWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
  assert.deepEqual(sheets.map(s => s.name), ["駅と住所", "観光"]);
  assert.deepEqual(Papa.parse(sheets[0].csv).data, [
    ["検索キーワード", "ID", "備考"], ["東京　新宿駅", "00021", 'a,"b"\n改行'], ["川越市 連雀町", "001", ""]
  ]);
  assert.equal(sheets[1].csv, "キーワード\r\n東京タワー");
});

test("XLSX export keeps text as text and writes score and coordinates as numbers", async () => {
  const csv = '\uFEFFID,検索,jp_latitude,jp_longitude,jp_match_score,jp_confidence\r\n00123,=1+1,35.4,139.12,0.85,high\r\n00002,"川越,駅",,,0,low\r\n';
  const blob = await writeWorkbook(csv);
  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await blob.arrayBuffer());
  const sheet = book.worksheets[0];
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell("A1").text, "ID");
  assert.equal(sheet.getCell("B2").formula, undefined);
  assert.deepEqual(sheet.getRow(2).values.slice(1), ["00123", "=1+1", 35.4, 139.12, 0.85, "high"]);
  assert.equal(sheet.getCell("B3").text, "川越,駅");
  assert.equal(sheet.getCell("C3").text, "");
  assert.equal(sheet.getCell("E3").value, 0);
});

test("invalid workbooks and invalid CSV fail visibly", async () => {
  await assert.rejects(readWorkbook(new Uint8Array([1,2,3])), /Excel/);
  await assert.rejects(writeWorkbook('a,b\r\n"invalid'), /CSV/);
});
