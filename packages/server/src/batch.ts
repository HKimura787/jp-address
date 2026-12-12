import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import iconv from "iconv-lite";
import { join, resolve } from "node:path";
import type { AddressComponents, BatchColumnMapping, BatchJob, BatchOutputMode, BatchStatus, SearchResult } from "@jp-address/contracts";
import { AddressSearchEngine } from "@jp-address/core";
import type { GenerationManager, GenerationRef } from "@jp-address/indexer";
import { alignCsvRow, escapeCsv, iterateCsvRows, neutralizeFormula, scanCsvFile, type CsvEncoding } from "./csv.js";

const RETENTION_MS = 24 * 60 * 60 * 1000;
/** Rows written per result append + checkpoint. */
const CHECKPOINT_ROWS = 200;
/** Upper bound between checkpoints when individual searches are slow. */
const CHECKPOINT_INTERVAL_MS = 250;
const BATCH_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// Only use an explicitly address-like header by default. Concatenating every
// column can mix identifiers, notes, or a second address into the query and
// change the result. If no clear header exists, the first column is the
// deterministic, least-surprising fallback.
const DEFAULT_ADDRESS_HEADERS = [
  "住所",
  "住所文字列",
  "検索住所",
  "所在地",
  "address",
  "address_line",
  "address line",
  "addressline",
  "address_text",
  "address text",
  "addresstext",
  "full_address",
  "full address",
  "fulladdress",
  "query"
] as const;

export interface BatchCreateOptions {
  input?: Buffer | string;
  inputPath?: string;
  encoding?: "utf-8" | "utf-8-bom" | "cp932";
  mapping?: BatchColumnMapping;
  outputMode?: BatchOutputMode;
  delimiter?: string;
  generation: GenerationRef;
  engine: AddressSearchEngine;
}

function atomicJson(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  try { renameSync(temporary, path); }
  catch { rmSync(path, { force: true }); renameSync(temporary, path); }
}

/** Rewrite a result CSV so it holds the header and its first keepRows rows. */
function truncateResult(resultPath: string, keepRows: number): void {
  const temporary = `${resultPath}.${process.pid}.${randomUUID()}.tmp`;
  let written = -1;
  let chunk: string[] = [];
  writeFileSync(temporary, "", "utf8");
  for (const row of iterateCsvRows(resultPath, "utf-8", ",")) {
    if (written >= keepRows) break;
    chunk.push(`${row.map(escapeCsv).join(",")}\r\n`);
    written += 1;
    if (chunk.length >= 1000) { writeFileSync(temporary, chunk.join(""), { encoding: "utf8", flag: "a" }); chunk = []; }
  }
  if (chunk.length) writeFileSync(temporary, chunk.join(""), { encoding: "utf8", flag: "a" });
  rmSync(resultPath, { force: true });
  renameSync(temporary, resultPath);
}

function readJob(path: string): BatchJob { return JSON.parse(readFileSync(path, "utf8")) as BatchJob; }

function isSafeBatchId(id: string): boolean {
  return BATCH_ID_PATTERN.test(id);
}

function normalizedHeader(value: string): string {
  return value.replace(/^\uFEFF/u, "").trim().toLocaleLowerCase("en-US");
}

function defaultAddressColumn(headers: string[]): number {
  const normalizedHeaders = headers.map(normalizedHeader);
  for (const name of DEFAULT_ADDRESS_HEADERS) {
    const index = normalizedHeaders.indexOf(normalizedHeader(name));
    if (index >= 0) return index;
  }
  return 0;
}

function composeAddress(row: string[], headers: string[], mapping?: BatchColumnMapping): string {
  if (!mapping) return (row[defaultAddressColumn(headers)] ?? "").trim();
  if (mapping.address) return row[headers.indexOf(mapping.address)] ?? "";
  const fields: Array<keyof BatchColumnMapping> = ["prefecture", "county", "city", "ward", "oaza_cho", "chome", "koaza", "block", "house_number", "parcel_number"];
  return fields.map((field) => {
    const header = mapping[field];
    return header ? row[headers.indexOf(header)] ?? "" : "";
  }).filter(Boolean).join(" ");
}

function validateMapping(headers: string[], mapping?: BatchColumnMapping): void {
  if (!mapping) return;
  for (const [field, header] of Object.entries(mapping)) {
    if (header !== undefined && header !== "" && !headers.includes(header)) {
      throw new Error(`column mapping for ${field} references a missing CSV header: ${header}`);
    }
  }
}

function outputColumns(mode: BatchOutputMode): string[] {
  if (mode === "simple") return ["jp_normalized_address", "jp_latitude", "jp_longitude", "jp_match_level", "jp_confidence"];
  const componentColumns = ["jp_prefecture", "jp_county", "jp_city", "jp_ward", "jp_oaza_cho", "jp_chome", "jp_koaza", "jp_block", "jp_house_number", "jp_parcel_number"];
  if (mode === "standard") return ["jp_normalized_address", ...componentColumns, "jp_latitude", "jp_longitude", "jp_match_level", "jp_point_level", "jp_match_kind", "jp_match_score", "jp_score_gap", "jp_confidence"];
  return ["jp_normalized_address", ...componentColumns, "jp_latitude", "jp_longitude", "jp_match_level", "jp_point_level", "jp_match_kind", "jp_match_type", "jp_match_score", "jp_second_score", "jp_score_gap", "jp_confidence", "jp_candidate_count", "jp_score_version", "jp_matched_terms", "jp_generation_id", "jp_dataset_version", "jp_machiaza_id"];
}

function resultValues(result: SearchResult | null, mode: BatchOutputMode): unknown[] {
  const components = result?.components ?? {};
  const base = [result?.normalized_address ?? "", result?.latitude ?? "", result?.longitude ?? "", result?.match_level ?? "unmatched", result?.confidence ?? "low"];
  if (mode === "simple") return base;
  const componentValues = [components.prefecture, components.county, components.city, components.ward, components.oaza_cho, components.chome, components.koaza, components.block, components.house_number, components.parcel_number];
  if (mode === "standard") return [result?.normalized_address ?? "", ...componentValues, result?.latitude ?? "", result?.longitude ?? "", result?.match_level ?? "unmatched", result?.point_level ?? "unmatched", result?.match_kind ?? "administrative", result?.match_score ?? 0, result?.score_gap ?? 0, result?.confidence ?? "low"];
  return [result?.normalized_address ?? "", ...componentValues, result?.latitude ?? "", result?.longitude ?? "", result?.match_level ?? "unmatched", result?.point_level ?? "unmatched", result?.match_kind ?? "administrative", result?.match_type ?? "generic_partial", result?.match_score ?? 0, result?.second_score ?? 0, result?.score_gap ?? 0, result?.confidence ?? "low", result?.candidate_count ?? 0, result?.score_version ?? "", result ? JSON.stringify(result.matched_terms) : "", result?.generation_id ?? "", result?.dataset_version ?? "", result?.machiaza_id ?? ""];
}

export class BatchService {
  readonly root: string;
  readonly manager: GenerationManager;
  private readonly engines: (id: string) => AddressSearchEngine;
  private readonly generations: (id: string) => GenerationRef;
  private running = new Set<string>();
  private stopped = false;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(root: string, manager: GenerationManager, engines: (id: string) => AddressSearchEngine, generations: (id: string) => GenerationRef) {
    this.root = resolve(root);
    this.manager = manager;
    this.engines = engines;
    this.generations = generations;
    mkdirSync(this.root, { recursive: true });
    this.cleanupExpired();
    this.cleanupTimer = setInterval(() => this.cleanupExpired(), 60 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  /** Stop background work; unfinished jobs stay resumable on the next start. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.cleanupTimer);
  }

  create(options: BatchCreateOptions): BatchJob {
    const id = randomUUID();
    const path = join(this.root, id);
    const inputPath = join(path, "input.csv");
    try {
      mkdirSync(path, { recursive: true });
      if (options.inputPath) {
        if (!existsSync(options.inputPath)) throw new Error("CSV input file not found");
        if (statSync(options.inputPath).size > 100 * 1024 * 1024) throw new Error("CSV exceeds the 100 MB limit");
        copyFileSync(options.inputPath, inputPath);
      } else if (options.input !== undefined) {
        if (Buffer.isBuffer(options.input)) {
          if (options.input.length > 100 * 1024 * 1024) throw new Error("CSV exceeds the 100 MB limit");
          writeFileSync(inputPath, options.input);
        } else if (options.encoding === "cp932") writeFileSync(inputPath, iconv.encode(options.input, "cp932"));
        else writeFileSync(inputPath, options.input, "utf8");
      } else throw new Error("CSV input is required");
      if (statSync(inputPath).size > 100 * 1024 * 1024) throw new Error("CSV exceeds the 100 MB limit");
      const delimiter = options.delimiter ?? ",";
      const scan = scanCsvFile(inputPath, options.encoding, delimiter);
      if (scan.row_count > 100000) throw new Error("CSV exceeds the 100,000 row limit");
      validateMapping(scan.headers, options.mapping);
      const job: BatchJob = { id, status: "queued", created_at: new Date().toISOString(), generation_id: options.generation.id, output_mode: options.outputMode ?? "standard", encoding: scan.encoding, delimiter, column_mapping: options.mapping, total_rows: scan.row_count, processed_rows: 0, succeeded_rows: 0, ambiguous_rows: 0, unmatched_rows: 0, error_rows: 0 };
      atomicJson(join(path, "job.json"), job);
      // Scheduling keeps POST latency bounded and makes the operation resumable.
      setImmediate(() => { void this.process(id); });
      return job;
    } catch (error) {
      rmSync(path, { recursive: true, force: true });
      throw error;
    }
  }

  get(id: string): BatchJob | undefined {
    if (!isSafeBatchId(id)) return undefined;
    const path = join(this.root, id, "job.json");
    return existsSync(path) ? readJob(path) : undefined;
  }

  resultPath(id: string): string {
    if (!isSafeBatchId(id)) throw new Error("invalid batch id");
    const path = join(this.root, id, "result.csv");
    if (!existsSync(path)) throw new Error("batch result is not ready");
    return path;
  }

  async process(id: string): Promise<void> {
    if (!isSafeBatchId(id)) return;
    if (this.running.has(id)) return;
    const path = join(this.root, id);
    const jobPath = join(path, "job.json");
    if (!existsSync(jobPath)) return;
    this.running.add(id);
    let job = readJob(jobPath);
    if (job.status === "completed" || job.status === "failed") { this.running.delete(id); return; }
    try {
      const inputPath = join(path, "input.csv");
      const requestedEncoding = job.encoding === "auto" ? undefined : job.encoding as CsvEncoding;
      const delimiter = job.delimiter ?? ",";
      const scan = scanCsvFile(inputPath, requestedEncoding, delimiter);
      if (scan.row_count !== job.total_rows) throw new Error("CSV row count changed while resuming");
      const engine = this.engines(job.generation_id);
      job = { ...job, status: "running", started_at: job.started_at ?? new Date().toISOString() };
      atomicJson(jobPath, job);
      const resultPath = join(path, "result.csv");
      const columns = outputColumns(job.output_mode);
      const expectedHeaders = [...scan.headers, ...columns];
      if (existsSync(resultPath)) {
        // The result is always written comma-separated, whatever delimiter
        // the input uses.
        const persisted = scanCsvFile(resultPath, "utf-8", ",");
        if (persisted.headers.join("\u0000") !== expectedHeaders.join("\u0000")) throw new Error("batch result header changed while resuming");
        // Result rows are appended before their checkpoint. If the process
        // stopped in that window the extra rows are dropped and reprocessed,
        // so the row counters in the checkpoint stay exact.
        if (persisted.row_count < job.processed_rows) throw new Error("batch result is behind its checkpoint; cannot resume safely");
        if (persisted.row_count > job.total_rows) throw new Error("batch result has more rows than the input");
        if (persisted.row_count !== job.processed_rows) truncateResult(resultPath, job.processed_rows);
      }
      if (job.processed_rows === 0) writeFileSync(resultPath, `${expectedHeaders.map(escapeCsv).join(",")}\r\n`, "utf8");
      else if (!existsSync(resultPath)) throw new Error("batch result is missing; cannot resume safely");
      let physicalIndex = -1;
      let pending: string[] = [];
      let lastFlush = Date.now();
      // The result rows are appended first and the checkpoint second, in one
      // step per group of rows. A row is therefore never counted without
      // being in the result, and a crash in between is repaired on resume by
      // truncating the result back to the checkpoint.
      const flush = (): void => {
        if (pending.length === 0) return;
        writeFileSync(resultPath, pending.join(""), { encoding: "utf8", flag: "a" });
        pending = [];
        atomicJson(jobPath, job);
        lastFlush = Date.now();
      };
      for (const rawRow of iterateCsvRows(inputPath, scan.encoding, delimiter)) {
        physicalIndex += 1;
        // physicalIndex 0 is the header. processed_rows counts data rows, so
        // a persisted value of 1 means the first data row is already in the
        // result and must be skipped; resume at physicalIndex 2.
        if (physicalIndex <= job.processed_rows) continue;
        const row = alignCsvRow(rawRow, scan.headers);
        const address = composeAddress(row, scan.headers, job.column_mapping);
        let result: SearchResult | null = null;
        let failed = false;
        try { result = engine.normalize(address, { generationId: job.generation_id, datasetVersion: job.generation_id }); } catch { failed = true; }
        // Each row is counted in exactly one of error / succeeded / unmatched.
        if (failed) job.error_rows += 1;
        else if (result) {
          job.succeeded_rows += 1;
          if (result.confidence !== "high") job.ambiguous_rows += 1;
        } else job.unmatched_rows += 1;
        pending.push(`${[...row, ...resultValues(result, job.output_mode)].map((value) => escapeCsv(neutralizeFormula(value))).join(",")}\r\n`);
        job.processed_rows = physicalIndex;
        if (pending.length >= CHECKPOINT_ROWS || Date.now() - lastFlush >= CHECKPOINT_INTERVAL_MS) {
          flush();
          // Hand the event loop back so searches and status polls are served
          // while a large batch is running.
          await new Promise<void>((resolveTick) => { setImmediate(resolveTick); });
          // Leave the job "running"; resumePending() continues it later.
          if (this.stopped) return;
        }
      }
      flush();
      if (physicalIndex !== job.total_rows) throw new Error("CSV row count changed while processing");
      job = { ...job, status: "completed", finished_at: new Date().toISOString() };
      atomicJson(jobPath, job);
    } catch (error) {
      job = { ...job, status: "failed", finished_at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) };
      // The job directory may already be gone (retention cleanup or shutdown).
      try { atomicJson(jobPath, job); } catch { /* nothing left to record */ }
    } finally {
      this.running.delete(id);
    }
  }

  resumePending(): void {
    for (const id of readdirSync(this.root)) {
      const job = this.get(id);
      if (job && (job.status === "queued" || job.status === "running")) setImmediate(() => { void this.process(id); });
    }
  }

  cleanupExpired(now = Date.now()): void {
    if (!existsSync(this.root)) return;
    for (const id of readdirSync(this.root)) {
      const path = join(this.root, id);
      if (!statSync(path).isDirectory()) continue;
      const job = this.get(id);
      if (!job || job.status === "running" || job.status === "queued") continue;
      const timestamp = Date.parse(job.finished_at ?? job.created_at);
      if (Number.isFinite(timestamp) && now - timestamp >= RETENTION_MS) rmSync(path, { recursive: true, force: true });
    }
  }
}
