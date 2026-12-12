import { findCandidates,splitTown } from "./normalize.js";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import iconv from "iconv-lite";
import { join, resolve } from "node:path";
import type { AddressComponents, BatchColumnMapping, BatchJob, BatchOutputMode, BatchStatus, SearchResult, SearchResponse, ReverseResponse } from "@jp-address/contracts";
import { AddressSearchEngine, isPlaceName } from "@jp-address/core";
import { reverseGeocode, type GenerationManager, type GenerationRef } from "@jp-address/indexer";
import { alignCsvRow, escapeCsv, iterateCsvRows, neutralizeFormula, scanCsvFile, type CsvEncoding } from "./csv.js";

const managed = Boolean(process.env.IAP_AUDIENCE || process.env.API_AUDIENCE);
const RETENTION_MS = (managed ? 15 : 1440) * 60 * 1000;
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
  "検索キーワード","キーワード","keyword","keywords","検索語","名称",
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
  review?:boolean;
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
  const value = (field: keyof BatchColumnMapping) => {
    const header = mapping[field];
    return header ? (row[headers.indexOf(header)] ?? "").trim() : "";
  };
  const fields: Array<keyof BatchColumnMapping> = ["prefecture", "county", "city", "ward", "oaza_cho"];
  const chome = value("chome").replace(/^([0-9０-９一二三四五六七八九十百〇]+)$/u, "$1丁目");
  const block = value("block");
  const house = value("house_number");
  const separator = block && house && !/(?:番地?|-)$/u.test(block) ? "-" : "";
  return [...fields.map(value), chome, value("koaza"), block + separator + house, value("parcel_number")].join("");
}

function validateMapping(headers: string[], mapping?: BatchColumnMapping): void {
  if (!mapping) return;
  for (const [field, header] of Object.entries(mapping)) {
    if (header !== undefined && header !== "" && !headers.includes(header)) {
      throw new Error(`column mapping for ${field} references a missing CSV header: ${header}`);
    }
  }
}

type RowStatus = "success" | "ambiguous" | "unmatched" | "error";

function coordinateColumns(headers: string[], mapping?: BatchColumnMapping) {
  const names = headers.map(normalizedHeader);
  if (mapping || DEFAULT_ADDRESS_HEADERS.some(name => names.includes(name))) return;
  const lat = names.flatMap((n,i) => ["緯度","latitude","lat"].includes(n) ? [i] : []);
  const lon = names.flatMap((n,i) => ["経度","longitude","lng","lon"].includes(n) ? [i] : []);
  if (lat.length === 1 && lon.length === 1) return { lat: lat[0], lon: lon[0] };
  if (lat.length || lon.length) throw new Error("CSV requires one latitude and one longitude column");
}

const nearestColumns = ["jp_nearest_address", "jp_latitude", "jp_longitude", "jp_point_level", "jp_distance_m", "jp_generation_id"];

export interface DetailIndex {
  stations?:(query:string)=>SearchResult[];
  area?:(lon:number,lat:number)=>AddressComponents|undefined;
  refine?:(query:string,base:SearchResponse,limit:number,auto:boolean)=>SearchResponse;
  places?:(query:string,limit:number)=>SearchResponse;
  rail?:(query:string, limit:number, auto:boolean, explicit:boolean, geometry:boolean)=>SearchResponse;
  counts: Record<string, {rows:number; located:number}>;
  search(query:string,limit:number,auto:boolean,addressOnly?:boolean):Promise<SearchResponse|undefined>;
  reverse(base:ReverseResponse,limit?:number):Promise<ReverseResponse>;
}
export async function addressLookup(engine:AddressSearchEngine,detail:DetailIndex|undefined,query:string,limit:number,auto:boolean,id:string,version:string,addressOnly=false):Promise<SearchResponse> {
  const special=await detail?.search(query,limit,auto,addressOnly);
  if(special)return special;
  const options={generationId:id,datasetVersion:version,limit};
  const first=auto?engine.normalize(query,options):null;
  const base=auto?{query,normalized_query:query,results:first?[first]:[],candidate_count:first?.candidate_count??0,generation_id:id,dataset_version:version}:engine.search(query,options);
  return detail?.refine?.(query,base,limit,auto)??base;
}
export type DetailSource = (id:string) => DetailIndex;
async function nearestRow(ref: GenerationRef, row: string[], pair: {lat:number; lon:number}, details?:DetailIndex, choices?:unknown[][]): Promise<[RowStatus, unknown[]]> {
  const values = [row[pair.lat].trim(), row[pair.lon].trim()];
  const empty = ["", "", "", "unmatched", "", ref.id,...Array(16).fill("")];
  if (!values.every(value => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value))) return ["error", empty];
  const [latitude, longitude] = values.map(Number);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return ["error", empty];
  const limit=choices?5:1;
  const base = reverseGeocode(ref, { latitude, longitude, limit });
  const { results } = details ? await details.reverse(base,limit) : base;
  if (!results.length) return ["unmatched", empty];
  const rows=results.map(hit=>{
  const c=hit.components??{};
  return [hit.address, hit.latitude, hit.longitude, hit.point_level, hit.distance_m, ref.id, hit.address,
    Math.max(0,1-hit.distance_m/base.radius_m),hit.distance_m===0?"high":"low",
    c.prefecture,c.county,c.city,c.ward,c.oaza_cho,c.chome,c.koaza,c.block,c.house_number,c.parcel_number,...splitTown(c)];});
  choices?.push(...rows);
  if(results[1]?.distance_m===results[0].distance_m)return ["ambiguous",empty];
  return ["success",rows[0]];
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

  constructor(root: string, manager: GenerationManager, engines: (id: string) => AddressSearchEngine, generations: (id: string) => GenerationRef, private readonly details?: DetailSource) {
    this.root = resolve(root);
    this.manager = manager;
    this.engines = engines;
    this.generations = generations;
    mkdirSync(this.root, { recursive: true });
    this.cleanupExpired();
    this.cleanupTimer = setInterval(() => this.cleanupExpired(), managed ? 60000 : 3600000);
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
      if (managed && statSync(inputPath).size > 5 * 1024 * 1024) throw new Error("CSVは5 MBまでです");
      const scan = scanCsvFile(inputPath, options.encoding, delimiter);
      if (managed && scan.row_count > 1000)
        throw new Error("CSVは5 MB・1,000行までです");
      if (scan.row_count > 100000) throw new Error("CSV exceeds the 100,000 row limit");
      validateMapping(scan.headers, options.mapping);
      coordinateColumns(scan.headers, options.mapping);
      const job: BatchJob = { id, status: "queued", created_at: new Date().toISOString(), generation_id: options.generation.id, output_mode: options.outputMode ?? "standard", encoding: scan.encoding, delimiter, column_mapping: options.mapping, total_rows: scan.row_count, processed_rows: 0, succeeded_rows: 0, ambiguous_rows: 0, unmatched_rows: 0, error_rows: 0 };
      if(options.review)writeFileSync(join(path,"review"),"1");
      atomicJson(join(path, "job.json"), job);
      // Scheduling keeps POST latency bounded and makes the operation resumable.
      if (!managed) setImmediate(() => { void this.process(id); });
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
      const pair = coordinateColumns(scan.headers, job.column_mapping);
      const detail = this.details?.(job.generation_id);
      const reverseRef = pair && this.generations(job.generation_id);
      const columns = pair ? [...nearestColumns,"jp_normalized_address","jp_match_score","jp_confidence","jp_prefecture","jp_county","jp_city","jp_ward","jp_oaza_cho","jp_chome","jp_koaza","jp_block","jp_house_number","jp_parcel_number","jp_town","jp_oaza","jp_small_area"] : [...outputColumns(job.output_mode),"jp_name","jp_town","jp_oaza","jp_small_area"];
      const review=existsSync(join(path,"review"));
      const expectedHeaders = [...scan.headers, ...columns,...(review?["jp_review"]:[]), "jp_status"];
      if (existsSync(resultPath)) {
        // The result is always written comma-separated, whatever delimiter
        // the input uses.
        const persisted = scanCsvFile(resultPath, "utf-8", ",");
        // A partial file from the previous schema counted ambiguous rows
        // twice. Recompute from the immutable input rather than mix formats.
        if (persisted.headers.join("\u0000") === [...scan.headers, ...columns].join("\u0000")) {
          Object.assign(job, { processed_rows: 0, succeeded_rows: 0, ambiguous_rows: 0, unmatched_rows: 0, error_rows: 0 });
          atomicJson(jobPath, job);
        } else if (persisted.headers.join("\u0000") !== expectedHeaders.join("\u0000")) throw new Error("batch result header changed while resuming");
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
        let status: RowStatus;
        let values: unknown[];
        const choices:unknown[][]=[];
        let query="",total=0;
        const output=(r:SearchResult|null)=>[...resultValues(r,job.output_mode),r?.place||r?.railway?r.address:"",...splitTown(r?.components??{})];
        if (pair && reverseRef) {
          query=row[pair.lat]+", "+row[pair.lon];
          [status, values] = await nearestRow(reverseRef, row, pair, detail,review?choices:undefined);
        } else {
          const address = composeAddress(row, scan.headers, job.column_mapping);
          query=address;
          let result: SearchResult | null = null;
          try {
            if(review || detail || /\s/u.test(address.trim())){
              const found=await findCandidates(address,review?20:2,detail,q=>addressLookup(engine,detail,q,100,false,job.generation_id,job.generation_id));
              total=found.candidate_count;
              if(review)for(const r of found.results)choices.push(output(r));
              result=found.results[0]??null;
              if(result && (found.route || found.results[1]?.match_score===result.match_score)) result={...result,confidence:"low"};
            }else result = (await addressLookup(engine, detail, address, 1, true, job.generation_id, job.generation_id)).results[0] ?? null;
            if (result) {
              status = result.confidence === "high" && result.latitude !== undefined && result.longitude !== undefined
                ? "success" : "ambiguous";
            } else {
              status = isPlaceName(address) && engine.search(address, { limit: 1 }).candidate_count > 1
                ? "ambiguous" : "unmatched";
            }
          } catch { status = "error"; }
          // Keep the candidate for review, but only export usable coordinates.
          if (result && status !== "success") {
            result = { ...result, latitude: undefined, longitude: undefined, point_level: "unmatched", point_level_rank: 0 };
          }
          values=output(result);
        }
        if(review)values.push(JSON.stringify({query,columns,total:total||choices.length,
          options:choices.map(option=>option.map(v=>String(neutralizeFormula(v)??"")))}));
        if (status === "success") job.succeeded_rows++;
        else if (status === "ambiguous") job.ambiguous_rows++;
        else if (status === "unmatched") job.unmatched_rows++;
        else job.error_rows++;
        pending.push(`${[...row, ...values, status].map((value) => escapeCsv(neutralizeFormula(value))).join(",")}\r\n`);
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
      if (managed && (job.status === "completed" || job.status === "failed")) rmSync(join(path,"input.csv"), {force:true});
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
