import assert from "node:assert/strict";
import test from "node:test";
import { resolveReading } from "../src/readings.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AddressSearchEngine } from "../src/index.js";
import { fixtureReadings } from "../src/fixture-readings.js";
import type { AddressRecord } from "@jp-address/contracts";

test("readings convert complete registered names in kana and roman script", () => {
  for (const query of ["しんじゅくく", "Shinjuku", "Ｓｈｉｎｊｕｋｕ－ｋｕ", "シンジュクク"]) {
    assert.equal(resolveReading(query), "新宿区");
  }
  for (const query of ["ニシシンジュク", "ﾆｼｼﾝｼﾞｭｸ", "Nishi-Shinjuku"]) {
    assert.equal(resolveReading(query), "西新宿");
  }
});

test("readings preserve address context and numeric tails", () => {
  assert.equal(resolveReading("とうきょうとしんじゅくくにししんじゅく2-8-1"), "東京都新宿区西新宿2-8-1");
  assert.equal(resolveReading("Tokyo Shinjuku-ku Nishi-Shinjuku 2-8-1"), "東京都新宿区西新宿2-8-1");
  assert.equal(resolveReading("川越市れんじゃくちょう"), "川越市連雀町");
  assert.equal(resolveReading("かわごえしれんじゃくちょう繁栄会"), "川越市連雀町繁栄会");
});

test("unknown readings and ambiguous homophones do not select arbitrary places", () => {
  for (const query of ["", "ShinjukuUnknown", "東京都新宿区西新宿", "まるのうち", "Marunouchi"]) {
    assert.equal(resolveReading(query), query);
  }
});

test("search and normalization preserve the input and resolve the full fixture readings", () => {
  const records: AddressRecord[] = JSON.parse(readFileSync(resolve(process.cwd(), "../../fixtures/addresses.json"), "utf8"));
  const engine = new AddressSearchEngine(records);
  const tested = new Set<string>();
  for (const [pref, city, towns] of fixtureReadings) {
    const expected = records.find(row => row.prefecture === pref[0] &&
      [row.county, row.city, row.ward].join("") === city[0] && row.oaza_cho === towns[0]?.[0]);
    assert.ok(expected);
    const kana = [pref[1], city[1], towns[0]?.[1]].join("");
    const hiragana = kana.replace(/[ァ-ヶ]/gu, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
    const roman = [pref[2], city[2], towns[0]?.[2]].join(" ").trim();
    for (const query of [kana, hiragana, roman]) {
      const response = engine.search(query);
      assert.equal(response.query, query);
      assert.equal(response.results[0]?.id, expected.id, query);
      assert.equal(engine.normalize(query)?.id, expected.id, query);
    }
    tested.add(expected.id);
  }
  assert.equal(tested.size, records.length);
});

test("different readings of Marunouchi need administrative context", () => {
  assert.equal(resolveReading("高知市まるのうち"), "高知市丸ノ内");
  assert.equal(resolveReading("こうふしまるのうち"), "甲府市丸の内");
});
