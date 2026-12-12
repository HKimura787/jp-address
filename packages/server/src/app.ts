import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createWriteStream, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type { AddressSearchEngine } from "@jp-address/core";
import { assertSearchRequest, ContractError, NORMALIZER_VERSION, type BatchColumnMapping, type BatchRequest, type SearchRequest } from "@jp-address/contracts";
import { DEFAULT_DATA_ROOT, DEFAULT_FIXTURE, GenerationManager, type GenerationRef, createEngineForGeneration } from "@jp-address/indexer";
import { BatchService } from "./batch.js";

export interface AppOptions {
  dataRoot?: string;
  fixturePath?: string;
  host?: string;
  readToken?: string;
  adminToken?: string;
  corsOrigins?: string[];
  batchRoot?: string;
}

function loopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function tokenFrom(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : typeof request.headers["x-jp-address-token"] === "string" ? request.headers["x-jp-address-token"] : undefined;
}

/** Constant-time token comparison; hashing first hides the length as well. */
export function tokenMatches(presented: string | undefined, expected: string | undefined): boolean {
  if (!presented || !expected) return false;
  const digest = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(presented), digest(expected));
}

/** Browser origins served from this machine (any port), e.g. the Vite dev UI. */
const LOOPBACK_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/u;

function requireToken(request: FastifyRequest, reply: FastifyReply, expected: string | undefined): boolean {
  if (!tokenMatches(tokenFrom(request), expected)) { void reply.code(401).send({ error: "unauthorized" }); return false; }
  return true;
}

function errorResponse(reply: FastifyReply, error: unknown): void {
  if (error instanceof ContractError) { void reply.code(error.statusCode).send({ error: error.message }); return; }
  const message = error instanceof Error ? error.message : String(error);
  const reportedStatus = error && typeof error === "object" && "statusCode" in error && typeof (error as { statusCode?: unknown }).statusCode === "number" ? Number((error as { statusCode: number }).statusCode) : undefined;
  const status = reportedStatus && reportedStatus >= 400 && reportedStatus <= 599
    ? reportedStatus === 400 ? 422 : reportedStatus
    : /generation|SQLite|normalizer version/i.test(message) ? 503 : 422;
  // Server-side failures can carry local paths and internals. Clients get a
  // stable generic message; the detail goes to the request log.
  if (status >= 500) {
    reply.log.error({ err: error }, "request failed");
    void reply.code(status).send({ error: status === 503 ? "dataset is unavailable" : "internal server error" });
    return;
  }
  void reply.code(status).send({ error: message });
}

export async function createApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const host = options.host ?? process.env.JP_ADDRESS_HOST ?? "127.0.0.1";
  const readToken = options.readToken ?? process.env.JP_ADDRESS_READ_TOKEN;
  const adminToken = options.adminToken ?? process.env.JP_ADDRESS_ADMIN_TOKEN;
  const origins = options.corsOrigins ?? (process.env.JP_ADDRESS_CORS_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  if (!loopback(host) && (!readToken || !adminToken || origins.length === 0)) throw new Error("LAN binding requires read/admin tokens and CORS allowlist");
  const manager = new GenerationManager(resolve(options.dataRoot ?? process.env.JP_ADDRESS_DATA_ROOT ?? DEFAULT_DATA_ROOT));
  const initial = manager.ensureFixture(resolve(options.fixturePath ?? process.env.JP_ADDRESS_FIXTURE ?? DEFAULT_FIXTURE));
  const engineCache = new Map<string, AddressSearchEngine>();
  const generation = (id: string): GenerationRef => manager.get(id);
  const engineFor = (id: string): AddressSearchEngine => {
    const cached = engineCache.get(id);
    if (cached) return cached;
    const created = createEngineForGeneration(manager.get(id));
    engineCache.set(id, created);
    return created;
  };
  const batches = new BatchService(options.batchRoot ?? join(manager.dataRoot, "batches"), manager, engineFor, generation);
  // Refuse to start against an index built by a different normalizer or with
  // missing/corrupt generation files; callers then see a clear startup/503
  // failure instead of silently mixing index generations.
  engineFor(initial.id);
  const app = Fastify({ logger: false, bodyLimit: 100 * 1024 * 1024, requestIdHeader: "x-request-id" });
  // The local WebUI runs on a separate Vite port, so loopback origins are
  // allowed on any port. Reflecting every origin would let any web page the
  // user visits read local data and start a refresh; LAN binding remains
  // allowlist-only.
  if (loopback(host)) await app.register(cors, { origin: [LOOPBACK_ORIGIN, ...origins] });
  else await app.register(cors, { origin: origins });
  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024, files: 1 } });
  app.addHook("onRequest", async (request, reply) => {
    if (loopback(host)) return;
    // Refresh is protected by the separate admin token in its route handler.
    if (request.method === "POST" && request.url.startsWith("/v1/dataset/refresh")) return;
    // The admin token is an elevated read token as well, which lets the WebUI
    // poll a refresh job without requiring users to paste two credentials.
    const presented = tokenFrom(request);
    if (!tokenMatches(presented, readToken) && !tokenMatches(presented, adminToken)) {
      void reply.code(401).send({ error: "unauthorized" });
      return reply;
    }
  });
  app.setErrorHandler((error, _request, reply) => errorResponse(reply, error));

  app.get("/v1/health", async (_request, reply) => {
    try {
      // "ok" means the current generation exists and its index is loaded and
      // searchable, not merely that the process answers.
      const current = manager.currentGeneration();
      if (!current) throw new Error("no current dataset generation");
      engineFor(current.id);
      return { status: "ok", service: "jp-address", generation_id: current.id, sqlite: "ok", normalizer_version: NORMALIZER_VERSION, checked_at: new Date().toISOString() };
    } catch (error) {
      reply.log.error({ err: error }, "health check failed");
      return reply.code(503).send({ status: "degraded", service: "jp-address", sqlite: "unavailable", normalizer_version: NORMALIZER_VERSION, checked_at: new Date().toISOString(), error: "dataset is unavailable" });
    }
  });

  app.post("/v1/search", async (request, reply) => {
    try {
      assertSearchRequest(request.body);
      const body = request.body as SearchRequest;
      const current = manager.currentGeneration() ?? initial;
      return engineFor(current.id).search(body.query, { limit: body.limit, generationId: current.id, datasetVersion: current.manifest.dataset_version });
    } catch (error) { errorResponse(reply, error); }
  });

  app.post("/v1/normalize", async (request, reply) => {
    try {
      assertSearchRequest(request.body);
      const body = request.body as SearchRequest;
      const current = manager.currentGeneration() ?? initial;
      return { query: body.query, result: engineFor(current.id).normalize(body.query, { generationId: current.id, datasetVersion: current.manifest.dataset_version }) };
    } catch (error) { errorResponse(reply, error); }
  });

  app.get("/v1/dataset", async (_request, reply) => {
    try { return manager.status(); } catch (error) { errorResponse(reply, error); }
  });

  app.post("/v1/dataset/refresh", async (request, reply) => {
    if (!loopback(host) && !requireToken(request, reply, adminToken)) return;
    const sourcePath = process.env.JP_ADDRESS_REFRESH_SOURCE ?? manager.currentGeneration()?.manifest.source_path ?? options.fixturePath ?? DEFAULT_FIXTURE;
    let release: (() => void);
    try { release = manager.acquireRefreshLock(); }
    catch (error) { return reply.code(409).send({ error: error instanceof Error ? error.message : String(error) }); }
    const jobId = randomUUID();
    refreshJobs.set(jobId, { status: "running", phase: "loading", progress: 0 });
    void Promise.resolve().then(() => manager.create({
      sourcePath: resolve(sourcePath),
      sourceLabel: sourcePath.includes("japanese-addresses-v2") ? "japanese-addresses-v2" : "fixture",
      upstreamCommit: process.env.JP_ADDRESS_UPSTREAM_COMMIT,
      onProgress: (progress) => { refreshJobs.set(jobId, { status: "running", phase: progress.phase, progress: progress.progress }); }
    })).then((result) => { engineCache.delete(result.id); refreshJobs.set(jobId, { status: "completed", phase: "completed", progress: 1, generation_id: result.id }); }).catch((error) => { refreshJobs.set(jobId, { status: "failed", error: error instanceof Error ? error.message : String(error) }); }).finally(release);
    return reply.code(202).send({ job_id: jobId, status: "running" });
  });

  app.get<{ Params: { id: string } }>("/v1/dataset/refresh/:id", async (request, reply) => {
    const status = refreshJobs.get(request.params.id);
    return status ? { job_id: request.params.id, ...status } : reply.code(404).send({ error: "refresh job not found" });
  });

  app.post("/v1/batches", async (request, reply) => {
    let uploadedPath: string | undefined;
    try {
      let input: Buffer | string | undefined;
      let inputPath: string | undefined;
      let encoding: BatchRequest["encoding"];
      let mapping: BatchColumnMapping | undefined;
      let outputMode: BatchRequest["output_mode"];
      let delimiter: string | undefined;
      if (request.isMultipart()) {
        for await (const part of (request as unknown as { parts: () => AsyncIterable<any> }).parts()) {
          if (part.type === "file") {
            uploadedPath = join(batches.root, `.upload-${randomUUID()}.csv`);
            await pipeline(part.file, createWriteStream(uploadedPath, { flags: "wx" }));
            if (part.file.truncated) throw new ContractError("CSV exceeds the 100 MB limit");
            inputPath = uploadedPath;
          } else if (part.fieldname === "encoding") encoding = part.value === "auto" ? undefined : part.value;
          else if (part.fieldname === "output_mode") outputMode = part.value;
          else if (part.fieldname === "delimiter") delimiter = part.value;
          else if (part.fieldname === "column_mapping") mapping = JSON.parse(part.value);
        }
        if (!inputPath) throw new ContractError("CSV file is required");
      } else {
        const body = request.body as BatchRequest | undefined;
        if (!body || typeof body.csv !== "string") throw new ContractError("csv must be a string or multipart file");
        input = body.csv; encoding = body.encoding; mapping = body.column_mapping; outputMode = body.output_mode; delimiter = body.delimiter;
      }
      const current = manager.currentGeneration() ?? initial;
      const job = batches.create({ input, inputPath, encoding, mapping, outputMode, delimiter, generation: current, engine: engineFor(current.id) });
      if (uploadedPath) rmSync(uploadedPath, { force: true });
      uploadedPath = undefined;
      return reply.code(202).send(job);
    } catch (error) { if (uploadedPath) rmSync(uploadedPath, { force: true }); errorResponse(reply, error); }
  });

  app.get<{ Params: { id: string } }>("/v1/batches/:id", async (request, reply) => {
    const job = batches.get(request.params.id);
    return job ? job : reply.code(404).send({ error: "batch not found" });
  });

  app.get<{ Params: { id: string } }>("/v1/batches/:id/result", async (request, reply) => {
    try { return reply.type("text/csv; charset=utf-8").send(readFileSync(batches.resultPath(request.params.id))); }
    catch (error) { errorResponse(reply, error); }
  });

  app.addHook("onClose", async () => { batches.stop(); });
  batches.resumePending();
  return app;
}

const refreshJobs = new Map<string, { status: "running" | "completed" | "failed"; phase?: string; progress?: number; generation_id?: string; error?: string }>();
