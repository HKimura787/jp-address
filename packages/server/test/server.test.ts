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
  writeFileSync(join(resumedPath, "job.json"), `${JSON.stringify({ ...persisted, status: "running", processed_rows: 1, succeeded_rows: 1, ambiguous_rows: 0, unmatched_rows: 0, error_rows: 0 }, null, 2)}\n`, "utf8");

  await batches.process(resumed.id);
  const status = batches.get(resumed.id);
  assert.equal(status?.status, "completed");
  assert.equal(status?.processed_rows, 2);
  assert.equal(status?.succeeded_rows, 2);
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
  assert.equal(batches.get(resumed.id)?.succeeded_rows, 2);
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
  const input = "id;住所;memo\r\n1;広島県 高原町;=HYPERLINK(\"http://example.invalid\")\r\n2;壊れた行;-12.5\r\n3;存在しない住所;メモ\r\n";
  const job = batches.create({ input, delimiter: ";", outputMode: "simple", generation, engine: failing });
  await batches.process(job.id);
  const done = batches.get(job.id);
  assert.equal(done?.status, "completed");
  assert.deepEqual([done?.processed_rows, done?.succeeded_rows, done?.unmatched_rows, done?.error_rows], [3, 1, 1, 1]);
  const jobPath = join(batchRoot, job.id);
  const fullResult = readFileSync(join(jobPath, "result.csv"), "utf8");
  const parsed = parseCsv(fullResult);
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
  assert.equal(batches.get(job.id)?.succeeded_rows, rowCount);
  assert.equal(parseCsv(readFileSync(join(batchRoot, job.id, "result.csv"), "utf8")).rows.length, rowCount);
  // Other work ran while the batch was in progress and saw partial progress.
  assert.ok(ticks >= 2, `event loop was blocked (ticks=${ticks})`);
  assert.ok([...seen].some((value) => value > 0 && value < rowCount), `no intermediate checkpoint was visible: ${[...seen].join(",")}`);
  batches.stop();
});
