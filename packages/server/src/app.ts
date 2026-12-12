import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type { AddressSearchEngine } from "@jp-address/core";
import { assertSearchRequest, ContractError, NORMALIZER_VERSION, type BatchColumnMapping, type BatchRequest, type SearchRequest, type NormalizeRequest, type ReverseRequest } from "@jp-address/contracts";
import { DEFAULT_DATA_ROOT, DEFAULT_FIXTURE, GenerationManager, type GenerationRef, createEngineForGeneration, reverseGeocode } from "@jp-address/indexer";
import { enrich, findCandidates } from "./normalize.js";
import { addressLookup, BatchService, type DetailSource } from "./batch.js";

export interface AppOptions {
  dataRoot?: string;
  fixturePath?: string;
  host?: string;
  readToken?: string;
  adminToken?: string;
  corsOrigins?: string[];
  batchRoot?: string;
  details?: DetailSource;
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
  let cached: { id: string; engine: AddressSearchEngine } | undefined;
  const generation = (id: string): GenerationRef => manager.get(id);
  const engineFor = (id: string): AddressSearchEngine => {
    if (cached?.id === id) return cached.engine;
    const created = createEngineForGeneration(manager.get(id));
    // A running batch keeps its own reference until its last row.
    cached = { id, engine: created };
    return created;
  };
  const batches = new BatchService(options.batchRoot ?? join(manager.dataRoot, "batches"), manager, engineFor, generation, options.details);
  // Refuse to start against an index built by a different normalizer or with
  // missing/corrupt generation files; callers then see a clear startup/503
  // failure instead of silently mixing index generations.
  engineFor(initial.id);
  const managed = Boolean(process.env.IAP_AUDIENCE || process.env.API_AUDIENCE);
  const app = Fastify({ logger: false, bodyLimit: (managed ? 6 : 100) * 1024 * 1024, requestIdHeader: "x-request-id" });
  // The local WebUI runs on a separate Vite port, so loopback origins are
  // allowed on any port. Reflecting every origin would let any web page the
  // user visits read local data and start a refresh; LAN binding remains
  // allowlist-only.
  if (loopback(host)) await app.register(cors, { origin: [LOOPBACK_ORIGIN, ...origins] });
  else await app.register(cors, { origin: origins });
  await app.register(multipart, { limits: { fileSize: (managed ? 5 : 100) * 1024 * 1024, files: 1 } });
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

  app.post("/v1/normalize", async (request, reply) => {
    try {
      assertSearchRequest(request.body);
      const body = request.body as NormalizeRequest;
      const { query, limit = 20 } = body;
      const { kind } = body;
      if (kind !== undefined && kind !== "place" && kind !== "railway")
        throw new ContractError("kind must be place or railway");
      const ref = manager.currentGeneration() ?? initial;
      const detail = options.details?.(ref.id);
      if (kind) {
        const scoped = kind === "place" ? detail?.places?.(query, limit) : detail?.rail?.(query, limit, false, true, true);
        if (!scoped) return reply.code(503).send({error: kind + " unavailable"});
        const results = scoped.results.map(hit => enrich(hit, detail));
        const first = results[0];
        return { results, candidate_count: scoped.candidate_count, query, generation_id: ref.id, route: false, result: first?.confidence === "high" && first.railway?.type !== "line" ? first : null };
      }
      const engine = engineFor(ref.id);
      const lookup = (q: string, auto = false) => addressLookup(engine, detail, q, auto ? 1 : 100, auto, ref.id, ref.manifest.dataset_version);
      const found = await findCandidates(query, limit, detail, lookup);
      const response = { query, generation_id: ref.id, ...found };
      const first = found.results[0];
      let result = null;
      if (!found.route && first) {
        if (first.place || first.railway) {
          // A coordinate from an ambiguous feature is for the candidate list only.
          if (first.confidence === "high") result = first;
        } else {
          // Preserve stricter normalization rules for suffixes, parcels and census points.
          const normalized = (await lookup(query, true)).results[0];
          if (normalized && normalized.id === first.id &&
              (first.confidence === "high" || normalized.confidence !== "high")) result = normalized;
        }
      }
      return { ...response, result };
    } catch (error) { errorResponse(reply, error); }
  });

  app.post("/v1/search", async (request, reply) => {
    try {
      assertSearchRequest(request.body);
      const body = request.body as SearchRequest;
      const current = manager.currentGeneration() ?? initial;
      return await addressLookup(engineFor(current.id),options.details?.(current.id),body.query,body.limit??20,false,current.id,current.manifest.dataset_version, true);
    } catch (error) { errorResponse(reply, error); }
  });

  app.post<{ Body: ReverseRequest }>("/v1/reverse", async (request, reply) => {
    try {
      const current = manager.currentGeneration();
      if (!current) throw new Error("no current dataset generation");
      engineFor(current.id);
      const base = reverseGeocode(current, request.body);
      return options.details ? await options.details(current.id).reverse(base,request.body.limit) : base;
    } catch (error) { errorResponse(reply, error); }
  });

  app.get("/v1/dataset", async (_request, reply) => {
    try {
      const state = manager.status();
      return options.details ? {...state, coverage:options.details(state.generation_id).counts, refresh_available:false} : state;
    } catch (error) { errorResponse(reply, error); }
  });

  app.post("/v1/dataset/refresh", async (request, reply) => {
    if (!loopback(host) && !requireToken(request, reply, adminToken)) return;
    const current = manager.currentGeneration()?.manifest;
    const sourcePath = process.env.JP_ADDRESS_REFRESH_SOURCE ?? current?.source_path ?? options.fixturePath ?? DEFAULT_FIXTURE;
    let release: (() => void);
    try { release = manager.acquireRefreshLock(); }
    catch (error) { return reply.code(409).send({ error: error instanceof Error ? error.message : String(error) }); }
    const jobId = randomUUID();
    refreshJobs.set(jobId, { status: "running", phase: "loading", progress: 0 });
    void Promise.resolve().then(() => manager.create({
      sourcePath: resolve(sourcePath),
      sourceLabel: current?.source_path === sourcePath ? current.source
        : sourcePath.includes("japanese-addresses-v2") ? "japanese-addresses-v2"
        : resolve(sourcePath) === resolve(options.fixturePath ?? DEFAULT_FIXTURE) ? "fixture" : "local",
      upstreamCommit: process.env.JP_ADDRESS_UPSTREAM_COMMIT,
      onProgress: (progress) => { refreshJobs.set(jobId, { status: "running", phase: progress.phase, progress: progress.progress }); }
    })).then((result) => { cached = undefined; refreshJobs.set(jobId, { status: "completed", phase: "completed", progress: 1, generation_id: result.id }); }).catch((error) => { refreshJobs.set(jobId, { status: "failed", error: error instanceof Error ? error.message : String(error) }); }).finally(release);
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
      let review=false;
      if (request.isMultipart()) {
        for await (const part of (request as unknown as { parts: () => AsyncIterable<any> }).parts()) {
          if (part.type === "file") {
            uploadedPath = join(batches.root, `.upload-${randomUUID()}.csv`);
            await pipeline(part.file, createWriteStream(uploadedPath, { flags: "wx" }));
            if (part.file.truncated) throw new ContractError(managed ? "CSVは5 MBまでです" : "CSV exceeds the 100 MB limit");
            inputPath = uploadedPath;
          } else if (part.fieldname === "encoding") encoding = part.value === "auto" ? undefined : part.value;
          else if(part.fieldname==="review")review=part.value==="true";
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
      const job = batches.create({ review, input, inputPath, encoding, mapping, outputMode, delimiter, generation: current, engine: engineFor(current.id) });
      if (uploadedPath) rmSync(uploadedPath, { force: true });
      uploadedPath = undefined;
      if (managed) {
        // Keep the request active while the instance has CPU allocated.
        await batches.process(job.id);
        return reply.code(200).send(batches.get(job.id));
      }
      return reply.code(202).send(job);
    } catch (error) { if (uploadedPath) rmSync(uploadedPath, { force: true }); errorResponse(reply, error); }
  });

  app.get<{ Params: { id: string } }>("/v1/batches/:id", async (request, reply) => {
    const job = batches.get(request.params.id);
    return job ? job : reply.code(404).send({ error: "batch not found" });
  });

  app.get<{ Params: { id: string } }>("/v1/batches/:id/result", async (request, reply) => {
    try { return reply.type("text/csv; charset=utf-8").send(createReadStream(batches.resultPath(request.params.id))); }
    catch (error) { errorResponse(reply, error); }
  });

  app.addHook("onClose", async () => { batches.stop(); });
  batches.resumePending();
  return app;
}

const refreshJobs = new Map<string, { status: "running" | "completed" | "failed"; phase?: string; progress?: number; generation_id?: string; error?: string }>();
