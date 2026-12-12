import test from "node:test";
import assert from "node:assert/strict";
import type { AddressRecord } from "@jp-address/contracts";
import { AddressSearchEngine } from "../src/index.js";

const renjaku: AddressRecord = {
  id: "town", code: "11201", prefecture: "埼玉県", city: "川越市",
  oaza_cho: "連雀町", latitude: 35.9, longitude: 139.5, rsdt: true
};
const house = { ...renjaku, id: "house", block: "8", house_number: "1", latitude: 35.91 };
const sannomaru = [
  { ...renjaku, id: "mito", code: "08201", prefecture: "茨城県", city: "水戸市", oaza_cho: "三の丸" },
  { ...renjaku, id: "nagoya", code: "23106", prefecture: "愛知県", city: "名古屋市", ward: "中区", oaza_cho: "三の丸" }
];

test("a group or facility identifies only its registered town, preserving the input", () => {
  const engine = new AddressSearchEngine([house, renjaku]);
  for (const query of ["連雀町繁栄会", "川越市連雀町商店街", "連雀町公民館", "埼玉県 川越市　連雀町 商店街振興組合"]) {
    const response = engine.search(query, { generationId: "g" });
    assert.equal(response.query, query);
    assert.equal(response.candidate_count, 1, query);
    const [town] = response.results;
    assert.equal(town.id, "town");
    assert.equal(town.generation_id, "g");
    assert.equal(town.address, "埼玉県川越市連雀町");
    assert.equal(town.match_level, "oaza_cho");
    assert.equal(town.point_level, "oaza_cho");
    assert.equal(town.latitude, renjaku.latitude);
    assert.equal(town.match_kind, "administrative");
    assert.equal(town.confidence, "medium");
    assert.equal(town.inferred_from, "place_name");
    assert.deepEqual(engine.normalize(query, { generationId: "g" }), town);
  }
});

test("inferred names require a complete registered town and matching administrative names", () => {
  const engine = new AddressSearchEngine([renjaku, ...sannomaru]);
  for (const query of ["川越市連雀公民館", "川越市連着町商店街", "川越市架空町商店会", "千葉県川越市連雀町繁栄会",
    "川越市川越市連雀町公民館", "水戸市連雀町繁栄会", "繁栄会", "商店街", "連雀町8-1商店会"]) {
    assert.deepEqual(engine.search(query).results, [], query);
    assert.equal(engine.normalize(query), null, query);
  }
});

test("ambiguous inferred towns are searchable but never auto-selected, even at limit one", () => {
  const engine = new AddressSearchEngine(sannomaru);
  const query = "三の丸商店街";
  const response = engine.search(query);
  assert.deepEqual(response.results.map(row => row.id), ["mito", "nagoya"]);
  assert.ok(response.results.every(row => row.confidence === "low"));
  assert.equal(engine.search(query, { limit: 1 }).candidate_count, 2);
  assert.equal(engine.normalize(query, { limit: 1 }), null);
  assert.equal(engine.normalize("水戸市三の丸商店街")?.id, "mito");
  assert.equal(engine.normalize("名古屋市中区三の丸公民館")?.id, "nagoya");
});

test("inferred towns never borrow a point from a more detailed address", () => {
  const engine = new AddressSearchEngine([house, { ...house, id: "next", house_number: "2" }]);
  const result = engine.normalize("連雀町公民館");
  assert.equal(result?.address, "埼玉県川越市連雀町");
  assert.equal(result?.candidate_count, 1);
  assert.equal(result?.latitude, undefined);
  assert.equal(result?.longitude, undefined);
  assert.equal(result?.point_level, "unmatched");
});

test("a normal address keeps its ordinary confidence and detail", () => {
  const engine = new AddressSearchEngine([house]);
  const result = engine.normalize("埼玉県川越市連雀町8-1");
  assert.equal(result?.match_level, "residence");
  assert.equal(result?.latitude, house.latitude);
  assert.ok(result && !("inferred_from" in result));
});

test("a registered town whose name ends in a facility word takes precedence over inference", () => {
  const literal = { ...renjaku, id: "literal", oaza_cho: "連雀町商店街", latitude: 35.96 };
  const engine = new AddressSearchEngine([renjaku, literal]);
  const result = engine.normalize("川越市連雀町商店街");
  assert.equal(result?.id, literal.id);
  assert.equal(result?.latitude, literal.latitude);
  assert.equal(result?.inferred_from, undefined);
});

test("an ambiguous literal town ending in a facility word is never auto-selected", () => {
  const query = "三の丸商店街";
  const engine = new AddressSearchEngine(sannomaru.map(row => ({ ...row, oaza_cho: query })));
  const response = engine.search(query, { limit: 1 });
  assert.equal(response.candidate_count, 2);
  assert.equal(response.results.length, 1);
  assert.equal(response.results[0].inferred_from, undefined);
  assert.equal(engine.normalize(query, { limit: 1 }), null);
  assert.equal(engine.normalize("水戸市" + query)?.id, "mito");
});

test("conflicting centers for one inferred town do not select a point by id", () => {
  const other = { ...renjaku, id: "other", latitude: 35.96 };
  for (const rows of [[other, renjaku, house], [renjaku, other, {...renjaku, id:"copy"}]]) {
    const result = new AddressSearchEngine(rows).normalize("川越市連雀町繁栄会");
    assert.equal(result?.point_level, "unmatched");
    assert.equal(result?.latitude, undefined);
  }
});
