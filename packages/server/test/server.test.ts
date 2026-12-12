import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import iconv from "iconv-lite";
import { DEFAULT_FIXTURE, GenerationManager, createEngineForGeneration } from "@jp-address/indexer";
import { BatchService } from "../src/batch.js";
import type { AddressSearchEngine } from "@jp-address/core";
import { MAX_QUERY_LENGTH } from "@jp-address/contracts";
import { createApp, tokenMatches } from "../src/app.js";
import { parseCsv } from "../src/csv.js";

test("fixture API searches locally and returns structured match levels", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-")) });
  const search = await app.inject({ method: "POST", url: "/v1/search", payload: { query: "広島県 高原町", limit: 5 } });
  assert.equal(search.statusCode, 200);
  const body = search.json();
  assert.equal(body.results[0].id, "hiroshima-kogen");
  assert.equal(body.results[0].generation_id !== undefined, true);
  const health = await app.inject({ method: "GET", url: "/v1/health" });
  assert.equal(health.statusCode, 200);
  await app.close();
});

test("invalid and unmatched requests use the documented contract", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-")) });
  const invalid = await app.inject({ method: "POST", url: "/v1/search", payload: { query: "" } });
  assert.equal(invalid.statusCode, 422);
  const malformed = await app.inject({ method: "POST", url: "/v1/search", headers: { "content-type": "application/json" }, payload: "{" });
  assert.equal(malformed.statusCode, 422);
  const unmatched = await app.inject({ method: "POST", url: "/v1/search", payload: { query: "存在しない住所" } });
  assert.equal(unmatched.statusCode, 200);
  assert.deepEqual(unmatched.json().results, []);
  const badMapping = await app.inject({ method: "POST", url: "/v1/batches", payload: { csv: "住所\r\n広島県 高原町\r\n", column_mapping: { address: "存在しない列" } } });
  assert.equal(badMapping.statusCode, 422);
  await app.close();
});

test("LAN binding fails closed without token and CORS configuration", async () => {
  await assert.rejects(() => createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-")), host: "0.0.0.0" }), /LAN binding/);
});

test("LAN read/admin tokens protect the refresh boundary", async () => {
  const app = await createApp({
    dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-lan-")),
    host: "0.0.0.0",
    readToken: "read-secret",
    adminToken: "admin-secret",
    corsOrigins: ["http://localhost:5173"]
  });
  const unauthenticated = await app.inject({ method: "POST", url: "/v1/search", payload: { query: "広島県 高原町" } });
  assert.equal(unauthenticated.statusCode, 401);
  const read = await app.inject({ method: "POST", url: "/v1/search", headers: { authorization: "Bearer read-secret", origin: "http://localhost:5173" }, payload: { query: "広島県 高原町" } });
  assert.equal(read.statusCode, 200);
  const readRefresh = await app.inject({ method: "POST", url: "/v1/dataset/refresh", headers: { authorization: "Bearer read-secret" } });
  assert.equal(readRefresh.statusCode, 401);
  const adminRefresh = await app.inject({ method: "POST", url: "/v1/dataset/refresh", headers: { authorization: "Bearer admin-secret" } });
  assert.equal(adminRefresh.statusCode, 202);
  await app.close();
});

test("CSV batch keeps input order and fixes its generation at submission", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-")) });
  const response = await app.inject({ method: "POST", url: "/v1/batches", payload: { csv: "id,住所\r\n1,広島県 高原町\r\n2,存在しない住所\r\n", column_mapping: { address: "住所" }, output_mode: "full" } });
  assert.equal(response.statusCode, 202);
  const queued = response.json();
  assert.equal(typeof queued.generation_id, "string");
  let status = queued;
  for (let attempt = 0; attempt < 50 && status.status !== "completed"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    status = (await app.inject({ method: "GET", url: `/v1/batches/${queued.id}` })).json();
  }
  assert.equal(status.status, "completed");
  assert.equal(status.processed_rows, 2);
  const result = await app.inject({ method: "GET", url: `/v1/batches/${queued.id}/result` });
  assert.equal(result.statusCode, 200);
  assert.match(result.body, /id,住所,jp_normalized_address/);
  assert.match(result.body, /神石高原町/);
  await app.close();
});

test("CSV batch defaults to a clear address header, then the first column", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-")) });

  const submitAndRead = async (csv: string) => {
    const response = await app.inject({ method: "POST", url: "/v1/batches", payload: { csv, output_mode: "full" } });
    assert.equal(response.statusCode, 202);
    const queued = response.json();
    let status = queued;
    for (let attempt = 0; attempt < 50 && status.status !== "completed"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      status = (await app.inject({ method: "GET", url: `/v1/batches/${queued.id}` })).json();
    }
    assert.equal(status.status, "completed");
    const result = await app.inject({ method: "GET", url: `/v1/batches/${queued.id}/result` });
    assert.equal(result.statusCode, 200);
    return parseCsv(result.body);
  };

  const explicitHeader = await submitAndRead("id,address_line,notes\r\n1,広島県 高原町,北海道札幌市中央区\r\n");
  const explicitAddressIndex = explicitHeader.headers.indexOf("jp_normalized_address");
  assert.equal(explicitHeader.rows[0]?.[explicitAddressIndex], "広島県神石郡神石高原町");

  const firstColumnFallback = await submitAndRead("value,notes\r\n広島県 高原町,北海道札幌市中央区\r\n");
  const fallbackAddressIndex = firstColumnFallback.headers.indexOf("jp_normalized_address");
  assert.equal(firstColumnFallback.rows[0]?.[fallbackAddressIndex], "広島県神石郡神石高原町");

  await app.close();
});

test("batch resume skips rows already persisted in job.json and result.csv", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-server-data-"));
  const batchRoot = mkdtempSync(join(tmpdir(), "jp-address-server-batches-"));
  const manager = new GenerationManager(dataRoot);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const engineFor = (id: string) => createEngineForGeneration(manager.get(id));
  const batches = new BatchService(batchRoot, manager, engineFor, (id) => manager.get(id));

  // Produce a canonical header plus the first row, then use it as the
  // persisted partial result for a two-row job. This mirrors a process stop
  // immediately after row 1 was flushed and before row 2 was started.
  const firstOnly = batches.create({
    input: "id,住所\r\n1,広島県 高原町\r\n",
    mapping: { address: "住所" },
    outputMode: "full",
    generation,
    engine: engineFor(generation.id)
  });
  await batches.process(firstOnly.id);
  const firstResult = readFileSync(join(batchRoot, firstOnly.id, "result.csv"), "utf8");

  const resumed = batches.create({
    input: "id,住所\r\n1,広島県 高原町\r\n2,京都府京都市中京区\r\n",
    mapping: { address: "住所" },
    outputMode: "full",
    generation,
    engine: engineFor(generation.id)
  });
  const resumedPath = join(batchRoot, resumed.id);
  const persisted = JSON.parse(readFileSync(join(resumedPath, "job.json"), "utf8")) as typeof resumed;
  writeFileSync(join(resumedPath, "result.csv"), firstResult, "utf8");
  writeFileSync(join(resumedPath, "job.json"), `${JSON.stringify({ ...persisted, status: "running", processed_rows: 1, succeeded_rows: 0, ambiguous_rows: 1, unmatched_rows: 0, error_rows: 0 }, null, 2)}\n`, "utf8");

  await batches.process(resumed.id);
  const status = batches.get(resumed.id);
  assert.equal(status?.status, "completed");
  assert.equal(status?.processed_rows, 2);
  assert.equal(status?.succeeded_rows, 0);
  assert.equal(status?.ambiguous_rows, 2);
  const parsed = parseCsv(readFileSync(join(resumedPath, "result.csv"), "utf8"));
  assert.deepEqual(parsed.rows.map((row) => row[0]), ["1", "2"]);

  // IDs are generated UUIDs and are the only values allowed to become path
  // components. Invalid external IDs must not escape the batch root.
  assert.equal(batches.get("../outside"), undefined);
  assert.throws(() => batches.resultPath("../outside"), /invalid batch id/);
  await batches.process("../outside");
});

test("batch resume reconciles a result row flushed before its checkpoint", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-server-data-ahead-"));
  const batchRoot = mkdtempSync(join(tmpdir(), "jp-address-server-batches-ahead-"));
  const manager = new GenerationManager(dataRoot);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const engineFor = (id: string) => createEngineForGeneration(manager.get(id));
  const batches = new BatchService(batchRoot, manager, engineFor, (id) => manager.get(id));

  const firstOnly = batches.create({ input: "id,住所\r\n1,広島県 高原町\r\n", mapping: { address: "住所" }, outputMode: "full", generation, engine: engineFor(generation.id) });
  await batches.process(firstOnly.id);
  const firstResult = readFileSync(join(batchRoot, firstOnly.id, "result.csv"), "utf8");

  const resumed = batches.create({ input: "id,住所\r\n1,広島県 高原町\r\n2,京都府京都市中京区\r\n", mapping: { address: "住所" }, outputMode: "full", generation, engine: engineFor(generation.id) });
  const resumedPath = join(batchRoot, resumed.id);
  const persisted = JSON.parse(readFileSync(join(resumedPath, "job.json"), "utf8")) as typeof resumed;
  writeFileSync(join(resumedPath, "result.csv"), firstResult, "utf8");
  writeFileSync(join(resumedPath, "job.json"), `${JSON.stringify({ ...persisted, status: "running", processed_rows: 0, succeeded_rows: 0, ambiguous_rows: 0, unmatched_rows: 0, error_rows: 0 }, null, 2)}\n`, "utf8");

  await batches.process(resumed.id);
  assert.equal(batches.get(resumed.id)?.status, "completed");
  assert.equal(batches.get(resumed.id)?.processed_rows, 2);
  // The row that was ahead of the checkpoint is reprocessed, so it is counted.
  assert.equal(batches.get(resumed.id)?.succeeded_rows, 0);
  assert.equal(batches.get(resumed.id)?.ambiguous_rows, 2);
  const parsed = parseCsv(readFileSync(join(resumedPath, "result.csv"), "utf8"));
  assert.deepEqual(parsed.rows.map((row) => row[0]), ["1", "2"]);
});

test("multipart CSV is spooled and decoded as CP932", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-")) });
  const boundary = "jp-address-test-boundary";
  const csv = iconv.encode("id,住所\r\n1,京都府京都市中京区\r\n", "cp932");
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="addresses.csv"\r\nContent-Type: text/csv\r\n\r\n`, "utf8");
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const response = await app.inject({ method: "POST", url: "/v1/batches", headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat([head, csv, tail]) });
  assert.equal(response.statusCode, 202);
  const queued = response.json();
  assert.equal(queued.encoding, "cp932");
  let status = queued;
  for (let attempt = 0; attempt < 50 && status.status !== "completed"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    status = (await app.inject({ method: "GET", url: `/v1/batches/${queued.id}` })).json();
  }
  assert.equal(status.status, "completed");
  await app.close();
});

test("health reports a missing current generation as degraded without internals", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-server-health-"));
  const app = await createApp({ dataRoot });
  assert.equal((await app.inject({ method: "GET", url: "/v1/health" })).json().status, "ok");
  rmSync(join(dataRoot, "current.json"));
  const degraded = await app.inject({ method: "GET", url: "/v1/health" });
  assert.equal(degraded.statusCode, 503);
  assert.equal(degraded.json().status, "degraded");
  assert.equal(degraded.body.includes(dataRoot), false);
  const dataset = await app.inject({ method: "GET", url: "/v1/dataset" });
  assert.equal(dataset.statusCode, 503);
  assert.deepEqual(dataset.json(), { error: "dataset is unavailable" });
  await app.close();
});

test("loopback CORS admits local origins only", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-cors-")) });
  const allowed = async (origin: string) => (await app.inject({ method: "GET", url: "/v1/health", headers: { origin } })).headers["access-control-allow-origin"];
  assert.equal(await allowed("http://localhost:5173"), "http://localhost:5173");
  assert.equal(await allowed("http://127.0.0.1:4173"), "http://127.0.0.1:4173");
  assert.equal(await allowed("https://evil.example"), undefined);
  assert.equal(await allowed("http://localhost.evil.example"), undefined);
  assert.equal(await allowed("http://localhost:5173.evil.example"), undefined);
  await app.close();
});

test("token comparison accepts only the exact token", () => {
  assert.equal(tokenMatches("read-secret", "read-secret"), true);
  assert.equal(tokenMatches("read-secreT", "read-secret"), false);
  assert.equal(tokenMatches("read-secret-longer", "read-secret"), false);
  assert.equal(tokenMatches("", "read-secret"), false);
  assert.equal(tokenMatches(undefined, "read-secret"), false);
  assert.equal(tokenMatches("read-secret", undefined), false);
  assert.equal(tokenMatches("", ""), false);
});

test("query length is bounded at the documented limit", async () => {
  const app = await createApp({ dataRoot: mkdtempSync(join(tmpdir(), "jp-address-server-limit-")) });
  const atLimit = await app.inject({ method: "POST", url: "/v1/search", payload: { query: "あ".repeat(MAX_QUERY_LENGTH) } });
  assert.equal(atLimit.statusCode, 200);
  const over = await app.inject({ method: "POST", url: "/v1/search", payload: { query: "あ".repeat(MAX_QUERY_LENGTH + 1) } });
  assert.equal(over.statusCode, 422);
  await app.close();
});

test("batch counts each row once and survives a non-comma delimiter resume", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-server-data-counts-"));
  const batchRoot = mkdtempSync(join(tmpdir(), "jp-address-server-batches-counts-"));
  const manager = new GenerationManager(dataRoot);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const real = createEngineForGeneration(manager.get(generation.id));
  // A row whose search throws must be an error row, not also an unmatched row.
  const failing = { normalize: (query: string, options: Parameters<AddressSearchEngine["normalize"]>[1]) => { if (query.includes("壊れた行")) throw new Error("boom"); return real.normalize(query, options); } } as unknown as AddressSearchEngine;
  const batches = new BatchService(batchRoot, manager, () => failing, (id) => manager.get(id));
  const input = "id;住所;memo\r\n1;広島県神石郡神石高原町;=HYPERLINK(\"http://example.invalid\")\r\n2;壊れた行;-12.5\r\n3;存在しない住所;メモ\r\n";
  const job = batches.create({ input, delimiter: ";", outputMode: "simple", generation, engine: failing });
  await batches.process(job.id);
  const done = batches.get(job.id);
  assert.equal(done?.status, "completed");
  assert.deepEqual([done?.processed_rows, done?.succeeded_rows, done?.unmatched_rows, done?.error_rows], [3, 1, 1, 1]);
  const jobPath = join(batchRoot, job.id);
  const fullResult = readFileSync(join(jobPath, "result.csv"), "utf8");
  const parsed = parseCsv(fullResult);
  assert.deepEqual(parsed.rows.map(row => row.at(-1)), ["success","error","unmatched"]);
  assert.deepEqual(parsed.headers.slice(0, 4), ["id", "住所", "memo", "jp_normalized_address"]);
  assert.deepEqual(parsed.rows.map((row) => row[2]), ["'=HYPERLINK(\"http://example.invalid\")", "-12.5", "メモ"]);

  // Simulate a stop after the first row: the comma-separated result must be
  // readable on resume even though the input is semicolon-separated.
  const lines = fullResult.split("\r\n");
  writeFileSync(join(jobPath, "result.csv"), `${lines.slice(0, 2).join("\r\n")}\r\n`, "utf8");
  writeFileSync(join(jobPath, "job.json"), `${JSON.stringify({ ...done, status: "running", finished_at: undefined, processed_rows: 1, succeeded_rows: 1, unmatched_rows: 0, error_rows: 0 }, null, 2)}\n`, "utf8");
  await batches.process(job.id);
  const resumed = batches.get(job.id);
  assert.equal(resumed?.status, "completed", resumed?.error);
  assert.deepEqual([resumed?.processed_rows, resumed?.succeeded_rows, resumed?.unmatched_rows, resumed?.error_rows], [3, 1, 1, 1]);
  assert.equal(readFileSync(join(jobPath, "result.csv"), "utf8"), fullResult);
  batches.stop();
});

test("a large batch checkpoints in groups and yields between them", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-server-data-large-"));
  const batchRoot = mkdtempSync(join(tmpdir(), "jp-address-server-batches-large-"));
  const manager = new GenerationManager(dataRoot);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const engine = createEngineForGeneration(manager.get(generation.id));
  const batches = new BatchService(batchRoot, manager, () => engine, (id) => manager.get(id));
  const rowCount = 1000;
  const input = `id,住所\r\n${Array.from({ length: rowCount }, (_, index) => `${index + 1},広島県 高原町`).join("\r\n")}\r\n`;
  const job = batches.create({ input, outputMode: "simple", generation, engine });
  let ticks = 0;
  const seen = new Set<number>();
  const timer = setInterval(() => { ticks += 1; seen.add(batches.get(job.id)?.processed_rows ?? -1); }, 0);
  await batches.process(job.id);
  clearInterval(timer);
  assert.equal(batches.get(job.id)?.status, "completed");
  assert.equal(batches.get(job.id)?.ambiguous_rows, rowCount);
  assert.equal(batches.get(job.id)?.succeeded_rows, 0);
  assert.equal(parseCsv(readFileSync(join(batchRoot, job.id, "result.csv"), "utf8")).rows.length, rowCount);
  // Other work ran while the batch was in progress and saw partial progress.
  assert.ok(ticks >= 2, `event loop was blocked (ticks=${ticks})`);
  assert.ok([...seen].some((value) => value > 0 && value < rowCount), `no intermediate checkpoint was visible: ${[...seen].join(",")}`);
  batches.stop();
});

test("normalization and CSV keep confirmed precision across a generation switch and rollback", async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-switch-"));
  const app = await createApp({ dataRoot });
  t.after(async () => { await app.close(); rmSync(dataRoot, { recursive: true, force: true }); });
  const manager = new GenerationManager(dataRoot);
  const original = manager.currentGeneration()!;
  const normalize = async (query: string) => {
    const response = await app.inject({ method: "POST", url: "/v1/normalize", payload: { query } });
    assert.equal(response.statusCode, 200);
    return response.json().result;
  };
  const town = "東京都新宿区西新宿";
  const input = town + "2-8-1";
  const conflict = await normalize(town + "9-8-7");
  assert.equal(conflict.address, town);
  assert.equal(conflict.match_level, "oaza_cho");
  assert.equal(conflict.latitude, undefined);
  assert.equal(conflict.point_level, "unmatched");
  const job = (await app.inject({ method: "POST", url: "/v1/batches", payload: {
    csv: "住所\r\n" + (town + "2丁目\r\n").repeat(200) + input + "\r\n", output_mode: "full"
  } })).json();
  const sourcePath = join(dataRoot, "updated.json");
  const data = JSON.parse(readFileSync(DEFAULT_FIXTURE, "utf8"));
  data.find((row: { id: string }) => row.id === "tokyo-shinjuku").latitude = 35.6;
  writeFileSync(sourcePath, JSON.stringify(data));
  const updated = manager.create({ sourcePath });
  const current = await normalize(input);
  assert.equal(current.generation_id, updated.id);
  assert.equal(current.latitude, 35.6);
  for (let i = 0; i < 100; i++) {
    const status = (await app.inject({ method: "GET", url: "/v1/batches/" + job.id })).json();
    if (status.status === "completed") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const result = await app.inject({ method: "GET", url: "/v1/batches/" + job.id + "/result" });
  assert.equal(result.statusCode, 200);
  const { headers, rows } = parseCsv(result.body);
  assert.equal(rows.length, 201);
  for (const row of rows) {
    assert.equal(row[headers.indexOf("jp_generation_id")], original.id);
    const partial = row[0] === input;
    assert.equal(row[headers.indexOf("jp_status")], partial ? "ambiguous" : "success");
    assert.equal(row[headers.indexOf("jp_latitude")], partial ? "" : "35.6895");
    assert.equal(row[headers.indexOf("jp_match_level")], "chome");
  }
  manager.rollback();
  assert.equal((await normalize(input)).latitude, 35.6895);
});

test("place names return only town points and unresolved names stay unassigned in CSV", async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), "jp-address-place-"));
  const app = await createApp({ dataRoot });
  t.after(async () => { await app.close(); rmSync(dataRoot, { recursive: true, force: true }); });
  const query = "連雀町繁栄会";
  const response = await app.inject({ method: "POST", url: "/v1/search", payload: { query, limit: 1 } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().query, query);
  const point = response.json().results[0];
  assert.equal(point?.address, "埼玉県川越市連雀町");
  assert.equal(point.inferred_from, "place_name");
  assert.equal(point.point_level, "oaza_cho");
  assert.equal(point.match_level, "oaza_cho");
  assert.equal(point.latitude, 35.919047);
  assert.equal(point.longitude, 139.482729);
  assert.notEqual(point.confidence, "high");
  const post = async (query: string) => (await app.inject({ method: "POST", url: "/v1/normalize", payload: { query } })).json().result;
  assert.equal((await post("川越市連雀町公民館")).latitude, point.latitude);
  assert.equal((await post("川越市連雀町")).inferred_from, undefined);
  assert.equal(await post("三の丸商店街"), null);
  assert.equal(await post("東京都川越市連雀町繁栄会"), null);
  const job = (await app.inject({ method: "POST", url: "/v1/batches", payload: {
    csv: "住所\r\n連雀町繁栄会\r\n三の丸商店街\r\n架空町公民館\r\n", output_mode: "standard"
  } })).json();
  for (let i = 0; i < 100; i++) {
    const status = (await app.inject({ method: "GET", url: "/v1/batches/" + job.id })).json();
    if (status.status === "completed") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const csv = await app.inject({ method: "GET", url: "/v1/batches/" + job.id + "/result" });
  assert.equal(csv.statusCode, 200);
  const { headers, rows } = parseCsv(csv.body);
  assert.equal(rows.length, 3);
  assert.equal(rows[0][0], query);
  assert.equal(rows[0][headers.indexOf("jp_status")], "ambiguous");
  assert.equal(rows[0][headers.indexOf("jp_point_level")], "unmatched");
  assert.equal(rows[0][headers.indexOf("jp_latitude")], "");
  for (const row of rows.slice(1)) {
    assert.equal(row[headers.indexOf("jp_match_level")], "unmatched");
    assert.equal(row[headers.indexOf("jp_longitude")], "");
  }
});

test("CSV dispositions are mutually exclusive in every output mode", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-rows-"));
  const manager = new GenerationManager(root);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const engine = createEngineForGeneration(generation);
  const batches = new BatchService(join(root, "batches"), manager, () => engine, id => manager.get(id));
  t.after(() => { batches.stop(); rmSync(root, { recursive: true, force: true }); });
  const split = batches.create({
    input: "県,市,町,丁目,番,号\r\n東京都,新宿区,西新宿,2,8,1\r\n東京都,新宿区,西新宿,2丁目,8,1\r\n",
    mapping: { prefecture:"県", city:"市", oaza_cho:"町", chome:"丁目", block:"番", house_number:"号" },
    generation, engine
  });
  await batches.process(split.id);
  const output = parseCsv(readFileSync(batches.resultPath(split.id), "utf8"));
  assert.deepEqual(output.rows.map(row => row[output.headers.indexOf("jp_normalized_address")]), Array(2).fill("東京都新宿区西新宿2丁目8-1"));
  for (const outputMode of ["simple", "standard", "full"] as const) {
    const input = "住所\r\n埼玉県川越市連雀町\r\n三の丸\r\n三の丸商店街\r\n存在しない住所\r\n";
    const job = batches.create({ input, outputMode, generation, engine });
    await batches.process(job.id);
    const done = batches.get(job.id)!;
    assert.deepEqual([done.succeeded_rows, done.ambiguous_rows, done.unmatched_rows, done.error_rows], [1,2,1,0]);
    const {headers, rows} = parseCsv(readFileSync(batches.resultPath(job.id), "utf8"));
    assert.deepEqual(rows.map(row => row[headers.indexOf("jp_status")]), ["success","ambiguous","ambiguous","unmatched"]);
    for (const row of rows.slice(1)) assert.equal(row[headers.indexOf("jp_latitude")], "");
  }
});

test("CSV coordinate pairs report nearest points, bad coordinates and misses separately", async t => {
  const root = mkdtempSync(join(tmpdir(), "jp-address-reverse-"));
  const manager = new GenerationManager(root);
  const generation = manager.ensureFixture(DEFAULT_FIXTURE);
  const engine = createEngineForGeneration(generation);
  const service = new BatchService(join(root, "batches"), manager, () => engine, id => manager.get(id));
  t.after(() => { service.stop(); rmSync(root, {recursive:true, force:true}); });
  const input = "id,経度,緯度\r\n1,139.482729,35.919047\r\n2,139.482729,35.919147\r\n3,0,0\r\n4,139,\r\n5,35,139\r\n";
  const job = service.create({ input, generation, engine });
  await service.process(job.id);
  const done = service.get(job.id)!;
  assert.deepEqual([done.succeeded_rows,done.ambiguous_rows,done.unmatched_rows,done.error_rows],[2,0,1,2]);
  const {headers, rows} = parseCsv(readFileSync(service.resultPath(job.id),"utf8"));
  assert.equal(rows[0][headers.indexOf("jp_nearest_address")],"埼玉県川越市連雀町");
  assert.equal(rows[0][headers.indexOf("jp_distance_m")],"0");
  assert.ok(Math.abs(Number(rows[1][headers.indexOf("jp_distance_m")]) - 11.12) < 0.01);
  assert.deepEqual(rows.map(row => row.at(-1)),["success","success","unmatched","error","error"]);
});
