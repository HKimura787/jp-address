import test from "node:test";
import assert from "node:assert/strict";
import type { AddressRecord } from "@jp-address/contracts";
import { AddressSearchEngine, normalizeText } from "../src/index.js";

const mito: AddressRecord = { id: "mito", code: "08201", prefecture: "茨城県", city: "水戸市", oaza_cho: "三の丸", latitude: 36.36, longitude: 140.47 };
const nagoya: AddressRecord = { id: "nagoya", code: "23106", prefecture: "愛知県", city: "名古屋市", ward: "中区", oaza_cho: "三の丸", latitude: 35.18, longitude: 136.9 };
const shinjuku: AddressRecord = { id: "shinjuku", code: "13104", prefecture: "東京都", city: "新宿区", oaza_cho: "西新宿", chome: "二丁目", block: "8", house_number: "1", rsdt: true, latitude: 35.6895, longitude: 139.69 };

test("equally supported localities remain searchable but do not supply automatic coordinates", () => {
  const engine = new AddressSearchEngine([mito, { ...mito, id: "mito-copy" }, nagoya]);
  const response = engine.search("三の丸");
  assert.equal(response.candidate_count, 3);
  assert.ok(response.results.every(result => result.latitude !== undefined));
  const result = engine.normalize("三の丸", { limit: 1 });
  assert.ok(result);
  assert.equal(result.latitude, undefined);
  assert.equal(result.longitude, undefined);
  assert.equal(result.point_level, "unmatched");
  assert.equal(result.point_level_rank, 0);
  assert.equal(result.confidence, "low");
  assert.equal(engine.normalize("水戸市三の丸")?.latitude, mito.latitude);
  assert.equal(engine.normalize("愛知県三の丸")?.latitude, nagoya.latitude);
  assert.equal(engine.normalize("三の丸商店街"), null);
});

test("a generic town suffix does not identify a point", () => {
  const engine = new AddressSearchEngine([{ ...mito, oaza_cho: "西町" }, { ...nagoya, oaza_cho: "南町" }]);
  const result = engine.normalize("町");
  assert.ok(result);
  assert.equal(result.confidence, "low");
  assert.equal(result.latitude, undefined);
});

test("explicit city, prefecture, county and ward constraints also apply to search suggestions", () => {
  const town = { ...mito, id: "town", county: "東茨城郡", city: "茨城町", oaza_cho: "小堤" };
  const engine = new AddressSearchEngine([mito, nagoya, shinjuku, town]);
  for (const query of ["茨城県名古屋市三の丸", "愛知県水戸市三の丸", "東京都千代田区西新宿", "愛知県名古屋市西区三の丸", "茨城県北相馬郡茨城町小堤", "茨城県東茨城郡大洗町小堤"]) {
    assert.deepEqual(engine.search(query).results, [], query);
    assert.equal(engine.normalize(query), null, query);
  }
  assert.deepEqual(engine.search("水戸市三の丸").results.map(row => row.id), ["mito"]);
  assert.equal(engine.normalize("茨城県東茨城郡茨城町小堤")?.id, "town");
});

test("postal codes and building details are separated without consuming the house number", () => {
  const engine = new AddressSearchEngine([shinjuku]);
  for (const query of [
    "〒１６３－８００１　東京都新宿区西新宿2-8-1 都庁第一本庁舎 10階",
    "163-8001 東京都新宿区西新宿2丁目8番1号新宿ビル101号室",
    "〒1638001東京都新宿区西新宿2丁目8-1 テストマンション203",
    "東京都新宿区西新宿2-8-1新宿ハイツ302号室",
    "東京都新宿区西新宿2-8-1 12F"
  ]) {
    const search = engine.search(query);
    assert.equal(search.query, query);
    const result = engine.normalize(query);
    assert.equal(result?.match_level, "residence", query);
    assert.equal(result?.address, "東京都新宿区西新宿二丁目8-1", query);
    assert.equal(result?.latitude, shinjuku.latitude, query);
  }
  assert.equal(engine.normalize("〒163-8001"), null);
  assert.equal(engine.normalize("東京都新宿区西新宿2-8-1-3")?.match_level, "block");
});

test("common historical place name glyphs are normalized for both query and data", () => {
  assert.equal(normalizeText("茨城縣水戸市三の丸"), "茨城県水戸市三の丸");
  assert.equal(normalizeText("東京都新宿區西新宿"), "東京都新宿区西新宿");
  assert.equal(new AddressSearchEngine([mito]).normalize("茨城縣水戸市三の丸")?.latitude, mito.latitude);
  assert.equal(new AddressSearchEngine([{ ...mito, prefecture: "茨城縣" }]).normalize("茨城県水戸市三の丸")?.latitude, mito.latitude);
});

test("a building word can immediately follow an address without splitting a room number", () => {
  const engine = new AddressSearchEngine([shinjuku]);
  for (const input of ["西新宿2-8-1アパート101", "西新宿2丁目8番1号101号室", "西新宿2-8-1(別館)"]) {
    assert.equal(engine.normalize(input)?.match_level, "residence", input);
  }
  for (const input of ["西新宿2-8-11号室", "西新宿2-8-10F"]) {
    assert.notEqual(engine.normalize(input)?.match_level, "residence", input);
  }
});

test("a second address after the house number cannot be discarded as a building", () => {
  const engine = new AddressSearchEngine([shinjuku]);
  for (const tail of ["大阪府大阪市中央区", "大阪市中央区"]) {
    assert.equal(engine.normalize("東京都新宿区西新宿2-8-1 " + tail), null);
  }
});
