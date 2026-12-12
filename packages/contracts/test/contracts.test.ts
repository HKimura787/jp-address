import test from "node:test";
import assert from "node:assert/strict";
import { assertSearchRequest, MATCH_LEVEL_RANK, MAX_QUERY_LENGTH } from "../src/index.js";

test("contract validation rejects empty queries", () => {
  assert.throws(() => assertSearchRequest({ query: " " }), /non-empty/);
  assert.doesNotThrow(() => assertSearchRequest({ query: "広島県", limit: 20 }));
  assert.equal(MATCH_LEVEL_RANK.parcel, MATCH_LEVEL_RANK.residence);
});


test("contract validation bounds the query length and limit", () => {
  assert.equal(MAX_QUERY_LENGTH, 500);
  assert.doesNotThrow(() => assertSearchRequest({ query: "あ".repeat(MAX_QUERY_LENGTH) }));
  assert.throws(() => assertSearchRequest({ query: "あ".repeat(MAX_QUERY_LENGTH + 1) }), /at most 500 characters/);
  assert.throws(() => assertSearchRequest({ query: 123 }), /non-empty/);
  assert.throws(() => assertSearchRequest(null), /must be an object/);
  for (const limit of [0, 101, 1.5]) assert.throws(() => assertSearchRequest({ query: "広島県", limit }), /between 1 and 100/);
  for (const limit of [1, 100]) assert.doesNotThrow(() => assertSearchRequest({ query: "広島県", limit }));
});

test("published schemas carry the same query limit as the validator", async () => {
  const { readFileSync } = await import("node:fs");
  const schemaUrl = [new URL("../schemas/api.schema.json", import.meta.url), new URL("../../schemas/api.schema.json", import.meta.url)];
  const openapiUrl = [new URL("../../../openapi/openapi.yaml", import.meta.url), new URL("../../../../openapi/openapi.yaml", import.meta.url)];
  const read = (candidates: URL[]): string => { for (const url of candidates) { try { return readFileSync(url, "utf8"); } catch { /* next */ } } throw new Error("schema file not found"); };
  assert.match(read(schemaUrl), new RegExp(`"query": \\{ "type": "string", "minLength": 1, "maxLength": ${MAX_QUERY_LENGTH} \\}`));
  assert.match(read(openapiUrl), new RegExp(`query: \\{ type: string, minLength: 1, maxLength: ${MAX_QUERY_LENGTH} \\}`));
});
