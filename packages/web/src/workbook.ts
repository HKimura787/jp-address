import ExcelJS from "exceljs";
import Papa from "papaparse";

const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const numeric =
  /^(?:jp_(?:latitude|longitude|match_score|score|second_score|score_gap|distance_m|candidate_count)|緯度|経度|スコア)$/u;

// Treat workbook content as data. Never evaluate a formula or follow a hyperlink.
function text(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v == null) return "";
  if (typeof v === "object" && "richText" in v) return v.richText.map((run) => run.text).join("");
  if (typeof v === "object" && "hyperlink" in v) return v.text;
  const value = typeof v === "object" && ("formula" in v || "sharedFormula" in v) ? v.result : v;
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().replace(/T00:00:00.000Z$/u, "");
  if (typeof value === "object" && "error" in value) return value.error;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && /^0+$/u.test(cell.numFmt))
    return String(value).padStart(cell.numFmt.length, "0");
  return String(value);
}

export async function readWorkbook(bytes: Uint8Array): Promise<{ name: string; csv: string }[]> {
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(bytes.slice().buffer);
  } catch {
    throw new Error("Excelファイルを開けません。パスワードのない .xlsx を選択してください。");
  }
  const sheets: { name: string; csv: string }[] = [];
  for (const sheet of book.worksheets) {
    const rows: string[][] = [];
    let width = 0;
    sheet.eachRow((row) => {
      const fields: string[] = [];
      row.eachCell((cell, column) => {
        const value = text(cell);
        if (value !== "") fields[column - 1] = value;
      });
      if (fields.length) {
        width = Math.max(width, fields.length);
        rows.push(fields);
      }
    });
    if (!rows.length) continue;
    // Avoid expanding a sparse sheet into an unbounded rectangle.
    if (width * rows.length > 5_000_000)
      throw new Error("Excelの行・列が多すぎます。必要な範囲だけを保存してください。");
    for (const row of rows) row.length = width;
    sheets.push({ name: sheet.name, csv: Papa.unparse(rows) });
  }
  if (!sheets.length) throw new Error("Excelにデータがありません。");
  return sheets;
}

export async function writeWorkbook(csv: string): Promise<Blob> {
  const { data, errors } = Papa.parse<string[]>(csv, { delimiter: ",", skipEmptyLines: true });
  if (errors.length || !data.length) throw new Error("結果CSVを読み取れません。");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("検索結果", { views: [{ state: "frozen", ySplit: 1 }] });
  const [header, ...rows] = data;
  if (header.length > 16384 || rows.length > 1048575)
    throw new Error("Excelの行数・列数の上限を超えました。CSVで保存してください。");
  const numbers = header.map((key) => numeric.test(key));
  sheet.addRow(header);
  for (const row of rows) {
    // ExcelJS writes strings as literal cells even when the first character is '='.
    sheet.addRow(
      row.map((value, i) => {
        if (value.length > 32767)
          throw new Error("Excelのセル文字数の上限を超えました。CSVで保存してください。");
        if (!value) return null;
        if (numbers[i] && value.trim() && Number.isFinite(Number(value))) return Number(value);
        return value;
      }),
    );
  }
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: header.length } };
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF175E63" } };
  header.forEach((label, i) => {
    sheet.getColumn(i + 1).width = /住所|address|キーワード|query/u.test(label)
      ? 40
      : Math.min(35, Math.max(18, label.length + 5));
  });
  return new Blob([await book.xlsx.writeBuffer()], { type: mime });
}
