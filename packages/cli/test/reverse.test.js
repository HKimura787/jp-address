import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("reverse CLI reports distance, radius and generation and rejects missing or invalid options", (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-reverse-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [
    fileURLToPath(new URL("../bin/jp-address.mjs", import.meta.url)), "reverse", "--data-root", root, ...args
  ], { encoding: "utf8" });
  const point = ["--latitude", "35.6895", "--longitude", "139.6917"];
  const exact = run(...point);
  assert.equal(exact.status, 0, exact.stderr);
  const first = JSON.parse(exact.stdout);
  assert.equal(first.radius_m, 1000);
  assert.equal(first.results[0].distance_m, 0);
  assert.equal(first.results[0].address, "東京都新宿区西新宿2丁目");
  const far = run("--latitude", "35.6896", "--longitude", "139.6917", "--radius-m", "1", "--limit", "1");
  assert.equal(far.status, 0, far.stderr);
  const second = JSON.parse(far.stdout);
  assert.equal(second.generation_id, first.generation_id);
  assert.deepEqual(second.results, []);
  for (const invalid of [[], ["--latitude", "", "--longitude", "0"], [...point, "--limit", "0"], [...point, "--radius-m"]]) {
    assert.notEqual(run(...invalid).status, 0);
  }
});
