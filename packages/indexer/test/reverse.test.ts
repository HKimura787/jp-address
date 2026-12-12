import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { AddressRecord } from "@jp-address/contracts";
import { DEFAULT_FIXTURE, GenerationManager, reverseGeocode } from "../src/index.js";

test("reverse search respects radius, keeps ties at the limit and supports generations without a spatial index", (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-reverse-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourcePath = join(root, "input.json");
  const data: AddressRecord[] = JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8"));
  const town = { code: "13104", prefecture: "東京都", city: "新宿区", oaza_cho: "西新宿", latitude: 0, longitude: 0 };
  data.push(
    { ...town, id: "missing", longitude: undefined },
    { ...town, id: "near", block: "8", house_number: "1", rsdt: true },
    { ...town, id: "west", longitude: -0.001, parcel_number: "7" },
    { ...town, id: "east", longitude: 0.001 },
    { ...town, id: "far", latitude: 0.002 },
    { ...town, id: "dateline", longitude: -179.999 }
  );
  writeFileSync(sourcePath, JSON.stringify(data));
  const ref = new GenerationManager(root).create({ sourcePath });
  const query = { latitude: 0, longitude: 0, limit: 2 };
  const result = reverseGeocode(ref, query);
  assert.deepEqual(result.results.map(x => [x.id, x.point_level]), [["near", "residence"], ["east", "oaza_cho"], ["west", "parcel"]]);
  assert.ok(Math.abs(result.results[1].distance_m - 111.195) < 0.001);
  assert.deepEqual(reverseGeocode(ref, { ...query, radius_m: 111 }).results.map(x => x.id), ["near"]);
  assert.equal(reverseGeocode(ref, { latitude: 0, longitude: 179.999 }).results[0].id, "dateline");
  assert.throws(() => reverseGeocode(ref, { ...query, latitude: Number.NaN }), /latitude/);
  assert.throws(() => reverseGeocode(ref, { ...query, longitude: Infinity }), /longitude/);

  const db = new Database(join(ref.path, "index.sqlite"));
  try { db.exec("DROP INDEX addresses_point_idx; PRAGMA user_version = 2"); }
  finally { db.close(); }
  assert.deepEqual(reverseGeocode(ref, query), result);
});
