import { test } from "node:test";
import assert from "node:assert/strict";
import { places } from "./places.mjs";
import { railway } from "./railway.mjs";
import { details } from "./abr.mjs";

const pt = [135, 35];
const stations = [
  ["梅田", "1", "1", "1号線(御堂筋線)", "大阪市高速電気軌道", pt, "21"],
  ["早稲田", "2", "2", "荒川線", "東京都", pt, "21"],
  ["早稲田", "3", "3", "5号線東西線", "東京地下鉄", pt, "12"],
  ["富山駅", "4", "4", "富山港線", "富山地方鉄道", pt, "21"],
];
const rail = railway({ stations, sections: stations.map(([, , , line, op]) => [line, op, [pt, [136, 36]]]) });
const poi = places();
poi.ingest(
  [
    ["bus_stop", "中央", 135, 35, "b1", "大阪府", "山梨県", ""],
    ["bus_stop", "中央", 140, 36, "n1", "東京都", "", ""],
    ["intersection", "中央", 139, 35, "n2", "", "", ""],
    ["port", "中央埠頭", 135, 34, "w1", "", "", ""],
    ["landmark", "緑公園", 136, 34, "w2", "", "", ""],
  ]
    .map((r) => JSON.stringify(r))
    .join("\n"),
);
const index = details({ cities: {}, shards: [], id: "fixture" }, undefined, rail, poi);

test("tram names exclude subway, preserve same-name station groups and suffix", async () => {
  for (const q of ["梅田電停", "御堂筋線 梅田停留場"])
    assert.equal((await index.search(q, 1, true)).candidate_count, 0);
  assert.equal(rail("東京都早稲田駅", 1, true).candidate_count, 0);
  assert.equal(rail("都電早稲田電停").candidate_count, 1);
  assert.equal(rail("早稲田停留場").results[0].latitude, 35);
  assert.equal(rail("早稲田駅", 1, true).results[0].latitude, undefined);
  assert.equal(rail("富山駅").results[0].address, "富山駅");
  assert.equal(rail("都電荒川線", 1, false, true, true).results[0].railway.geometry.type, "MultiLineString");
  assert.equal(rail("都電荒川線", 1, true).results[0].latitude, undefined);
});
test("place names keep categories and do not leak ambiguous coordinates", async () => {
  assert.equal(poi("中央").candidate_count, 3);
  const hit = (await index.search("中央バス停", 1, true)).results[0];
  assert.equal(hit.candidate_count, 2);
  assert.equal(hit.latitude, undefined);
  assert.equal(hit.longitude, undefined);
  assert.equal(hit.confidence, "low");
  assert.equal(poi("大阪府 中央バス停").results[0].latitude, 35);
  assert.equal(poi("山梨県 中央バス停").candidate_count, 0);
  assert.equal(poi("中央交差点").results[0].place.kind, "intersection");
  assert.equal(poi("中央ふ頭").results[0].place.kind, "port");
  assert.equal(poi("緑公園").results[0].place.kind, "landmark");
  assert.equal(await index.search("中央", 1, true), undefined);
});

test("ports always require review and a tower name does not select its bus stop", () => {
  const lookup = places();
  lookup.ingest(
    [
      ["port", "東京港", 139.79, 35.61, "Q1-1", "", "", ""],
      ["bus_stop", "東京タワー", 139.74, 35.65, "b2", "", "", ""],
      ["landmark", "東京タワー", 139.7456, 35.6586, "Q2-2", "", "", ""],
    ]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );
  assert.equal(lookup("東京港").results[0].latitude, 35.61);
  assert.equal(lookup("東京港", 1, true, false).results[0].latitude, undefined);
  assert.equal(lookup("東京タワー").results[0].place.kind, "landmark");
  assert.equal(lookup("東京タワーバス停").results[0].place.kind, "bus_stop");
});
