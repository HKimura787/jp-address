import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AddressRecord } from "@jp-address/contracts";
import { AddressSearchEngine } from "../src/index.js";

test("fixture covers all 47 prefectures with deterministic exact lookup", () => {
  const path = resolve(process.cwd(), "../..", "fixtures", "addresses.json");
  const records = JSON.parse(readFileSync(path, "utf8")) as AddressRecord[];
  assert.equal(new Set(records.map((record) => record.prefecture)).size, 47);
  const engine = new AddressSearchEngine(records);
  for (const record of records) {
    const result = engine.normalize(`${record.prefecture}${record.city}`);
    assert.equal(result?.id, record.id, `${record.prefecture}${record.city}`);
  }
});

