import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressRecord } from "@jp-address/contracts";
import { AddressSearchEngine } from "@jp-address/core";
import { DEFAULT_FIXTURE, GenerationManager, createEngineForGeneration, loadRecordsFromGeneration } from "../src/index.js";

test("indexed searches preserve ranking, runner-up, counts and short or variant names", (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-parity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourcePath = join(root, "input.json");
  const data: AddressRecord[] = JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8"));
  const queries = data.map(row => [row.prefecture, row.city].join(""));
  for (let i = 0; i < 120; i++) {
    data.push({ id: "test-" + i, code: "13103", prefecture: "東京都", city: "港区", oaza_cho: "麻布十番", chome: "一丁目", block: "3", house_number: String(i), rsdt: true });
  }
  data.push({ id: "old", code: "00000", prefecture: "広島県", city: "髙原町", oaza_cho: '町"名' });
  writeFileSync(sourcePath, JSON.stringify(data));
  const ref = new GenerationManager(root).create({ sourcePath });
  const records = loadRecordsFromGeneration(ref);
  const reference = new AddressSearchEngine(records);
  const indexed = createEngineForGeneration(ref);
  for (const query of [...queries, "東京都", "港", "東京", "麻布十番", "東京都港区麻布十番1-3-99", "西新宿9-8-7", "高原市", "髙原", '町"名', "不存在", "1-3-99", "1丁目", "広島県 高原町"]) {
    for (const limit of [1, 20]) assert.deepEqual(indexed.search(query, { limit }), reference.search(query, { limit }), query);
  }
  assert.equal(indexed.records.length, 0, "the SQL engine must not retain all source rows");
});

test("SQLite resolves supported group and facility endings without borrowing a finer point", (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-groups-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = createEngineForGeneration(new GenerationManager(root).create({ sourcePath: DEFAULT_FIXTURE }));
  const rows: AddressRecord[] = JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8"));
  const endings = ["繁栄会", "商店街振興組合", "商店街", "商店会", "商工会", "自治会", "町内会", "公民館", "集会所", "自治会館", "町内会館"];
  for (const row of rows) {
    if (!row.oaza_cho) continue;
    const town = [row.prefecture, row.county, row.city, row.ward, row.oaza_cho].join("");
    for (const ending of endings) {
      const query = town + ending;
      const result = engine.normalize(query);
      assert.equal(result?.address, town, query);
      assert.equal(result?.inferred_from, "place_name", query);
      assert.equal(result?.latitude, row.chome ? undefined : row.latitude, query);
      assert.equal(result?.longitude, row.chome ? undefined : row.longitude, query);
    }
  }
});
