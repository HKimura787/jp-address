import test from "node:test";
import assert from "node:assert/strict";
import type { AddressRecord } from "@jp-address/contracts";
import { AddressSearchEngine } from "../src/index.js";

const ena: AddressRecord = {
  id: "ena", code: "21210", prefecture: "岐阜県", city: "恵那市", oaza_cho: "長島町正家",
  chome: "三丁目", latitude: 35.44, longitude: 137.41
};
const town = { ...ena, id: "town", chome: undefined, latitude: 35.43 };
const local = { ...ena, id: "azuma", prefecture: "岩手県", city: "花巻市", oaza_cho: "東", chome: "十二丁目", koaza: "第一地割" };

test("a complete registered chome outranks a partial token match to a town", () => {
  const engine = new AddressSearchEngine([town, ena]);
  for (const query of ["岐阜県恵那市長島町正家三丁目", "岐阜県 恵那市 長島町正家 ３丁目"]) {
    const result = engine.normalize(query);
    assert.equal(result?.id, ena.id, query);
    assert.equal(result?.latitude, ena.latitude, query);
    assert.equal(result?.match_level, "chome");
    assert.equal(result?.point_level, "chome");
    assert.deepEqual(result?.matched_terms.map(item => item.value), ["岐阜県", "恵那市", "長島町正家", "三丁目"]);
    assert.equal(engine.search(query).results[0]?.id, ena.id);
  }
});

test("a complete town containing 区 or a following koaza is matched before heuristic splitting", () => {
  const district = { ...town, id: "kaki", prefecture: "新潟県", city: "上越市", oaza_cho: "柿崎区角取新田" };
  const koaza = { ...town, id: "aomori", prefecture: "青森県", city: "青森市", oaza_cho: "浪岡大字女鹿沢", koaza: "東早稲田" };
  const engine = new AddressSearchEngine([district, koaza, local]);
  for (const [query, row] of [["新潟県上越市柿崎区角取新田", district], ["青森県青森市浪岡大字女鹿沢東早稲田", koaza],
    ["岩手県花巻市東十二丁目第一地割", local]] as const) {
    const result = engine.normalize(query);
    assert.equal(result?.address, query, query);
    assert.equal(result?.latitude, row.latitude);
    assert.equal(result?.match_level, row.koaza ? "koaza" : "oaza_cho");
  }
});

test("duplicate full addresses cannot supply a single coordinate under a limit", () => {
  const engine = new AddressSearchEngine([ena, { ...ena, id: "other", latitude: 35.42 }]);
  const query = "岐阜県恵那市長島町正家三丁目";
  const search = engine.search(query, { limit: 1 });
  assert.equal(search.candidate_count, 2);
  assert.equal(search.results[0]?.point_level, "chome");
  const result = engine.normalize(query);
  assert.equal(result?.confidence, "low");
  assert.equal(result?.latitude, undefined);
  assert.equal(result?.point_level, "unmatched");
});

test("a more detailed registered address cannot stand in for a missing representative point", () => {
  const engine = new AddressSearchEngine([ena]);
  assert.equal(engine.normalize("岐阜県恵那市長島町正家")?.latitude, undefined);
  assert.equal(engine.normalize("3-2-1"), null);
});

test("a koaza cannot be borrowed from a different oaza", () => {
  const target = { ...town, id: "target", prefecture: "大分県", city: "豊後大野市", oaza_cho: "大野町大原", latitude: 33.016393 };
  const other = { ...target, id: "other", oaza_cho: "三重町赤嶺", koaza: "大原", latitude: 32.98988 };
  const query = "大分県豊後大野市大野町大原";
  assert.equal(new AddressSearchEngine([target, other]).normalize(query)?.latitude, target.latitude);
  assert.equal(new AddressSearchEngine([other]).normalize(query)?.latitude, undefined);
});
