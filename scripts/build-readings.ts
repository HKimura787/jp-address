/** Build a local reading dictionary. Never modify the input CSV or a live generation. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { iterateCsvRows } from "../packages/server/src/csv.js";

type Name = [string, string, string];
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: pnpm exec tsx scripts/build-readings.ts latest.csv readings.json");
const rows = iterateCsvRows(input, "utf-8-bom");
const expected = ["都道府県コード", "都道府県名", "都道府県名カナ", "都道府県名ローマ字",
  "市区町村コード", "市区町村名", "市区町村名カナ", "市区町村名ローマ字",
  "大字町丁目名", "大字町丁目名カナ", "大字町丁目名ローマ字", "小字・通称名", "緯度", "経度"];
if (JSON.stringify(rows.next().value) !== JSON.stringify(expected)) throw new Error("Unexpected address CSV schema");
const groups = new Map<string, { pref: Name; city: Name; towns: Map<string, Name> }>();
let count = 0;
let noReading = 0;
for (const fields of rows) {
  count++;
  if (fields.length !== expected.length || !fields[1] || !fields[5]) throw new Error("Invalid row " + (count + 1));
  const key = fields[4];
  const pref = fields.slice(1, 4) as Name;
  const city = fields.slice(5, 8) as Name;
  if (!groups.has(key)) groups.set(key, { pref, city, towns: new Map() });
  const group = groups.get(key)!;
  if (group.city[0] !== city[0] || group.pref[0] !== pref[0]) throw new Error("Conflicting municipality: " + key);
  // Chome is searched as a number by the address parser. Do not assign
  // readings containing a dependent sub-locality to the parent town.
  if (fields[11] || !fields[8]) continue;
  if (!fields[9] && !fields[10]) { noReading++; continue; }
  const town = fields.slice(8, 11) as Name;
  if (/[一二三四五六七八九十百〇0-9０-９]+丁目$/u.test(town[0])) {
    town[0] = town[0].replace(/[一二三四五六七八九十百〇0-9０-９]+丁目$/u, "");
    town[1] = town[1].replace(/\s+[0-9]+$/u, "");
    town[2] = town[2].replace(/\s+[0-9]+$/u, "");
  }
  if (town[0]) group.towns.set(JSON.stringify(town), town);
}
if (!groups.size) throw new Error("No municipalities");
const areas = Array.from(groups.values(), group => [group.pref, group.city, [...group.towns.values()]]);
const sha256 = createHash("sha256").update(readFileSync(input)).digest("hex");
writeFileSync(output, JSON.stringify({ source: "user-supplied CSV", sha256, areas }), { flag: "wx" });
console.log({ sha256, count, noReading, municipalities: areas.length, towns: [...groups.values()].reduce((n, g) => n + g.towns.size, 0) });
