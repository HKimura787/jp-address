import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { railway } from "./railway.mjs";

const rows = [
  ["東京", "01", "東北線"],
  ["東京", "11", "京葉線"],
  ["品川", "25", "山手線"],
  ["品川", "25", "山手線"],
  ["高輪ゲートウェイ", "26", "東海道線"],
  ["三宮", "31", "山手線", "神戸市"],
  ["早稲田", "42", "荒川線", "東京都"],
];
const stations = rows.map(([name, group, line, op = "東日本旅客鉄道"], i) => [
  name, group, String(i), line, op, [139 + i / 100, 35], "12",
]);
const rail = railway({ stations, sections: stations.map(([, , , line, op]) => [line, op, []]) });

test("expand line aliases by operator without changing physical line geometry results", () => {
  assert.deepEqual(rail.stations("ＪＲ 山手線").map(s => s.address), ["東京駅", "品川駅", "高輪ゲートウェイ駅"]);
  assert.equal(rail.stations("JR東日本 山手線")[0].longitude, 139);
  assert.deepEqual(rail.stations("神戸市営山手線").map(s => s.address), ["三宮駅"]);
  assert.equal(rail.stations("山手線").length, 4);
  assert.equal(rail.stations("山手線")[3].railway.operator, "神戸市");
  assert.equal(rail.stations("東京さくらトラム")[0].address, "早稲田駅");
  assert.deepEqual(rail.stations("新宿駅"), []);
  assert.deepEqual(rail.stations("不明路線"), []);
  assert.equal(rail("JR山手線").results[0].railway.stations.length, 1);
  assert.equal(rail("山手線").candidate_count, 2);
});

test("all stops are returned, with exact ties across a long line", () => {
  const many = Array.from({length: 150}, (_, i) => ["地名" + i, String(i), String(i), "青線", "青鉄道", [130, 32]]);
  const hits = railway({ stations: many, sections: [["青線", "青鉄道", []]] }).stations("青線");
  assert.equal(hits.length, 150);
  assert.equal(new Set(hits.map(s => s.id)).size, 150);
  assert.ok(hits.every(s => s.candidate_count === 150 && s.match_score === 1 && s.confidence === "low"));
});

test("N02-25 service stops match JY01–30", {skip: !process.env.N02_ARTIFACT}, () => {
  const search = railway(JSON.parse(gunzipSync(readFileSync(process.env.N02_ARTIFACT))));
  const jr = search.stations("JR山手線");
  assert.equal(jr.length, 30);
  assert.equal(new Set(jr.map(s => s.address)).size, 30);
  assert.deepEqual([0, 8, 24, 25, 29].map(i => jr[i].address), ["東京駅", "田端駅", "品川駅", "高輪ゲートウェイ駅", "有楽町駅"]);
  assert.ok(jr.every(s => s.longitude > 139.6 && s.longitude < 139.8 && s.latitude > 35.6 && s.latitude < 35.8));
  const all = search.stations("山手線");
  assert.equal(all.length, 38);
  assert.equal(all.filter(s => s.railway.operator === "神戸市").length, 8);
});
