// Development QA, user-supplied latest.csv (not v2).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { iterateCsvRows } from "../packages/server/dist/csv.js";
import { GenerationManager } from "../packages/indexer/dist/index.js";

const root = resolve(process.argv[2]);
const input = resolve(root, "raw/latest.csv");
const sourcePath = resolve(root, "records.json");
if (existsSync(sourcePath)) throw Error("Use a new QA directory");
const sha256 = createHash("sha256").update(readFileSync(input)).digest("hex");
const csv = iterateCsvRows(input, "utf-8");
const header = csv.next().value;
if (header.join() !== "都道府県コード,都道府県名,都道府県名カナ,都道府県名ローマ字,市区町村コード,市区町村名,市区町村名カナ,市区町村名ローマ字,大字町丁目名,大字町丁目名カナ,大字町丁目名ローマ字,小字・通称名,緯度,経度") throw Error("Unexpected header");
const rows = [];
const counts = {};
let missing = 0;
for (const fields of csv) {
  const [pref, prefecture,,, code, municipality,,, town,,, koaza, lat, lon] = fields;
  if (fields.length !== 14 || !municipality || !prefecture || !code || Boolean(lat)!==Boolean(lon)) throw Error("Invalid row " + (rows.length+2));
  if (lat && ![lat,lon].every(x=>Number.isFinite(Number(x)))) throw Error("Invalid coordinates");
  const county = municipality.match(/^(.+?郡)(?=.+[町村]$)/u)?.[1];
  const ward = municipality.match(/^.+?市(.+区)$/u)?.[1];
  const city = municipality.slice(county?.length ?? 0, ward ? -ward.length : undefined);
  const chome = town.match(/^.+?([一二三四五六七八九十百〇0-9]+丁目)$/u)?.[1];
  const oaza_cho = chome ? town.slice(0,-chome.length) : town;
  counts[pref] = (counts[pref] ?? 0) + 1;
  if (!lat) missing++;
  rows.push({id:"geo-"+(rows.length+2),code,prefecture,county,city,ward,oaza_cho:oaza_cho||undefined,
    chome,koaza:koaza||undefined,latitude:lat?Number(lat):undefined,longitude:lon?Number(lon):undefined,source:"user-csv"});
}
if (Object.keys(counts).length !== 47) throw Error("Incomplete country");
const audit = {process:"JP03-import",input,sha256,rows:rows.length,missing,counts,excluded:0,node:process.version};
console.log(audit);
writeFileSync(resolve(root,"import.json"),JSON.stringify(audit,null,2));
writeFileSync(sourcePath,JSON.stringify(rows));
rows.length=0;
const generation = new GenerationManager(resolve(root,"data")).create({sourcePath,sourceLabel:"user-csv",onProgress:console.log});
console.log(generation.id);
