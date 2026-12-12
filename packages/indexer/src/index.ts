import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, openSync, closeSync, readSync, writeSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { TextDecoder } from "node:util";
import type { AddressRecord, DatasetStatus } from "@jp-address/contracts";
import { searchText, sqliteEngine } from "./search.js";
import { NORMALIZER_VERSION, AddressSearchEngine, normalizeText, collectAdminNames, collectNumberedTownNames } from "@jp-address/core";

export { reverseGeocode } from "./reverse.js";

export const GENERATION_FORMAT_VERSION = "1.0.0" as const;
const REPO_ROOT = existsSync(join(process.cwd(), "fixtures")) ? process.cwd() : resolve(process.cwd(), "../..");
export const DEFAULT_DATA_ROOT = resolve(REPO_ROOT, "data");
export const DEFAULT_FIXTURE = resolve(REPO_ROOT, "fixtures", "addresses.json");

export interface GenerationFile {
  path: string;
  size: number;
  sha256: string;
}

export type AddressCsvKind = "residence" | "parcel";

export interface AddressCsvRange {
  name: string;
  offset: number;
  length: number;
}

export interface AddressCsvRow {
  row_number: number;
  block?: string;
  house_number?: string;
  parcel_number?: string;
  longitude?: number;
  latitude?: number;
}

export interface AddressCsvSection {
  kind: AddressCsvKind;
  name: string;
  range: AddressCsvRange;
  rows: AddressCsvRow[];
}

export interface SourceFileReference extends GenerationFile {
  kind: AddressCsvKind;
  /** Absolute path in the upstream checkout, retained for provenance only. */
  origin_path?: string;
}

export interface GenerationManifest {
  format_version: string;
  generation_id: string;
  dataset_version: string;
  dataset_updated: string;
  normalizer_version: string;
  upstream_commit: string;
  source: string;
  source_path?: string;
  created_at: string;
  record_count: number;
  prefecture_count: number;
  files: GenerationFile[];
  source_files?: SourceFileReference[];
}

export interface CurrentPointer {
  generation_id: string;
  previous_generation_id?: string;
  switched_at: string;
}

export interface GenerationOptions {
  dataRoot?: string;
  sourcePath?: string;
  generationId?: string;
  datasetUpdated?: string;
  upstreamCommit?: string;
  sourceLabel?: string;
  onProgress?: (progress: GenerationProgress) => void;
}

export interface GenerationProgress {
  phase: "loading" | "validated" | "writing" | "verifying" | "completed";
  progress: number;
}

export interface GenerationRef {
  id: string;
  path: string;
  manifest: GenerationManifest;
}

const REQUIRED_PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"
];

/**
 * The upstream ja.json contains these six municipalities, but the current
 * upstream release intentionally has no corresponding town JSON files. Keep
 * the municipality-level row while skipping only its unavailable town and
 * address-system files. Any other missing municipality file remains a hard
 * error so a truncated or incomplete upstream generation cannot pass.
 */
const KNOWN_MISSING_TOWN_DATASETS: Readonly<Record<string, { prefecture: string; county: string; city: string }>> = {
  "16951": { prefecture: "北海道", county: "色丹郡", city: "色丹村" },
  "16969": { prefecture: "北海道", county: "国後郡", city: "泊村" },
  "16977": { prefecture: "北海道", county: "国後郡", city: "留夜別村" },
  "16985": { prefecture: "北海道", county: "択捉郡", city: "留別村" },
  "16993": { prefecture: "北海道", county: "紗那郡", city: "紗那村" },
  "17001": { prefecture: "北海道", county: "蘂取郡", city: "蘂取村" }
};
const GENERATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

function sha256(path: string): string {
  const descriptor = openSync(path, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Create a directory and its missing parents one level at a time.
 *
 * Node 22.9.0 on Windows terminates with an access violation when
 * mkdirSync(path, { recursive: true }) receives a path containing non-ASCII
 * characters, which every upstream prefecture directory does. Creating each
 * level explicitly avoids that code path on all Node versions.
 */
export function ensureDirectory(path: string): void {
  const missing: string[] = [];
  let current = resolve(path);
  while (!existsSync(current)) {
    missing.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const directory of missing.reverse()) {
    try {
      mkdirSync(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

function mkdir(path: string): void {
  ensureDirectory(path);
}

function loadJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function unwrapData(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && Array.isArray((value as { data?: unknown[] }).data)) return (value as { data: unknown[] }).data;
  throw new Error(`source must be an array or an object with data: ${String(value).slice(0, 80)}`);
}

function normalizeRecord(value: Record<string, unknown>, index: number): AddressRecord {
  // Stored fields are what the API returns for display, so they only get
  // width/whitespace cleanup. Search-side folding (numerals, separators, old
  // glyphs) is applied by the search engine to both query and record and must
  // not rewrite the dataset's own spelling.
  const text = (candidate: unknown): string | undefined => typeof candidate === "string" ? candidate.normalize("NFKC").replace(/\s+/g, " ").trim() : undefined;
  const point = Array.isArray(value.point) ? value.point : undefined;
  const latitude = typeof value.latitude === "number" ? value.latitude : typeof point?.[1] === "number" ? point[1] : undefined;
  const longitude = typeof value.longitude === "number" ? value.longitude : typeof point?.[0] === "number" ? point[0] : undefined;
  const record: AddressRecord = {
    id: String(value.id ?? value.machiaza_id ?? value.code ?? `record-${index + 1}`),
    code: String(value.code ?? value.city_code ?? value.id ?? index + 1),
    prefecture: text(value.prefecture ?? value.pref),
    county: text(value.county),
    city: text(value.city),
    ward: text(value.ward),
    oaza_cho: text(value.oaza_cho),
    chome: text(value.chome),
    koaza: text(value.koaza),
    block: text(value.block),
    house_number: text(value.house_number),
    parcel_number: text(value.parcel_number),
    other: text(value.other),
    latitude,
    longitude,
    rsdt: value.rsdt === true,
    dataset_updated: text(value.dataset_updated),
    machiaza_id: text(value.machiaza_id),
    source: text(value.source)
  };
  return record;
}

function recordFingerprint(record: AddressRecord): string {
  // AddressRecord is flat, but sorting its keys makes the duplicate check
  // independent of the property order used by an upstream JSON object.
  return JSON.stringify(record, Object.keys(record).sort());
}

function addressSystemVariant(value: Record<string, unknown>): "administrative" | "residence" | "parcel" {
  if (value.rsdt === true || value.house_number !== undefined && value.house_number !== null) return "residence";
  if (value.parcel_number !== undefined && value.parcel_number !== null) return "parcel";
  return "administrative";
}

function csvCell(value: string): string {
  return value.trim();
}

function parseCoordinate(value: string, label: string): number | undefined {
  const text = csvCell(value);
  if (text === "") return undefined;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) throw new Error(`invalid ${label} coordinate: ${text}`);
  return parsed;
}

function splitCsvLine(line: string, expected: number, context: string): string[] {
  // The upstream generated files have no quoted fields. Reject quotes and
  // extra/missing columns instead of silently shifting a residence number.
  if (line.includes('"')) throw new Error(`${context} contains unsupported quoted CSV`);
  const cells = line.split(",");
  if (cells.length !== expected) throw new Error(`${context} has ${cells.length} columns; expected ${expected}`);
  return cells.map(csvCell);
}

function readUtf8(buffer: Buffer, context: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch (error) {
    throw new Error(`${context} is not valid UTF-8: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function csvKindLabel(kind: AddressCsvKind): "住居表示" | "地番" {
  return kind === "residence" ? "住居表示" : "地番";
}

function csvDataHeader(kind: AddressCsvKind): string[] {
  return kind === "residence"
    ? ["blk_num", "rsdt_num", "rsdt_num2", "lng", "lat"]
    : ["prc_num1", "prc_num2", "prc_num3", "lng", "lat"];
}

/**
 * Parse one upstream `*-住居表示.txt` or `*-地番.txt` file.
 *
 * These files are byte-addressed rather than line-addressed: the first
 * 50,000-byte (or larger, if needed) region contains a CSV index and each
 * indexed section starts at an absolute byte offset. We intentionally read
 * the file as bytes and validate every range before decoding a section so a
 * truncated download cannot be accepted as a valid generation.
 */
type AddressCsvSectionCallback = (section: AddressCsvSection) => void;

/**
 * Visit upstream byte-range CSV sections one at a time.
 *
 * `readAddressCsvSections` is kept as a collecting compatibility helper for
 * callers that need the old synchronous array API.  The production upstream
 * ingestion path uses this visitor directly so a large municipality's full
 * address table is never retained in a JavaScript array.
 */
function forEachAddressCsvSection(filePath: string, kind: AddressCsvKind, onSection: AddressCsvSectionCallback): void {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) throw new Error(`address CSV source not found: ${filePath}`);
  const fileSize = statSync(filePath).size;
  const descriptor = openSync(filePath, "r");
  const readAt = (offset: number, length: number): Buffer => {
    const result = Buffer.alloc(length);
    let completed = 0;
    while (completed < length) {
      const count = readSync(descriptor, result, completed, length - completed, offset + completed);
      if (count <= 0) throw new Error(`address CSV range is truncated: ${filePath}`);
      completed += count;
    }
    return result;
  };
  const endMarker = Buffer.from("=END=\n", "utf8");
  try {
    if (fileSize <= 0) throw new Error(`address CSV header is incomplete: ${filePath}`);
    let headerBytes = readAt(0, Math.min(fileSize, 64 * 1024));
    let markerAt = headerBytes.indexOf(endMarker);
    while (markerAt < 0 && headerBytes.length < fileSize) {
      const nextLength = Math.min(fileSize, Math.max(headerBytes.length * 2, 64 * 1024));
      headerBytes = readAt(0, nextLength);
      markerAt = headerBytes.indexOf(endMarker);
    }
    if (markerAt < 0) throw new Error(`address CSV header is incomplete: ${filePath}`);
    const headerEnd = markerAt + endMarker.length;
    const headerText = readUtf8(headerBytes.subarray(0, headerEnd), filePath);
    const headerLines = headerText.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line.length > 0 && line !== "=END=");
    if (headerLines.length === 0) throw new Error(`address CSV has no ranges: ${filePath}`);
    const ranges: AddressCsvRange[] = headerLines.map((line, index) => {
      const cells = splitCsvLine(line, 3, `${filePath} header line ${index + 1}`);
      const offset = Number(cells[1]);
      const length = Number(cells[2]);
      // An empty name is valid for the upstream dummy machiaza_id=0000000
      // row used by municipalities that have address-system data without a
      // town/aza label. The join step below still fails closed when no such
      // municipality record exists.
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < headerEnd || length <= 0 || offset + length > fileSize) {
        throw new Error(`address CSV range is invalid at ${filePath} header line ${index + 1}`);
      }
      return { name: cells[0], offset, length };
    });
    const ordered = [...ranges].sort((a, b) => a.offset - b.offset);
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1]!;
      const current = ordered[index]!;
      if (previous.offset + previous.length > current.offset) throw new Error(`address CSV ranges overlap: ${filePath}`);
    }
    const kindLabel = csvKindLabel(kind);
    const expectedHeader = csvDataHeader(kind).join(",");
    for (const range of ranges) {
      const sectionText = readUtf8(readAt(range.offset, range.length), `${filePath} range ${range.name}`);
      const lines = sectionText.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line.length > 0);
      if (lines.length < 2 || lines[0] !== `${kindLabel},${range.name}` || lines[1] !== expectedHeader) {
        throw new Error(`address CSV section header mismatch: ${filePath} range ${range.name}`);
      }
      const rows: AddressCsvRow[] = [];
      for (let lineIndex = 2; lineIndex < lines.length; lineIndex += 1) {
        const cells = splitCsvLine(lines[lineIndex]!, 5, `${filePath} range ${range.name} row ${lineIndex - 1}`);
        if (kind === "residence") {
          if (!cells[1]) throw new Error(`住居表示 row is missing rsdt_num: ${filePath} range ${range.name} row ${lineIndex - 1}`);
          const longitude = parseCoordinate(cells[3]!, "longitude");
          const latitude = parseCoordinate(cells[4]!, "latitude");
          if ((longitude === undefined) !== (latitude === undefined)) throw new Error(`住居表示 row has only one coordinate: ${filePath} range ${range.name} row ${lineIndex - 1}`);
          rows.push({ row_number: lineIndex - 1, block: cells[0] || undefined, house_number: cells[2] ? `${cells[1]}-${cells[2]}` : cells[1], longitude, latitude });
        } else {
          // Some upstream parcel rows use prc_num2 or prc_num3 without a
          // prc_num1 (for example `,1,,,`). Keep every non-empty parcel part
          // in order, but reject a row with no parcel number at all.
          if (!cells[0] && !cells[1] && !cells[2]) throw new Error(`地番 row is missing parcel number: ${filePath} range ${range.name} row ${lineIndex - 1}`);
          const longitude = parseCoordinate(cells[3]!, "longitude");
          const latitude = parseCoordinate(cells[4]!, "latitude");
          if ((longitude === undefined) !== (latitude === undefined)) throw new Error(`地番 row has only one coordinate: ${filePath} range ${range.name} row ${lineIndex - 1}`);
          const parcel = [cells[0], cells[1], cells[2]].filter(Boolean).join("-");
          rows.push({ row_number: lineIndex - 1, parcel_number: parcel, longitude, latitude });
        }
      }
      onSection({ kind, name: range.name, range, rows });
    }
  } finally {
    closeSync(descriptor);
  }
}

export function readAddressCsvSections(filePath: string, kind: AddressCsvKind): AddressCsvSection[] {
  const sections: AddressCsvSection[] = [];
  forEachAddressCsvSection(filePath, kind, (section) => sections.push(section));
  return sections;
}

interface SourceLoadResult {
  records: AddressRecord[];
  sourceFiles: SourceFileReference[];
}

function townName(record: AddressRecord): string {
  return normalizeText([record.oaza_cho, record.chome, record.koaza].filter(Boolean).join(""));
}

interface SourceStreamResult {
  upstream: boolean;
  sourceFiles: SourceFileReference[];
}

/**
 * Resolve and visit any supported source format.  Small JSON fixtures keep
 * their existing array parsing behavior, while the upstream path is visited
 * through forEachUpstreamRecord and never materializes the nationwide set.
 */
function forEachSourceRecord(sourcePath: string, onRecord: SourceRecordCallback): SourceStreamResult {
  if (statSync(sourcePath).isFile()) {
    const values = unwrapData(loadJson(sourcePath));
    values.forEach((item, index) => onRecord(normalizeRecord(item as Record<string, unknown>, index)));
    return { upstream: false, sourceFiles: [] };
  }
  const direct = join(sourcePath, "records.json");
  if (existsSync(direct)) {
    const values = unwrapData(loadJson(direct));
    values.forEach((item, index) => onRecord(normalizeRecord(item as Record<string, unknown>, index)));
    return { upstream: false, sourceFiles: [] };
  }
  const fixture = join(sourcePath, "addresses.json");
  if (existsSync(fixture)) {
    const values = unwrapData(loadJson(fixture));
    values.forEach((item, index) => onRecord(normalizeRecord(item as Record<string, unknown>, index)));
    return { upstream: false, sourceFiles: [] };
  }
  const upstreamRoot = existsSync(join(sourcePath, "out", "api")) ? join(sourcePath, "out", "api") : sourcePath;
  const upstreamIndex = join(upstreamRoot, "ja.json");
  if (!existsSync(upstreamIndex)) throw new Error(`no records.json or out/api/ja.json under ${sourcePath}`);
  return { upstream: true, sourceFiles: forEachUpstreamRecord(upstreamRoot, onRecord) };
}

type SourceRecordCallback = (record: AddressRecord) => void;

/**
 * Visit the generated japanese-addresses-v2 data without accumulating the
 * nationwide record set in memory.  Municipality JSON is parsed one file at a
 * time (the upstream format requires that small lookup while joining its
 * optional byte-range files); address rows are emitted immediately to the
 * caller.  The GenerationManager caller stores those rows in a temporary
 * SQLite table instead of a JavaScript array.
 */
function forEachUpstreamRecord(apiRoot: string, onRecord: SourceRecordCallback): SourceFileReference[] {
  const root = loadJson(join(apiRoot, "ja.json"));
  const prefectures = unwrapData(root);
  const sourceFiles: SourceFileReference[] = [];
  let sequence = 0;
  const emit = (value: Record<string, unknown>): AddressRecord => {
    const record = normalizeRecord(value, sequence);
    sequence += 1;
    onRecord(record);
    return record;
  };
  const municipalityFilesByPref = new Map<string, Set<string>>();
  const loadedMunicipalityFiles = new Set<string>();
  const isKnownMissingTownDataset = (city: Record<string, unknown>, prefName: string, countyName: string, cityName: string): boolean => {
    const expected = KNOWN_MISSING_TOWN_DATASETS[String(city.code ?? "").trim()];
    return Boolean(expected && expected.prefecture === prefName && expected.county === countyName && expected.city === cityName);
  };
  for (const prefValue of prefectures) {
    const pref = prefValue as Record<string, unknown>;
    const prefName = String(pref.pref ?? pref.prefecture ?? "");
    const cities = Array.isArray(pref.cities) ? pref.cities : [];
    for (const cityValue of cities) {
      const city = cityValue as Record<string, unknown>;
      emit({ ...city, prefecture: prefName, point: city.point ?? pref.point });
      // Address-v2 stores town records in one JSON file below ja/<pref>/.
      // Read exactly the municipality file belonging to this row. In a
      // designated city ja.json has one row per ward, so matching only on the
      // city name would reread every ward file once per ward.
      const prefDir = join(apiRoot, "ja", prefName);
      if (!existsSync(prefDir)) throw new Error(`upstream prefecture directory is missing: ${prefName}`);
      let cityFiles = municipalityFilesByPref.get(prefName);
      if (!cityFiles) {
        cityFiles = new Set(readdirSync(prefDir).filter((file) => file.endsWith(".json")));
        municipalityFilesByPref.set(prefName, cityFiles);
      }
      const countyName = typeof city.county === "string" ? city.county : "";
      const cityName = String(city.city ?? "");
      const wardName = typeof city.ward === "string" ? city.ward : "";
      // Some upstream rows already include the ward in city (for example,
      // "京都市中京区"). Do not append that ward twice.
      const municipalityStem = `${countyName}${cityName}${wardName && !cityName.includes(wardName) ? wardName : ""}`;
      const file = `${municipalityStem}.json`;
      const fileKey = `${prefName}\u0000${file}`;
      if (!cityFiles.has(file)) {
        if (isKnownMissingTownDataset(city, prefName, countyName, cityName)) {
          // The municipality row in ja.json is authoritative for the
          // administrative level.  This explicit allowlist covers the six
          // northern-territory municipalities whose upstream town datasets
          // are absent; there are no town bases to which CSV rows could be
          // attached, so skip the optional address-system files as well.
          continue;
        }
        throw new Error(`upstream municipality file is missing: ${join(prefDir, file)}`);
      }
      if (loadedMunicipalityFiles.has(fileKey)) continue;
      loadedMunicipalityFiles.add(fileKey);
      const townData = unwrapData(loadJson(join(prefDir, file)));
      const municipalityRecordsByName = new Map<string, AddressRecord[]>();
      for (const townValue of townData) {
        const town = townValue as Record<string, unknown>;
        const machiazaId = town.machiaza_id === undefined || town.machiaza_id === null ? undefined : String(town.machiaza_id);
        // machiaza_id values are local to the municipality file. Keep the
        // public machiaza_id field unchanged, but give SQLite a globally
        // stable primary key so identical local IDs in different wards/cities
        // cannot collide.
        const stableId = machiazaId
          ? `${prefName}:${countyName}:${cityName}:${wardName}:${machiazaId}:${addressSystemVariant(town)}`
          : typeof town.id === "string" && town.id.length > 0
            ? town.id
            : undefined;
        const record = emit({ ...town, id: stableId, code: town.code ?? city.code, prefecture: prefName, county: city.county, city: city.city, ward: city.ward });
        // Keep the empty key as well. Upstream uses a machiaza_id=0000000
        // dummy row for CSV ranges whose section name is empty, and those
        // ranges must join to that row without weakening the unknown-town
        // check below.
        const name = townName(record);
        const rows = municipalityRecordsByName.get(name) ?? [];
        rows.push(record);
        municipalityRecordsByName.set(name, rows);
      }
      // The upstream CSV files live alongside the municipality JSON. They are
      // optional for municipalities without address-system data, but whenever
      // present they are parsed and included in the same immutable generation.
      for (const [kind, suffix] of [["residence", "-住居表示.txt"], ["parcel", "-地番.txt"]] as const) {
        const csvPath = join(prefDir, `${municipalityStem}${suffix}`);
        if (!existsSync(csvPath)) continue;
        forEachAddressCsvSection(csvPath, kind, (section) => {
          const bases = municipalityRecordsByName.get(normalizeText(section.name));
          if (!bases || bases.length === 0) throw new Error(`address CSV references an unknown town: ${csvPath} / ${section.name}`);
          for (const base of bases) {
            for (const row of section.rows) {
              const rowSuffix = `${kind}:${section.range.offset}:${row.row_number}`;
              emit({
                ...base,
                id: `${base.id}:${rowSuffix}`,
                rsdt: kind === "residence",
                block: kind === "residence" ? row.block : undefined,
                house_number: kind === "residence" ? row.house_number : undefined,
                parcel_number: kind === "parcel" ? row.parcel_number : undefined,
                latitude: row.latitude,
                longitude: row.longitude,
                source: csvPath
              });
            }
          }
        });
        sourceFiles.push({ kind, path: csvPath, origin_path: csvPath, size: statSync(csvPath).size, sha256: sha256(csvPath) });
      }
    }
  }
  return sourceFiles;
}

/** Read the generated japanese-addresses-v2 JSON and its optional byte-range CSV data. */
export function readUpstreamSources(apiRoot: string): SourceLoadResult {
  const records: AddressRecord[] = [];
  const fingerprintsById = new Map<string, string>();
  const sourceFiles = forEachUpstreamRecord(apiRoot, (record) => {
    const fingerprint = recordFingerprint(record);
    const existing = fingerprintsById.get(record.id);
    if (existing === undefined) {
      fingerprintsById.set(record.id, fingerprint);
      records.push(record);
    } else if (existing !== fingerprint) {
      throw new Error(`duplicate upstream record id has conflicting content: ${record.id}`);
    }
    // An identical upstream record is intentionally ignored. The staging
    // validator retains the duplicate-ID guard for all other data sources and
    // for any future code path that bypasses this adapter.
  });
  return { records, sourceFiles };
}

/** Read the generated japanese-addresses-v2 JSON without modifying that repository. */
export function readUpstreamApi(apiRoot: string): AddressRecord[] {
  return readUpstreamSources(apiRoot).records;
}

interface StagedStats {
  record_count: number;
  prefecture_count: number;
  rsdt_count: number;
  parcel_count: number;
  prefectures: Set<string>;
}

interface StagedSource {
  db: Database.Database;
  stats: StagedStats;
  sourceFiles: SourceFileReference[];
}

const ADDRESS_FIELDS = [
  "id", "code", "prefecture", "county", "city", "ward", "oaza_cho", "chome", "koaza", "block",
  "house_number", "parcel_number", "other", "latitude", "longitude", "rsdt", "dataset_updated", "machiaza_id", "source"
] as const;

const ADDRESS_COLUMNS = ADDRESS_FIELDS.join(", ");

const ADDRESS_INSERT_SQL = `INSERT INTO addresses (${ADDRESS_COLUMNS}) VALUES (@id, @code, @prefecture, @county, @city, @ward, @oaza_cho, @chome, @koaza, @block, @house_number, @parcel_number, @other, @latitude, @longitude, @rsdt, @dataset_updated, @machiaza_id, @source)`;

function sqliteValue(value: string | number | undefined): string | number | null {
  return value === undefined ? null : value;
}

function recordSqlParams(record: AddressRecord): Record<string, string | number | null> {
  return {
    id: record.id,
    code: record.code ?? null,
    prefecture: record.prefecture ?? null,
    county: sqliteValue(record.county),
    city: record.city ?? null,
    ward: sqliteValue(record.ward),
    oaza_cho: sqliteValue(record.oaza_cho),
    chome: sqliteValue(record.chome),
    koaza: sqliteValue(record.koaza),
    block: sqliteValue(record.block),
    house_number: sqliteValue(record.house_number),
    parcel_number: sqliteValue(record.parcel_number),
    other: sqliteValue(record.other),
    latitude: record.latitude ?? null,
    longitude: record.longitude ?? null,
    rsdt: record.rsdt ? 1 : 0,
    dataset_updated: sqliteValue(record.dataset_updated),
    machiaza_id: sqliteValue(record.machiaza_id),
    source: sqliteValue(record.source)
  };
}

function optionalSqlText(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value);
}

function recordFromSqlRow(row: Record<string, unknown>): AddressRecord {
  return {
    id: String(row.id),
    code: String(row.code),
    prefecture: String(row.prefecture),
    county: optionalSqlText(row.county),
    city: String(row.city),
    ward: optionalSqlText(row.ward),
    oaza_cho: optionalSqlText(row.oaza_cho),
    chome: optionalSqlText(row.chome),
    koaza: optionalSqlText(row.koaza),
    block: optionalSqlText(row.block),
    house_number: optionalSqlText(row.house_number),
    parcel_number: optionalSqlText(row.parcel_number),
    other: optionalSqlText(row.other),
    latitude: typeof row.latitude === "number" ? row.latitude : undefined,
    longitude: typeof row.longitude === "number" ? row.longitude : undefined,
    rsdt: row.rsdt === 1,
    dataset_updated: optionalSqlText(row.dataset_updated),
    machiaza_id: optionalSqlText(row.machiaza_id),
    source: optionalSqlText(row.source)
  };
}

function createStagingDatabase(path: string): Database.Database {
  const db = new Database(path);
  db.pragma("journal_mode = DELETE");
  db.pragma("synchronous = NORMAL");
  db.exec(`
    CREATE TABLE staged_addresses (
      row_order INTEGER PRIMARY KEY AUTOINCREMENT,
      ${ADDRESS_COLUMNS},
      fingerprint TEXT NOT NULL,
      UNIQUE (id)
    );
    CREATE INDEX staged_addresses_pref_idx ON staged_addresses(prefecture);
    CREATE INDEX staged_addresses_rsdt_idx ON staged_addresses(rsdt);
    CREATE INDEX staged_addresses_parcel_idx ON staged_addresses(parcel_number);
  `);
  return db;
}

function sourceIsUpstream(sourcePath: string): boolean {
  if (statSync(sourcePath).isFile()) return false;
  if (existsSync(join(sourcePath, "records.json")) || existsSync(join(sourcePath, "addresses.json"))) return false;
  const upstreamRoot = existsSync(join(sourcePath, "out", "api")) ? join(sourcePath, "out", "api") : sourcePath;
  return existsSync(join(upstreamRoot, "ja.json"));
}

function validateRecordShape(record: AddressRecord, index: number): void {
  if (!record.id || !record.code || !record.prefecture || !record.city) throw new Error(`record ${index} lacks id/code/prefecture/city`);
  if (record.latitude !== undefined && (record.latitude < -90 || record.latitude > 90)) throw new Error(`record ${record.id} has invalid latitude`);
  if (record.longitude !== undefined && (record.longitude < -180 || record.longitude > 180)) throw new Error(`record ${record.id} has invalid longitude`);
}

function stageSource(sourcePath: string, path: string): StagedSource {
  const db = createStagingDatabase(path);
  const stats: StagedStats = { record_count: 0, prefecture_count: 0, rsdt_count: 0, parcel_count: 0, prefectures: new Set<string>() };
  const upstream = sourceIsUpstream(sourcePath);
  const insert = db.prepare(`INSERT OR IGNORE INTO staged_addresses (${ADDRESS_COLUMNS}, fingerprint) VALUES (@id, @code, @prefecture, @county, @city, @ward, @oaza_cho, @chome, @koaza, @block, @house_number, @parcel_number, @other, @latitude, @longitude, @rsdt, @dataset_updated, @machiaza_id, @source, @fingerprint)`);
  const existing = db.prepare("SELECT fingerprint FROM staged_addresses WHERE id = ?");
  let inputIndex = 0;
  let stagedSourceFiles: SourceFileReference[] = [];
  try {
    const transaction = db.transaction(() => {
      const loaded = forEachSourceRecord(sourcePath, (record) => {
        validateRecordShape(record, inputIndex);
        inputIndex += 1;
        const fingerprint = recordFingerprint(record);
        const result = insert.run({ ...recordSqlParams(record), fingerprint });
        if (result.changes === 0) {
          const prior = existing.get(record.id) as { fingerprint?: string } | undefined;
          if (!upstream || prior?.fingerprint !== fingerprint) {
            if (upstream) throw new Error(`duplicate upstream record id has conflicting content: ${record.id}`);
            throw new Error(`duplicate record id: ${record.id}`);
          }
          // An identical upstream row is intentionally ignored.  The UNIQUE
          // key performs this dedupe without keeping an all-record ID map in
          // JavaScript memory.
          return;
        }
        stats.record_count += 1;
        stats.rsdt_count += record.rsdt ? 1 : 0;
        stats.parcel_count += record.parcel_number ? 1 : 0;
        stats.prefectures.add(record.prefecture!);
      });
      stats.prefecture_count = stats.prefectures.size;
      // Keep the source metadata assignment inside the transaction callback:
      // no generation can be promoted if source traversal or validation fails.
      stagedSourceFiles = loaded.sourceFiles;
    });
    transaction();
    return { db, stats, sourceFiles: stagedSourceFiles };
  } catch (error) {
    db.close();
    throw error;
  }
}

function validateStagedStats(stats: StagedStats): void {
  if (stats.record_count === 0) throw new Error("source contains no address records");
  const missing = REQUIRED_PREFECTURES.filter((prefecture) => !stats.prefectures.has(prefecture));
  if (missing.length > 0) throw new Error(`source is incomplete; missing prefectures: ${missing.join(", ")}`);
}

class BufferedFileWriter {
  private readonly descriptor: number;
  private chunks: string[] = [];
  private bufferedBytes = 0;

  constructor(path: string) {
    this.descriptor = openSync(path, "w");
  }

  append(value: string): void {
    this.chunks.push(value);
    this.bufferedBytes += Buffer.byteLength(value, "utf8");
    if (this.bufferedBytes >= 1024 * 1024) this.flush();
  }

  flush(): void {
    if (this.bufferedBytes === 0) return;
    const buffer = Buffer.from(this.chunks.join(""), "utf8");
    let offset = 0;
    while (offset < buffer.length) offset += writeSync(this.descriptor, buffer, offset, buffer.length - offset);
    this.chunks = [];
    this.bufferedBytes = 0;
  }

  close(): void {
    try { this.flush(); } finally { closeSync(this.descriptor); }
  }
}

function writeJsonArrayFromStaging(path: string, db: Database.Database, where = ""): void {
  const writer = new BufferedFileWriter(path);
  try {
    writer.append("[\n");
    let first = true;
    const rows = db.prepare(`SELECT ${ADDRESS_COLUMNS} FROM staged_addresses ${where} ORDER BY row_order`).iterate() as IterableIterator<Record<string, unknown>>;
    for (const row of rows) {
      if (!first) writer.append(",\n");
      first = false;
      const json = JSON.stringify(recordFromSqlRow(row), null, 2);
      writer.append(json.split("\n").map((line) => `  ${line}`).join("\n"));
    }
    writer.append("\n]\n");
  } finally {
    writer.close();
  }
}

function createSQLiteFromStaging(path: string, staging: Database.Database): void {
  const db = new Database(path);
  try {
    db.pragma("journal_mode = DELETE");
    db.pragma("synchronous = NORMAL");
    db.exec(`
      CREATE TABLE addresses (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        prefecture TEXT NOT NULL,
        county TEXT,
        city TEXT NOT NULL,
        ward TEXT,
        oaza_cho TEXT,
        chome TEXT,
        koaza TEXT,
        block TEXT,
        house_number TEXT,
        parcel_number TEXT,
        other TEXT,
        latitude REAL,
        longitude REAL,
        rsdt INTEGER NOT NULL DEFAULT 0,
        dataset_updated TEXT,
        machiaza_id TEXT,
        source TEXT
      );
      CREATE INDEX addresses_pref_idx ON addresses(prefecture, city, ward);
      CREATE INDEX addresses_code_idx ON addresses(code);
      CREATE TABLE search_names (kind TEXT, name TEXT, PRIMARY KEY(kind, name)) WITHOUT ROWID;
      CREATE VIRTUAL TABLE addresses_fts USING fts5(id UNINDEXED, address, prefecture, county, city, ward, oaza_cho, chome, koaza, tokenize='trigram');
    `);
    const insert = db.prepare(ADDRESS_INSERT_SQL);
    const adminNames = new Set<string>();
    const numberedTownNames = new Set<string>();
    const insertFts = db.prepare("INSERT INTO addresses_fts (id, address, prefecture, county, city, ward, oaza_cho, chome, koaza) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const rows = staging.prepare(`SELECT ${ADDRESS_COLUMNS} FROM staged_addresses ORDER BY row_order`).iterate() as IterableIterator<Record<string, unknown>>;
    const transaction = db.transaction(() => {
      for (const row of rows) {
        const record = recordFromSqlRow(row);
        insert.run(recordSqlParams(record));
        const address = searchText(record);
        for (const name of collectAdminNames([record])) adminNames.add(name);
        for (const name of collectNumberedTownNames([record])) numberedTownNames.add(name);
        insertFts.run(record.id, address, record.prefecture, record.county ?? null, record.city, record.ward ?? null, record.oaza_cho ?? null, record.chome ?? null, record.koaza ?? null);
      }
      const insertName = db.prepare("INSERT INTO search_names VALUES (?, ?)");
      for (const name of adminNames) insertName.run("admin", name);
      for (const name of numberedTownNames) insertName.run("town", name);
    });
    transaction();
    db.exec("CREATE INDEX addresses_point_idx ON addresses(latitude, longitude) WHERE latitude IS NOT NULL AND longitude IS NOT NULL");
    db.pragma("user_version = 3");
  } finally {
    db.close();
  }
}

function inferUpstreamCommit(sourcePath: string): string {
  const gitPath = join(sourcePath, ".git");
  if (!existsSync(gitPath)) return "unknown";
  try {
    return execFileSync("git", ["-c", `safe.directory=${sourcePath}`, "-C", sourcePath, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() || "unknown";
  } catch { return "unknown"; }
}

function atomicWriteJson(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    // If replacement is denied, the previous pointer must remain readable.
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export class GenerationManager {
  readonly dataRoot: string;
  readonly generationsRoot: string;
  readonly currentPath: string;
  readonly lockPath: string;

  constructor(dataRoot = DEFAULT_DATA_ROOT) {
    this.dataRoot = resolve(dataRoot);
    this.generationsRoot = join(this.dataRoot, "generations");
    this.currentPath = join(this.dataRoot, "current.json");
    this.lockPath = join(this.dataRoot, "refresh.lock");
    mkdir(this.generationsRoot);
  }

  current(): CurrentPointer | undefined {
    if (!existsSync(this.currentPath)) return undefined;
    return loadJson(this.currentPath) as CurrentPointer;
  }

  get(id: string): GenerationRef {
    if (!GENERATION_ID_PATTERN.test(id)) throw new Error("invalid generation id");
    const path = join(this.generationsRoot, id);
    const manifestPath = join(path, "manifest.json");
    if (!existsSync(manifestPath)) throw new Error(`generation not found: ${id}`);
    return { id, path, manifest: loadJson(manifestPath) as GenerationManifest };
  }

  currentGeneration(): GenerationRef | undefined {
    const pointer = this.current();
    return pointer ? this.get(pointer.generation_id) : undefined;
  }

  ensureFixture(fixturePath = DEFAULT_FIXTURE): GenerationRef {
    return this.currentGeneration() ?? this.create({ sourcePath: fixturePath, sourceLabel: "fixture", upstreamCommit: "fixture" });
  }

  create(options: GenerationOptions = {}): GenerationRef {
    const sourcePath = resolve(options.sourcePath ?? DEFAULT_FIXTURE);
    if (!existsSync(sourcePath)) throw new Error(`source not found: ${sourcePath}`);
    options.onProgress?.({ phase: "loading", progress: 0 });
    const id = options.generationId ?? `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;
    if (!GENERATION_ID_PATTERN.test(id)) throw new Error("invalid generation id");
    const staging = join(this.generationsRoot, `.staging-${id}`);
    const target = join(this.generationsRoot, id);
    if (existsSync(target)) throw new Error(`generation already exists: ${id}`);
    mkdir(staging);
    let published: GenerationRef;
    let promoted = false;
    let staged: StagedSource | undefined;
    try {
      // The upstream output contains several gigabytes of JSON/CSV.  Stage
      // each normalized row into SQLite as it is visited so validation and
      // dedupe never require an all-record JavaScript array or ID map.
      staged = stageSource(sourcePath, join(staging, "ingest.sqlite"));
      validateStagedStats(staged.stats);
      const stagedStats = staged.stats;
      const loadedSourceFiles = staged.sourceFiles;
      options.onProgress?.({ phase: "validated", progress: 0.3 });
      const addressesPath = join(staging, "addresses.json");
      const rsdtPath = join(staging, "rsdt.json");
      const parcelPath = join(staging, "parcel.json");
      const statsPath = join(staging, "stats.json");
      const sqlitePath = join(staging, "index.sqlite");
      writeJsonArrayFromStaging(addressesPath, staged.db);
      writeJsonArrayFromStaging(rsdtPath, staged.db, "WHERE rsdt = 1");
      writeJsonArrayFromStaging(parcelPath, staged.db, "WHERE parcel_number IS NOT NULL AND parcel_number <> ''");
      writeFileSync(statsPath, `${JSON.stringify({
        record_count: stagedStats.record_count,
        prefecture_count: stagedStats.prefecture_count,
        rsdt_count: stagedStats.rsdt_count,
        parcel_count: stagedStats.parcel_count,
        prefectures: [...stagedStats.prefectures].sort()
      }, null, 2)}\n`, "utf8");
      createSQLiteFromStaging(sqlitePath, staged.db);
      options.onProgress?.({ phase: "writing", progress: 0.65 });
      staged.db.close();
      staged = undefined;
      rmSync(join(staging, "ingest.sqlite"), { force: true });
      const files = [addressesPath, rsdtPath, parcelPath, statsPath, sqlitePath].map((path) => ({ path: path.slice(staging.length + 1).replaceAll("\\", "/"), size: statSync(path).size, sha256: sha256(path) }));
      const sourceFiles: SourceFileReference[] = [];
      if (loadedSourceFiles.length > 0) {
        const upstreamRoot = existsSync(join(sourcePath, "out", "api")) ? join(sourcePath, "out", "api") : sourcePath;
        for (const sourceFile of loadedSourceFiles) {
          const origin = resolve(sourceFile.origin_path ?? sourceFile.path);
          const relativeOrigin = relative(resolve(upstreamRoot), origin).replaceAll("\\", "/");
          if (!relativeOrigin || relativeOrigin.startsWith("../") || relativeOrigin === ".." || /^[A-Za-z]:/u.test(relativeOrigin)) {
            throw new Error(`source file is outside upstream API root: ${origin}`);
          }
          const copiedRelative = `sources/${relativeOrigin}`;
          const copiedPath = join(staging, ...copiedRelative.split("/"));
          mkdir(dirname(copiedPath));
          copyFileSync(origin, copiedPath);
          const copied = { path: copiedRelative, size: statSync(copiedPath).size, sha256: sha256(copiedPath) };
          if (copied.size !== sourceFile.size || copied.sha256 !== sourceFile.sha256) throw new Error(`source file changed while copying: ${origin}`);
          files.push(copied);
          sourceFiles.push({ ...copied, kind: sourceFile.kind, origin_path: origin });
        }
      }
      const datasetUpdated = options.datasetUpdated ?? new Date().toISOString();
      const manifest: GenerationManifest = {
        format_version: GENERATION_FORMAT_VERSION,
        generation_id: id,
        dataset_version: id,
        dataset_updated: datasetUpdated,
        normalizer_version: NORMALIZER_VERSION,
        upstream_commit: options.upstreamCommit ?? inferUpstreamCommit(sourcePath),
        source: options.sourceLabel ?? sourcePath,
        source_path: sourcePath,
        created_at: new Date().toISOString(),
        record_count: stagedStats.record_count,
        prefecture_count: stagedStats.prefecture_count,
        files,
        source_files: sourceFiles.length > 0 ? sourceFiles : undefined
      };
      writeFileSync(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      // Validate the complete immutable generation while it is still
      // isolated. No directory rename or current-pointer write is allowed
      // until every manifest hash, required file, SQLite count, and FTS5
      // probe succeeds.
      options.onProgress?.({ phase: "verifying", progress: 0.9 });
      verifyGeneration({ id, path: staging, manifest });
      renameSync(staging, target);
      promoted = true;
      published = { id, path: target, manifest };
      const previous = this.current();
      atomicWriteJson(this.currentPath, { generation_id: id, previous_generation_id: previous?.generation_id, switched_at: new Date().toISOString() } satisfies CurrentPointer);
    } catch (error) {
      // A pointer publication failure after promotion must not leave an
      // orphaned, apparently valid generation behind. The previous
      // current.json remains authoritative; remove only this new target.
      if (staged?.db.open) staged.db.close();
      rmSync(promoted ? target : staging, { recursive: true, force: true });
      throw error;
    }
    // Publication is final. A notification failure must not undo or misreport it.
    try {
      options.onProgress?.({ phase: "completed", progress: 1 });
    } catch (error) {
      console.warn(`Generation ${id} published, but its completion notification failed`, error);
    }
    return published;
  }

  acquireRefreshLock(): () => void {
    mkdir(this.dataRoot);
    let descriptor: number;
    try {
      descriptor = openSync(this.lockPath, "wx");
    } catch {
      // A refresh that crashed leaves its lock behind. Take the lock over
      // only when its recorded owner process is provably gone.
      if (!this.refreshLockIsStale()) throw new Error("a dataset refresh is already running");
      rmSync(this.lockPath, { force: true });
      try { descriptor = openSync(this.lockPath, "wx"); }
      catch { throw new Error("a dataset refresh is already running"); }
    }
    writeFileSync(descriptor, `${JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() })}\n`, { encoding: "utf8" });
    return () => {
      try { closeSync(descriptor); } finally { rmSync(this.lockPath, { force: true }); }
    };
  }

  private refreshLockIsStale(): boolean {
    let pid: unknown;
    try { pid = (JSON.parse(readFileSync(this.lockPath, "utf8")) as { pid?: unknown }).pid; }
    catch { return false; }
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return false;
    try { process.kill(pid, 0); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  }

  async refresh(options: GenerationOptions = {}): Promise<GenerationRef> {
    const release = this.acquireRefreshLock();
    try {
      return this.create(options);
    } finally {
      release();
    }
  }

  rollback(generationId?: string): GenerationRef {
    const pointer = this.current();
    const targetId = generationId ?? pointer?.previous_generation_id;
    if (!targetId) throw new Error("no previous generation is available");
    const target = this.get(targetId);
    verifyGeneration(target);
    atomicWriteJson(this.currentPath, { generation_id: target.id, previous_generation_id: pointer?.generation_id, switched_at: new Date().toISOString() } satisfies CurrentPointer);
    return target;
  }

  status(): DatasetStatus {
    const generation = this.currentGeneration();
    if (!generation) throw new Error("no current dataset generation");
    // Status is also a health surface: never report a generation as usable
    // when one of its immutable files has been truncated or tampered with.
    verifyGeneration(generation);
    let staleness: DatasetStatus["staleness"] = "unknown";
    if (generation.manifest.source_path && existsSync(generation.manifest.source_path)) {
      const sourceTime = statSync(generation.manifest.source_path).mtimeMs;
      const datasetTime = Date.parse(generation.manifest.dataset_updated);
      if (Number.isFinite(datasetTime)) staleness = sourceTime > datasetTime ? "stale" : "fresh";
    }
    return {
      generation_id: generation.id,
      dataset_version: generation.manifest.dataset_version,
      dataset_updated: generation.manifest.dataset_updated,
      normalizer_version: generation.manifest.normalizer_version,
      upstream_commit: generation.manifest.upstream_commit,
      source: generation.manifest.source,
      record_count: generation.manifest.record_count,
      prefecture_count: generation.manifest.prefecture_count,
      staleness,
      checked_at: new Date().toISOString(),
      refresh_available: true
    };
  }
}

export interface RefreshSource {
  sourcePath: string;
  sourceLabel: string;
}

/**
 * Decide what a refresh rebuilds from.
 *
 * An explicit source wins ("fixture" selects the bundled sample). Without
 * one, the current generation's own source is reused. There is deliberately
 * no fallback to the fixture: that would silently replace a nationwide
 * dataset with the 48-row sample.
 */
export function resolveRefreshSource(manager: GenerationManager, options: { explicit?: string; fixturePath?: string } = {}): RefreshSource {
  const explicit = options.explicit?.trim();
  let sourcePath: string | undefined;
  if (explicit === "fixture") sourcePath = resolve(options.fixturePath ?? DEFAULT_FIXTURE);
  else if (explicit) sourcePath = resolve(explicit);
  else sourcePath = manager.currentGeneration()?.manifest.source_path;
  if (!sourcePath) throw new Error("refresh source is not specified: pass --source <path> (or --source fixture for the bundled sample)");
  if (!existsSync(sourcePath)) throw new Error(`refresh source not found: ${sourcePath}`);
  return { sourcePath, sourceLabel: sourcePath.includes("japanese-addresses-v2") ? "japanese-addresses-v2" : "fixture" };
}

export function loadRecordsFromGeneration(ref: GenerationRef): AddressRecord[] {
  verifyGeneration(ref);
  const sqlitePath = join(ref.path, "index.sqlite");
  const db = new Database(sqlitePath, { readonly: true });
  try {
    const rows = db.prepare("SELECT * FROM addresses ORDER BY code, id").all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id), code: String(row.code), prefecture: String(row.prefecture), county: row.county ? String(row.county) : undefined, city: String(row.city), ward: row.ward ? String(row.ward) : undefined, oaza_cho: row.oaza_cho ? String(row.oaza_cho) : undefined, chome: row.chome ? String(row.chome) : undefined, koaza: row.koaza ? String(row.koaza) : undefined, block: row.block ? String(row.block) : undefined, house_number: row.house_number ? String(row.house_number) : undefined, parcel_number: row.parcel_number ? String(row.parcel_number) : undefined, other: row.other ? String(row.other) : undefined, latitude: typeof row.latitude === "number" ? row.latitude : undefined, longitude: typeof row.longitude === "number" ? row.longitude : undefined, rsdt: row.rsdt === 1, dataset_updated: row.dataset_updated ? String(row.dataset_updated) : undefined, machiaza_id: row.machiaza_id ? String(row.machiaza_id) : undefined, source: row.source ? String(row.source) : undefined
    }));
  } finally {
    db.close();
  }
}

export function verifyGeneration(ref: GenerationRef): void {
  if (ref.manifest.generation_id !== ref.id) throw new Error("generation manifest id mismatch");
  if (ref.manifest.normalizer_version !== NORMALIZER_VERSION) throw new Error(`normalizer version mismatch: ${ref.manifest.normalizer_version}`);
  const fileNames = new Set(ref.manifest.files.map((file) => file.path));
  for (const required of ["addresses.json", "rsdt.json", "parcel.json", "stats.json", "index.sqlite"]) {
    if (!fileNames.has(required)) throw new Error(`generation manifest missing required file: ${required}`);
  }
  for (const file of ref.manifest.files) {
    const portablePath = file.path.replaceAll("\\", "/");
    if (!portablePath || portablePath.startsWith("/") || /^[A-Za-z]:/u.test(portablePath) || portablePath.split("/").includes("..")) throw new Error(`generation manifest path is unsafe: ${file.path}`);
    const path = join(ref.path, file.path);
    if (!existsSync(path)) throw new Error(`generation file missing: ${file.path}`);
    const actualSize = statSync(path).size;
    if (actualSize !== file.size) throw new Error(`generation file size mismatch: ${file.path}`);
    if (sha256(path) !== file.sha256) throw new Error(`generation file hash mismatch: ${file.path}`);
  }
  for (const source of ref.manifest.source_files ?? []) {
    if (source.kind !== "residence" && source.kind !== "parcel") throw new Error(`generation source file kind is invalid: ${source.path}`);
    if (!fileNames.has(source.path)) throw new Error(`generation source file is not listed in files: ${source.path}`);
  }
  const sqlitePath = join(ref.path, "index.sqlite");
  if (!existsSync(sqlitePath)) throw new Error(`generation SQLite missing: ${sqlitePath}`);
  const db = new Database(sqlitePath, { readonly: true });
  try {
    const count = Number((db.prepare("SELECT count(*) AS count FROM addresses").get() as { count: number }).count);
    if (count !== ref.manifest.record_count) throw new Error("generation SQLite record count mismatch");
    const prefectureCount = Number((db.prepare("SELECT count(DISTINCT prefecture) AS count FROM addresses").get() as { count: number }).count);
    if (prefectureCount !== ref.manifest.prefecture_count) throw new Error("generation SQLite prefecture count mismatch");
    db.prepare("SELECT count(*) FROM addresses_fts").get();
    // This query exercises the required FTS5 trigram index at startup rather
    // than merely checking that an FTS table with the right name exists.
    db.prepare("SELECT count(*) FROM addresses_fts WHERE addresses_fts MATCH ?").get("広島県");
  } finally { db.close(); }
}

export function createEngineForGeneration(ref: GenerationRef): AddressSearchEngine {
  verifyGeneration(ref);
  return sqliteEngine(join(ref.path, "index.sqlite"), recordFromSqlRow);
}
