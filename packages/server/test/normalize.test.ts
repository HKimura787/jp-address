import test from "node:test";
import assert from "node:assert/strict";
import { findCandidates, splitTown } from "../src/normalize.js";
import type { SearchResult, SearchResponse } from "@jp-address/contracts";
import type { DetailIndex } from "../src/batch.js";

function candidate(id: string, score: number, extra: Partial<SearchResult> = {}): SearchResult {
  return {
    id,
    match_score: score,
    confidence: "high",
    address: id,
    normalized_address: id,
    latitude: 35,
    longitude: 139,
    components: {},
    second_score: 0,
    candidate_count: 1,
    ...extra,
  } as SearchResult;
}
const result = (...results: SearchResult[]) =>
  ({ results, candidate_count: results.length }) as SearchResponse;
test("highest score first, closing ties do not override ambiguity", async () => {
  const a = candidate("a", 0.83),
    b = candidate("b", 0.92),
    c = candidate("c", 0.92);
  const hits = await findCandidates("検索", 2, undefined, async () => result(a, b, c));
  assert.deepEqual(
    hits.results.map((r) => [r.id, r.confidence]),
    [
      ["b", "low"],
      ["c", "low"],
    ],
  );
  assert.equal((await findCandidates("検索", 1, undefined, async () => result(a, b))).results[0].id, "b");
});
test("a split number cannot be joined into a different address", async () => {
  for (const q of ["鳥取県鳥取市面影一丁目1 4番12号", "面影一丁目１　４番１２号"])
    assert.equal(
      (
        await findCandidates(q, 1, undefined, async () => {
          throw Error("unexpected");
        })
      ).results.length,
      0,
    );
  assert.deepEqual(splitTown({ oaza_cho: "十文字町", koaza: "字曙町" }), ["十文字町", "", "字曙町"]);
  assert.deepEqual(splitTown({ oaza_cho: "大字田中" }), ["", "大字田中", ""]);
});
test("station aliases merge and route expansion is not capped at 20", async () => {
  const station = candidate("新宿駅", 1, {
    railway: { type: "station", group: "1", source: "N02", lines: ["JR山手線"] },
    confidence: "low",
  });
  const line = [
    { ...station, id: "same-stop" },
    ...Array.from({ length: 29 }, (_, i) => candidate("駅" + i, 1)),
  ];
  const detail = { stations: (q: string) => (q === "JR山手線" ? line : []) } as unknown as DetailIndex;
  const stops = await findCandidates("JR山手線", 20, detail, async () => result());
  assert.equal(stops.results.length, 30);
  const one = await findCandidates("JR山手線　新宿駅", 20, detail, async () => result(station));
  assert.equal(one.results.length, 1);
  assert.equal(one.results[0].confidence, "high");
});
test("a homonymous feature cannot auto-confirm an ambiguous town", async () => {
  const town = candidate("町", 0.98, { components: { oaza_cho: "冬野" }, confidence: "low" });
  const other = candidate("冬野", 1, {
    place: { kind: "bus_stop", source: "", url: "", area: "", operator: "", source_id: "1" },
  });
  const detail = { places: () => result(other) } as unknown as DetailIndex;
  const answer = await findCandidates("冬野", 20, detail, async () => result(town));
  assert.equal(answer.results[0].id, "町");
  assert.equal(answer.results[0].confidence, "low");
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GenerationManager, DEFAULT_FIXTURE, createEngineForGeneration } from "@jp-address/indexer";
import { BatchService } from "../src/batch.js";
import { parseCsv } from "../src/csv.js";

test("review keeps source rows and sorted options, including ties and unmatched rows", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-review-"));
  const manager = new GenerationManager(root);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const engine = createEngineForGeneration(generation);
  const batches = new BatchService(join(root, "batches"), manager, () => engine, id => manager.get(id));
  t.after(() => { batches.stop(); rmSync(root, { recursive: true, force: true }); });
  const job = batches.create({
    input: "ID,検索キーワード\r\n001,埼玉県川越市　連雀町\r\n002,三の丸\r\n003,該当なしZZ\r\n",
    review: true, generation, engine
  });
  await batches.process(job.id);
  const {headers,rows}=parseCsv(readFileSync(batches.resultPath(job.id),"utf8"));
  assert.deepEqual(headers.slice(-2),["jp_review","jp_status"]);
  assert.deepEqual(rows.map(r=>r[0]),["001","002","003"]);
  const reviews=rows.map(r=>JSON.parse(r[headers.indexOf("jp_review")]));
  assert.equal(reviews[0].options[0][reviews[0].columns.indexOf("jp_normalized_address")],"埼玉県川越市連雀町");
  assert.ok(reviews[1].options.length>1);
  assert.equal(reviews[2].options.length,0);
  for(const {options,columns} of reviews){
    const scores=options.map((r:string[])=>Number(r[columns.indexOf("jp_match_score")]));
    assert.deepEqual(scores,[...scores].sort((a,b)=>b-a));
    for(const option of options)assert.equal(option.length,columns.length);
  }
});

import { createApp } from "../src/app.js";

test("normalize is the sole endpoint for routes and places, including ambiguous candidates", async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-normalize-"));
  const a = candidate("北", 1, { place: { kind: "landmark" } as NonNullable<SearchResult["place"]> });
  const b = { ...a, id: "南" };
  const app = await createApp({ dataRoot, details: () => ({
    area: () => ({prefecture: "東京都", city:"港区"}), counts: {}, search: async () => result(), reverse: async base => base,
    stations: q => q === "環状線" ? [a,b] : [],
    places: q => q === "展望台" ? result(a,b) : q === "北展望台" ? result(a) : result(),
  }) });
  t.after(async () => { await app.close(); rmSync(dataRoot, {recursive:true,force:true}); });
  const post = (query: string, kind?: string, path = "normalize") =>
    app.inject({ method: "POST", url: "/v1/" + path, payload: {query, limit:1, kind} });
  for (const path of ["unified","places","place","railway"])
    assert.equal((await post("展望台", undefined, path)).statusCode, 404);
  const line = (await post("環状線")).json();
  assert.equal(line.route, true);
  assert.equal(line.results.length, 2);
  assert.equal(line.result, null);
  const tied = (await post("展望台")).json();
  assert.equal(tied.result, null);
  assert.equal(tied.candidate_count, 2);
  assert.equal(tied.results.length, 1);
  assert.equal((await post("北展望台")).json().result.id, "北");
  const scoped = (await post("北展望台","place")).json();
  assert.equal(scoped.result.normalized_address, "東京都港区");
  assert.equal(scoped.results[0].components.city, "港区");
  assert.equal((await post("未知")).json().result, null);
  assert.equal((await post("未知","invalid")).statusCode, 422);
});
