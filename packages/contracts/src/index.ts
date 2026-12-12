export const NORMALIZER_VERSION = "1.1.0" as const;
/** Longest accepted search query. Real addresses are far shorter. */
export const MAX_QUERY_LENGTH = 500;
export const SCORE_VERSION = "1.0.0" as const;

export const MATCH_LEVEL_RANK = {
  unmatched: 0,
  prefecture: 1,
  municipality: 2,
  oaza_cho: 3,
  chome: 4,
  koaza: 5,
  block: 6,
  residence: 7,
  place: 7,
  station: 7,
  railway_line: 0,
  parcel: 7
} as const;

export type MatchLevel = keyof typeof MATCH_LEVEL_RANK;
export type PointLevel = MatchLevel;
export type MatchKind = "place" | "railway_line" | "station" | "administrative" | "residence" | "parcel";
export type Confidence = "high" | "medium" | "low";
export type MatchType =
  | "exact"
  | "normalized"
  | "county_omitted"
  | "suffix_preserved_partial"
  | "suffix_omitted"
  | "generic_partial";

export interface AddressComponents {
  prefecture?: string;
  county?: string;
  city?: string;
  ward?: string;
  oaza_cho?: string;
  chome?: string;
  koaza?: string;
  block?: string;
  house_number?: string;
  parcel_number?: string;
  other?: string;
}

export interface AddressRecord extends AddressComponents {
  id: string;
  code: string;
  latitude?: number;
  longitude?: number;
  rsdt?: boolean;
  dataset_updated?: string;
  machiaza_id?: string;
  source?: string;
}

export interface SearchRequest {
  query: string;
  limit?: number;
  include_candidates?: boolean;
}

export interface MatchEvidence {
  field: keyof AddressComponents | "full_address";
  input: string;
  value: string;
  match_type: MatchType;
  tier: number;
}

export interface SearchResult {
  census?: {source:string;key:string;kind:"reference"|"verified"|"unverified"};
  place?: {kind:string;source:string;url:string;area:string;operator:string;source_id:string};
  railway?: {
    type: "station" | "line";
    source: string;
    group?: string;
    lines?: string[];
    operator?: string;
    stations?: Array<{name:string;group:string;coordinates:[number,number]}>;
    geometry?: {type:"Point";coordinates:[number,number]} | {type:"MultiLineString";coordinates:[number,number][][]};
  };
  inferred_from?: "place_name";
  id: string;
  address: string;
  normalized_address: string;
  components: AddressComponents;
  latitude?: number;
  longitude?: number;
  match_level: MatchLevel;
  match_level_rank: number;
  point_level: PointLevel;
  point_level_rank: number;
  match_kind: MatchKind;
  match_score: number;
  score_version: string;
  second_score: number;
  score_gap: number;
  confidence: Confidence;
  matched_terms: MatchEvidence[];
  match_type: MatchType;
  candidate_count: number;
  generation_id?: string;
  dataset_version?: string;
  dataset_updated?: string;
  machiaza_id?: string;
}

export interface SearchResponse {
  query: string;
  normalized_query: string;
  results: SearchResult[];
  candidate_count: number;
  generation_id?: string;
  dataset_version?: string;
}

export interface NormalizeRequest extends SearchRequest {
  kind?: "place" | "railway";
}

export interface NormalizeResponse {
  results: SearchResult[];
  candidate_count: number;
  route: boolean;
  generation_id: string;
  query: string;
  result: SearchResult | null;
}

export interface BatchColumnMapping {
  address?: string;
  prefecture?: string;
  county?: string;
  city?: string;
  ward?: string;
  oaza_cho?: string;
  chome?: string;
  koaza?: string;
  block?: string;
  house_number?: string;
  parcel_number?: string;
}

export type BatchOutputMode = "simple" | "standard" | "full";
export type BatchStatus = "queued" | "running" | "completed" | "failed";

export interface BatchRequest {
  csv?: string;
  encoding?: "utf-8" | "utf-8-bom" | "cp932";
  column_mapping?: BatchColumnMapping;
  output_mode?: BatchOutputMode;
  delimiter?: string;
}

export interface BatchJob {
  id: string;
  status: BatchStatus;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  generation_id: string;
  output_mode: BatchOutputMode;
  encoding: string;
  delimiter?: string;
  column_mapping?: BatchColumnMapping;
  total_rows: number;
  processed_rows: number;
  succeeded_rows: number;
  ambiguous_rows: number;
  unmatched_rows: number;
  error_rows: number;
  error?: string;
}

export type RefreshJobPhase = "loading" | "validated" | "writing" | "verifying" | "completed";

export interface RefreshJob {
  job_id: string;
  status: "running" | "completed" | "failed";
  phase?: RefreshJobPhase;
  progress?: number;
  generation_id?: string;
  error?: string;
}

export interface DatasetStatus {
  coverage?: Record<string, { rows:number; located:number; missing:number }>;
  generation_id: string;
  dataset_version: string;
  dataset_updated?: string;
  normalizer_version: string;
  upstream_commit?: string;
  source: string;
  record_count: number;
  prefecture_count: number;
  staleness: "fresh" | "stale" | "unknown";
  checked_at: string;
  refresh_available: boolean;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  service: string;
  generation_id?: string;
  sqlite: "ok" | "unavailable";
  normalizer_version: string;
  checked_at: string;
  error?: string;
}

export class ContractError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "ContractError";
    this.statusCode = statusCode;
  }
}

export function assertSearchRequest(value: unknown): asserts value is SearchRequest {
  if (!value || typeof value !== "object") throw new ContractError("request body must be an object");
  const request = value as Record<string, unknown>;
  if (typeof request.query !== "string" || request.query.trim() === "") {
    throw new ContractError("query must be a non-empty string");
  }
  if (request.query.length > MAX_QUERY_LENGTH) {
    throw new ContractError(`query must be at most ${MAX_QUERY_LENGTH} characters`);
  }
  if (request.limit !== undefined && (!Number.isInteger(request.limit) || Number(request.limit) < 1 || Number(request.limit) > 100)) {
    throw new ContractError("limit must be an integer between 1 and 100");
  }
}

export interface ReverseRequest {
  latitude: number;
  longitude: number;
  radius_m?: number;
  limit?: number;
}
export interface ReverseResult {
  components?: AddressComponents;
  id: string;
  address: string;
  latitude: number;
  longitude: number;
  distance_m: number;
  point_level: MatchLevel;
}
export interface ReverseResponse {
  latitude: number;
  longitude: number;
  radius_m: number;
  generation_id: string;
  results: ReverseResult[];
}
