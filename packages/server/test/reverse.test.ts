import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GenerationManager } from "@jp-address/indexer";
import { createApp } from "../src/app.js";

test("reverse API uses the selected generation, validates coordinates and never substitutes distant points", async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-reverse-api-"));
  const app = await createApp({ dataRoot });
  t.after(async () => { await app.close(); rmSync(dataRoot, { recursive: true, force: true }); });
  const manager = new GenerationManager(dataRoot);
  const reverse = (payload: object) => app.inject({ method: "POST", url: "/v1/reverse", payload });
  const point = { latitude: 35.6895, longitude: 139.6917 };
  const response = await reverse(point);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    ...point, radius_m: 1000, generation_id: manager.current()?.generation_id,
    results: [{ ...point, id: "tokyo-shinjuku", components:{prefecture:"東京都",city:"新宿区",oaza_cho:"西新宿",chome:"2丁目"}, address: "東京都新宿区西新宿2丁目", distance_m: 0, point_level: "chome" }]
  });
  const updated = manager.create();
  const empty = await reverse({ latitude: 0, longitude: 0, radius_m: 50000, limit: 100 });
  assert.equal(empty.json().generation_id, updated.id);
  assert.deepEqual(empty.json().results, []);
  for (const invalid of [{ latitude: 91 }, { latitude: "35" }, { longitude: -181 }, { longitude: null },
    { radius_m: 0 }, { radius_m: 50001 }, { radius_m: null }, { limit: 0 }, { limit: 1.5 }, { limit: 101 }]) {
    assert.equal((await reverse({ ...point, ...invalid })).statusCode, 422, JSON.stringify(invalid));
  }
  assert.equal((await reverse({})).statusCode, 422);
});
