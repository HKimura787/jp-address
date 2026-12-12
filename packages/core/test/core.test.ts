import test from "node:test";
import assert from "node:assert/strict";
import { AddressSearchEngine, collectNumberedTownNames, formatAddress, normalizeAddress, normalizeText, parseNumericTail, TIER_RANK } from "../src/index.js";
import type { AddressRecord } from "@jp-address/contracts";

const records: AddressRecord[] = [
  { id: "hiroshima-kogen", code: "345458", prefecture: "広島県", county: "神石郡", city: "神石高原町", latitude: 133.251527, longitude: 34.703641 },
  { id: "hiroshima-kitahiro", code: "343692", prefecture: "広島県", county: "山県郡", city: "北広島町", oaza_cho: "高原", latitude: 132.538427, longitude: 34.674541 },
  { id: "tokyo-shinjuku", code: "13104", prefecture: "東京都", city: "新宿区", oaza_cho: "西新宿", chome: "2丁目", latitude: 139.6917, longitude: 35.6895, rsdt: true },
  { id: "kyoto-shinmachi", code: "26104", prefecture: "京都府", city: "京都市中京区", oaza_cho: "新町通", latitude: 135.751, longitude: 35.01 },
  { id: "parcel-example", code: "01234", prefecture: "北海道", city: "札幌市中央区", oaza_cho: "北一条西", parcel_number: "1-2", latitude: 141.35, longitude: 43.06 }
];

test("normalizer keeps administrative suffixes and handles full width", () => {
  const value = normalizeAddress("広島県　高原町");
  assert.deepEqual(value.tokens, ["広島県", "高原町"]);
  assert.equal(normalizeAddress("東京都新宿区").tokens[0], "東京都");
});

test("normalizer folds common Japanese old glyph variants", () => {
  assert.equal(normalizeText("髙﨑　國").replaceAll(" ", ""), "高崎国");
  const result = new AddressSearchEngine([{
    id: "variant-city", code: "10201", prefecture: "群馬県", city: "高崎市", latitude: 36.3219, longitude: 139.0033
  }]).normalize("群馬県髙﨑市");
  assert.equal(result?.id, "variant-city");
});

test("suffix-preserved city outranks suffix-omitted town", () => {
  const result = new AddressSearchEngine(records).search("広島県 高原町");
  assert.equal(result.results[0]?.id, "hiroshima-kogen");
  assert.equal(result.results[0]?.matched_terms.some((term) => term.match_type === "suffix_preserved_partial"), true);
  assert.ok((result.results[0]?.match_score ?? 0) > (result.results[1]?.match_score ?? 0));
});

test("omitting an administrative suffix is explicitly marked as a weaker tier", () => {
  const result = new AddressSearchEngine(records).search("広島県 高原");
  assert.equal(result.results[0]?.id, "hiroshima-kitahiro");
  assert.equal(result.results[1]?.matched_terms.some((term) => term.match_type === "suffix_omitted"), true);
});

test("numeric tail produces residence interpretation and parcel alternative", () => {
  const parsed = parseNumericTail("1-2-3");
  assert.deepEqual(parsed.values, ["1", "2", "3"]);
  const result = new AddressSearchEngine(records).search("東京都新宿区西新宿2-2-3");
  assert.equal(result.results[0]?.match_kind, "residence");
  assert.equal(result.results[0]?.components.block, "2");
  assert.equal(result.results[0]?.components.house_number, "3");
  assert.equal(result.results[0]?.point_level, "chome");
});

test("synthetic numeric residence does not overstate point precision", () => {
  const engine = new AddressSearchEngine([{
    id: "town-point-only",
    code: "13104",
    prefecture: "東京都",
    city: "新宿区",
    oaza_cho: "西新宿",
    rsdt: true,
    latitude: 35.6895,
    longitude: 139.6917
  }]);
  const result = engine.search("東京都新宿区西新宿1-2-3");
  assert.equal(result.results[0]?.match_level, "oaza_cho");
  assert.equal(result.results[0]?.address, "東京都新宿区西新宿1丁目2-3");
  assert.equal(result.results[0]?.point_level, "oaza_cho");
});

test("numeric tail preserves an explicit chome before block and house number", () => {
  const normalized = normalizeAddress("東京都新宿区西新宿2丁目8-1");
  assert.equal(normalized.numeric_tail?.raw, "2丁目8-1");
  assert.deepEqual(normalized.numeric_tail?.values, ["2", "8", "1"]);
  assert.equal(normalized.numeric_tail?.chome, "2丁目");
  assert.equal(normalized.numeric_tail?.block, "8");
  assert.equal(normalized.numeric_tail?.house_number, "1");

  const result = new AddressSearchEngine(records).search("東京都新宿区西新宿2丁目8-1");
  assert.equal(result.results[0]?.id, "tokyo-shinjuku");
  assert.equal(result.results[0]?.components.chome, "2丁目");
  assert.equal(result.results[0]?.components.block, "8");
  assert.equal(result.results[0]?.components.house_number, "1");
  assert.equal(result.results[0]?.match_level, "chome");
  assert.equal(result.results[0]?.address, "東京都新宿区西新宿2丁目8-1");
  assert.equal(result.results[0]?.normalized_address, "東京都新宿区西新宿2丁目8-1");
  assert.deepEqual(
    result.results[0]?.matched_terms.filter((item) => ["chome", "block", "house_number"].includes(item.field)).map((item) => item.field),
    ["chome"]
  );
});

test("numeric residence rows are matched by their actual block and house", () => {
  const engine = new AddressSearchEngine([
    { id: "residence-8-1", code: "13104", prefecture: "東京都", city: "新宿区", oaza_cho: "西新宿", chome: "2丁目", block: "8", house_number: "1", rsdt: true, latitude: 35.6895, longitude: 139.6917 },
    { id: "residence-9-1", code: "13104", prefecture: "東京都", city: "新宿区", oaza_cho: "西新宿", chome: "2丁目", block: "9", house_number: "1", rsdt: true, latitude: 35.6896, longitude: 139.6918 }
  ]);
  const result = engine.search("東京都新宿区西新宿2丁目8-1");
  assert.equal(result.results[0]?.id, "residence-8-1");
  assert.equal(result.results[0]?.match_type, "exact");
  assert.equal(result.results[0]?.components.block, "8");
  assert.equal(result.results[1]?.components.block, undefined);
  assert.equal(result.results[1]?.match_level, "chome");
  assert.equal(result.results[1]?.latitude, undefined);
  assert.ok((result.results[0]?.score_gap ?? 0) > 0);
});

test("formatAddress preserves parcel separators", () => {
  assert.equal(formatAddress({ id: "residence", code: "13104", prefecture: "東京都", city: "新宿区", oaza_cho: "西新宿", chome: "2丁目", block: "8", house_number: "1" }), "東京都新宿区西新宿2丁目8-1");
  assert.equal(formatAddress({ id: "parcel", code: "01234", prefecture: "北海道", city: "札幌市", oaza_cho: "北一条西", parcel_number: "1-2-3" }), "北海道札幌市北一条西1-2-3");
});

test("numeric tail splits no-space city and ward names", () => {
  const result = new AddressSearchEngine(records).search("京都府京都市中京区新町通1-2-3");
  assert.equal(result.results[0]?.id, "kyoto-shinmachi");
  assert.equal(result.results[0]?.components.city, "京都市中京区");
  assert.equal(result.results[0]?.match_level, "oaza_cho");
});

test("rows carrying both address systems expose residence and parcel candidates", () => {
  const engine = new AddressSearchEngine([{
    id: "dual-system",
    code: "13104",
    prefecture: "東京都",
    city: "新宿区",
    oaza_cho: "西新宿",
    rsdt: true,
    parcel_number: "1-2-3",
    latitude: 35.6895,
    longitude: 139.6917
  }]);
  const result = engine.search("東京都新宿区西新宿1-2-3");
  assert.deepEqual(result.results.map((item) => item.match_kind), ["parcel", "residence"]);
  assert.equal(result.results[1]?.components.house_number, "3");
  assert.equal(result.results[1]?.match_level, "oaza_cho");
  assert.equal(result.results[0]?.components.parcel_number, "1-2-3");
});

test("empty and unknown inputs fail closed", () => {
  const engine = new AddressSearchEngine(records);
  assert.deepEqual(engine.search(" ").results, []);
  assert.deepEqual(engine.search("存在しない住所").results, []);
});

test("tier ordering is strict", () => {
  assert.ok(TIER_RANK.exact > TIER_RANK.suffix_preserved_partial);
  assert.ok(TIER_RANK.suffix_preserved_partial > TIER_RANK.suffix_omitted);
});

test("public scores remain monotone after dictionary ranking", () => {
  const engine = new AddressSearchEngine([
    { id: "suffix-town", code: "1", prefecture: "広島県", city: "広島市", oaza_cho: "高原", latitude: 34, longitude: 132 },
    { id: "pref-only", code: "2", prefecture: "広島県", city: "尾道市", latitude: 34, longitude: 133 }
  ]);
  const response = engine.search("広島県 高原町", { limit: 2 });
  assert.deepEqual(response.results.map((result) => result.id), ["suffix-town", "pref-only"]);
  assert.ok((response.results[0]?.match_score ?? 0) > (response.results[1]?.match_score ?? 0));
});

test("long-vowel mark is kept in names and is a separator only between digits", () => {
  assert.equal(normalizeText("センター"), "センター");
  assert.equal(normalizeText("ニュータウン１ー２ー３"), "ニュータウン1-2-3");
  assert.equal(normalizeText("西新宿２−８―１"), "西新宿2-8-1");
  const engine = new AddressSearchEngine([
    { id: "center", code: "1", prefecture: "茨城県", city: "つくば市", oaza_cho: "研究学園センター", latitude: 36, longitude: 140 }
  ]);
  assert.equal(engine.search("茨城県つくば市研究学園センター").results[0]?.match_type, "exact");
});

test("kanji numerals before numbering units equal Arabic digits", () => {
  assert.equal(normalizeText("丸の内一丁目"), "丸の内1丁目");
  assert.equal(normalizeText("北一条西二十三丁目"), "北1条西23丁目");
  assert.equal(normalizeText("十番"), "10番");
  assert.equal(normalizeText("一〇番地"), "10番地");
  // Numerals that are not followed by a numbering unit belong to a name.
  assert.equal(normalizeText("三重県四日市市"), "三重県四日市市");
  assert.equal(normalizeText("千代田区"), "千代田区");
  const engine = new AddressSearchEngine([
    { id: "kanji-chome", code: "13101", prefecture: "東京都", city: "千代田区", oaza_cho: "丸の内", chome: "一丁目", block: "9", house_number: "1", rsdt: true, latitude: 35.68, longitude: 139.76 },
    { id: "other-chome", code: "13101", prefecture: "東京都", city: "千代田区", oaza_cho: "丸の内", chome: "二丁目", block: "9", house_number: "1", rsdt: true, latitude: 35.68, longitude: 139.76 }
  ]);
  for (const query of ["東京都千代田区丸の内1-9-1", "東京都千代田区丸の内一丁目9番1号", "東京都千代田区丸の内１丁目９－１", "東京都千代田区丸の内一丁目９番地の１"]) {
    const top = engine.search(query).results[0];
    assert.equal(top?.id, "kanji-chome", query);
    assert.equal(top?.match_level, "residence", query);
    assert.equal(top?.address, "東京都千代田区丸の内一丁目9-1", query);
  }
});

test("ban/go notation is parsed as the hyphenated numeric tail", () => {
  assert.deepEqual(normalizeAddress("東京都千代田区丸の内一丁目1番1号").tokens, ["東京都", "千代田区", "丸の内"]);
  const full = normalizeAddress("東京都千代田区丸の内一丁目2番3号").numeric_tail;
  assert.equal(full?.raw, "1丁目2-3");
  assert.equal(full?.chome, "1丁目");
  assert.equal(full?.block, "2");
  assert.equal(full?.house_number, "3");
  assert.equal(normalizeAddress("大手町2番3号").numeric_tail?.raw, "2-3");
  assert.equal(normalizeAddress("大字山田10番地の3").numeric_tail?.raw, "10-3");
  assert.equal(normalizeAddress("西新宿2丁目8番").numeric_tail?.raw, "2丁目8");
  assert.equal(normalizeAddress("西新宿2丁目8番").numeric_tail?.block, "8");
  // A chome alone, or a town name that merely contains 番, is not a tail.
  assert.equal(normalizeAddress("西新宿二丁目").numeric_tail, undefined);
  assert.equal(normalizeAddress("宮城県仙台市青葉区一番町").numeric_tail, undefined);
  assert.equal(normalizeAddress("仙台市青葉区一番町1-2-3").numeric_tail?.raw, "1-2-3");
  // A bare trailing number is not an address number without a marker.
  assert.equal(normalizeAddress("大字山田100").numeric_tail, undefined);
});

test("an explicit single parcel number matches a parcel row", () => {
  const engine = new AddressSearchEngine([
    { id: "parcel-100", code: "1", prefecture: "長野県", city: "松本市", oaza_cho: "大字山田", parcel_number: "100", latitude: 36, longitude: 138 },
    { id: "parcel-200", code: "1", prefecture: "長野県", city: "松本市", oaza_cho: "大字山田", parcel_number: "200", latitude: 36, longitude: 138 }
  ]);
  const tail = normalizeAddress("長野県松本市大字山田100番地").numeric_tail;
  assert.deepEqual(tail?.values, ["100"]);
  assert.equal(tail?.explicit, true);
  const top = engine.search("長野県松本市大字山田100番地").results[0];
  assert.equal(top?.id, "parcel-100");
  assert.equal(top?.match_level, "parcel");
});

test("municipality names containing a suffix character are not split inside the name", () => {
  const cases: Array<[string, string[]]> = [
    ["三重県四日市市諏訪町1-5", ["三重県", "四日市市", "諏訪町"]],
    ["千葉県市川市八幡", ["千葉県", "市川市", "八幡"]],
    ["東京都町田市森野", ["東京都", "町田市", "森野"]],
    ["東京都東村山市本町", ["東京都", "東村山市", "本町"]],
    ["新潟県十日町市本町", ["新潟県", "十日町市", "本町"]],
    ["愛知県名古屋市中村区名駅", ["愛知県", "名古屋市", "中村区", "名駅"]],
    ["奈良県大和郡山市本町", ["奈良県", "大和郡山市", "本町"]],
    ["石川県野々市市本町", ["石川県", "野々市市", "本町"]]
  ];
  for (const [query, tokens] of cases) assert.deepEqual(normalizeAddress(query).tokens, tokens, query);
});

test("dataset municipality names take precedence over the suffix heuristic", () => {
  // "北村市" is fictional and not in the built-in list, so only the dataset
  // dictionary can keep it whole.
  assert.deepEqual(normalizeAddress("北村市中央").tokens, ["北村", "市中央"]);
  assert.deepEqual(normalizeAddress("北村市中央", { adminNames: new Set(["北村市"]) }).tokens, ["北村市", "中央"]);
  const engine = new AddressSearchEngine([
    { id: "kitamura", code: "1", prefecture: "架空県", city: "北村市", oaza_cho: "中央", latitude: 35, longitude: 135 }
  ]);
  const top = engine.search("北村市中央").results[0];
  assert.equal(top?.id, "kitamura");
  assert.equal(top?.match_type, "exact");
  // The dictionary applies only to the leading county/city/ward position.
  assert.deepEqual(normalizeAddress("中央北村市", { adminNames: new Set(["北村市"]) }).tokens, ["中央北村", "市"]);
});

// Regression: review blockers B1-B3 (numbered town names, 号 between numbers,
// explicit single parcel numbers).
const minato = { code: "13103", prefecture: "東京都", city: "港区", latitude: 35.65, longitude: 139.73, source: "test" };
const numberedRecords: AddressRecord[] = [
  { ...minato, id: "azabu-1", oaza_cho: "麻布十番", chome: "一丁目", rsdt: true },
  { ...minato, id: "azabu-1-2-3", oaza_cho: "麻布十番", chome: "一丁目", block: "2", house_number: "3", rsdt: true },
  { ...minato, id: "azabu-2-3-4", oaza_cho: "麻布十番", chome: "二丁目", block: "3", house_number: "4", rsdt: true },
  { ...minato, id: "shiba-1-5-1", oaza_cho: "芝", chome: "一丁目", block: "5", house_number: "1", rsdt: true },
  { ...minato, id: "shiba-parcel-1", oaza_cho: "芝", parcel_number: "1", rsdt: false },
  { id: "senjo", code: "38206", prefecture: "愛媛県", city: "西条市", oaza_cho: "千町１号", parcel_number: "123", latitude: 33.9, longitude: 133.1, rsdt: false, source: "test" }
];
const numberedTownNames = collectNumberedTownNames(numberedRecords);

test("town names ending in a number + 番/号 are collected from the dataset", () => {
  assert.deepEqual([...numberedTownNames].sort(), ["千町1号", "麻布10番"]);
  assert.equal(collectNumberedTownNames([{ oaza_cho: "芝" }, { oaza_cho: "三番町" }, {}]).size, 0);
});

test("a numbered town name is not cut into an address number", () => {
  const alone = normalizeAddress("港区麻布十番", { numberedTownNames });
  assert.deepEqual(alone.tokens, ["港区", "麻布10番"]);
  assert.equal(alone.numeric_tail, undefined);

  const hyphen = normalizeAddress("東京都港区麻布十番1-2-3", { numberedTownNames });
  assert.deepEqual(hyphen.tokens, ["東京都", "港区", "麻布10番"]);
  assert.equal(hyphen.numeric_tail?.raw, "1-2-3");

  const chome = normalizeAddress("港区麻布十番二丁目3番4号", { numberedTownNames });
  assert.deepEqual(chome.tokens, ["港区", "麻布10番"]);
  assert.equal(chome.numeric_tail?.raw, "2丁目3-4");

  const go = normalizeAddress("西条市千町1号123番地", { numberedTownNames });
  assert.deepEqual(go.tokens, ["西条市", "千町1号"]);
  assert.equal(go.numeric_tail?.parcel_number, "123");
  assert.deepEqual(normalizeAddress("西条市千町1号", { numberedTownNames }).tokens, ["西条市", "千町1号"]);
});

test("without a dictionary an impossible address number falls back to its valid suffix", () => {
  const value = normalizeAddress("港区麻布十番2丁目3-4");
  assert.equal(value.numeric_tail?.raw, "2丁目3-4");
  assert.deepEqual(value.tokens, ["港区", "麻布10番"]);
  // Nothing valid remains, so nothing is taken.
  assert.equal(normalizeAddress("麻布十番2丁目").numeric_tail, undefined);
});

test("search resolves addresses in numbered towns", () => {
  const engine = new AddressSearchEngine(numberedRecords);
  const town = engine.search("港区麻布十番", { limit: 3 });
  assert.equal(town.results.length, 3);
  assert.ok(town.results.every((result) => result.components.oaza_cho === "麻布十番"));
  assert.ok(town.results[0].match_score > 0.95);
  assert.equal(engine.search("東京都港区麻布十番1-2-3").results[0].id, "azabu-1-2-3");
  assert.equal(engine.search("港区麻布十番2丁目3-4").results[0].id, "azabu-2-3-4");
  assert.equal(engine.search("港区麻布十番二丁目3番4号").results[0].id, "azabu-2-3-4");
  const senjo = engine.search("西条市千町1号123番地").results[0];
  assert.equal(senjo.id, "senjo");
  assert.equal(senjo.match_kind, "parcel");
  assert.ok(senjo.match_score > 0.9);
});

test("号 between two numbers separates them instead of gluing them", () => {
  assert.equal(normalizeAddress("5号10").numeric_tail?.raw, "5-10");
  assert.equal(normalizeAddress("1番2号3").numeric_tail?.raw, "1-2-3");
  assert.equal(normalizeAddress("2番3号").numeric_tail?.raw, "2-3");
  assert.equal(normalizeAddress("1丁目2番3号").numeric_tail?.raw, "1丁目2-3");
  assert.equal(normalizeAddress("7号").numeric_tail?.raw, "7");
});

test("an explicit single parcel number matches the parcel row, not a residence row sharing the digit", () => {
  const engine = new AddressSearchEngine(numberedRecords);
  const response = engine.search("港区芝1番地", { limit: 5 });
  const top = response.results[0];
  assert.equal(top.id, "shiba-parcel-1");
  assert.equal(top.match_kind, "parcel");
  const evidence = top.matched_terms.find((term) => term.field === "parcel_number");
  assert.equal(evidence?.match_type, "exact");
  assert.equal(evidence?.tier, TIER_RANK.exact);
  const residence = response.results.find((result) => result.id === "shiba-1-5-1");
  assert.ok(!residence || residence.match_score < top.match_score - 0.05);
  assert.ok(!residence?.matched_terms.some((term) => term.field === "house_number" || term.field === "block"));
  // The residence reading still works when it is what was asked for.
  assert.equal(engine.search("港区芝1丁目5-1").results[0].id, "shiba-1-5-1");
});

test("an explicit single parcel number reaches a row that carries both readings", () => {
  const engine = new AddressSearchEngine([
    { ...minato, id: "dual", oaza_cho: "芝", chome: "一丁目", block: "1", house_number: "1", parcel_number: "100", rsdt: true }
  ]);
  const top = engine.search("港区芝100番地").results[0];
  assert.equal(top.match_kind, "parcel");
  assert.ok(top.matched_terms.some((term) => term.field === "parcel_number" && term.value === "100"));
});

const shinjukuTown = "東京都新宿区西新宿";
const shinjukuPoint: AddressRecord = { ...records[2], latitude: 35.6895, longitude: 139.6917 };
const shinjukuHouse: AddressRecord = { ...shinjukuPoint, id: "house", block: "8", house_number: "1" };

test("conflicting chome never borrows the registered point or invents an address", () => {
  const engine = new AddressSearchEngine([shinjukuPoint]);
  for (const query of ["9-8-7", "九丁目8番7号", "九丁目"]) {
    const result = engine.search(shinjukuTown + query).results[0];
    assert.equal(result.address, shinjukuTown);
    assert.equal(result.match_level, "oaza_cho");
    assert.equal(result.point_level, "unmatched");
    assert.equal(result.latitude, undefined);
    assert.equal(result.longitude, undefined);
    assert.deepEqual(result.matched_terms.map((item) => item.field), ["prefecture", "city", "oaza_cho"]);
    assert.notEqual(result.confidence, "high");
  }
});

test("town queries cannot claim a house or a parcel from a unique source row", () => {
  for (const row of [shinjukuHouse, { ...shinjukuPoint, rsdt: false, parcel_number: "8-1" }]) {
    const result = new AddressSearchEngine([row]).normalize(shinjukuTown);
    assert.equal(result?.match_level, "oaza_cho");
    assert.equal(result?.address, shinjukuTown);
    assert.equal(result?.point_level, "unmatched");
    assert.equal(result?.latitude, undefined);
    assert.notEqual(result?.confidence, "high");
  }
});

test("a branch number matches all parts of the house number, including chome and block", () => {
  const engine = new AddressSearchEngine([
    { ...shinjukuHouse, id: "a", house_number: "5" },
    { ...shinjukuHouse, id: "b", house_number: "1-5" }
  ]);
  for (const suffix of ["2-8-1-5", "二丁目8番1号5", "２丁目８－１－５"]) {
    const result = engine.normalize(shinjukuTown + suffix);
    assert.equal(result?.id, "b", suffix);
    assert.equal(result?.match_level, "residence");
    assert.equal(result?.matched_terms.find((item) => item.field === "house_number")?.value, "1-5");
    assert.equal(result?.address, shinjukuTown + "2丁目8-1-5");
  }
  const missing = engine.normalize(shinjukuTown + "2-8-1-6");
  assert.equal(missing?.match_level, "block");
  assert.equal(missing?.address, shinjukuTown + "2丁目8");
  assert.equal(missing?.latitude, undefined);
});

test("normalization only confirms the representative point's registered extent", () => {
  const result = new AddressSearchEngine([shinjukuPoint]).normalize(shinjukuTown + "2-8-1");
  assert.equal(result?.address, shinjukuTown + "2丁目8-1");
  assert.equal(result?.normalized_address, shinjukuTown + "2丁目8-1");
  assert.equal(result?.point_level, "chome");
  assert.equal(result?.match_level, "chome");
  assert.equal(result?.latitude, shinjukuPoint.latitude);
});

test("the matching representative point is preferred to unrelated individual rows", () => {
  const engine = new AddressSearchEngine([shinjukuHouse, shinjukuPoint]);
  const result = engine.normalize(shinjukuTown + "2-9-4");
  assert.equal(result?.id, shinjukuPoint.id);
  assert.equal(result?.address, shinjukuTown + "2丁目9-4");
  assert.equal(result?.point_level, "chome");
  assert.equal(result?.match_level, "chome");
  assert.equal(result?.latitude, shinjukuPoint.latitude);
});

test("numbers alone cannot select an individual address", () => {
  assert.equal(new AddressSearchEngine([shinjukuHouse]).normalize("8-1"), null);
});

test("a standalone chome requires the matching town and compatible municipality", () => {
  const engine = new AddressSearchEngine([shinjukuPoint]);
  for (const query of ["東京都新宿区架空町2丁目", "東京都新宿区2丁目"]) {
    const result = engine.search(query).results[0];
    assert.ok(result);
    assert.equal(result.components.chome, undefined, query);
    assert.equal(result.point_level, "unmatched", query);
    assert.equal(result.latitude, undefined, query);
    assert.ok(!result.matched_terms.some(item => item.field === "chome"), query);
  }
  assert.equal(engine.normalize("2丁目"), null);
  assert.equal(engine.normalize("西新宿二丁目")?.latitude, shinjukuPoint.latitude);
  assert.equal(engine.normalize(shinjukuTown + "2丁目")?.match_level, "chome");
});

test("a block and house pair does not supply a missing registered chome", () => {
  const engine = new AddressSearchEngine([shinjukuHouse]);
  const partial = engine.normalize(shinjukuTown + "8-1");
  assert.equal(partial?.address, shinjukuTown);
  assert.equal(partial?.match_level, "oaza_cho");
  assert.equal(partial?.latitude, undefined);
  assert.notEqual(partial?.confidence, "high");
  assert.equal(engine.normalize(shinjukuTown + "2丁目 8-1")?.match_level, "residence");
  const noChome = new AddressSearchEngine([{ ...shinjukuHouse, chome: undefined }]);
  assert.equal(noChome.normalize(shinjukuTown + "8-1")?.match_level, "residence");
});

test("municipality evidence alone does not include a ward or the ward's coordinates", () => {
  const engine = new AddressSearchEngine([{ id: "sapporo", code: "01100", prefecture: "北海道", city: "札幌市", ward: "中央区", latitude: 43.06, longitude: 141.35 }]);
  const city = engine.normalize("北海道札幌市");
  assert.equal(city?.address, "北海道札幌市");
  assert.equal(city?.latitude, undefined);
  const ward = engine.normalize("北海道札幌市中央区");
  assert.equal(ward?.address, "北海道札幌市中央区");
  assert.equal(ward?.latitude, 43.06);
});

test("a contradictory municipality cannot borrow even a town representative point", () => {
  const engine = new AddressSearchEngine([{ ...shinjukuPoint, chome: undefined }]);
  assert.equal(engine.normalize("東京都千代田区西新宿2丁目")?.latitude, undefined);
  assert.equal(engine.normalize("東京都千代田区西新宿")?.latitude, undefined);
  assert.equal(engine.normalize(shinjukuTown)?.latitude, shinjukuPoint.latitude);
});

test("a conflicting municipality is excluded from both suggestions and normalization", () => {
  const engine = new AddressSearchEngine([shinjukuPoint]);
  for (const query of ["東京都千代田区西新宿2丁目", "大阪府新宿区西新宿2-8-1", "東京都千代田区西新宿2-8-1"]) {
    assert.deepEqual(engine.search(query).results, []);
    assert.equal(engine.normalize(query), null);
  }
});
