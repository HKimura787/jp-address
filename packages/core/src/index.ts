import { resolveReading } from "./readings.js";
import {
  AddressComponents,
  AddressRecord,
  Confidence,
  MATCH_LEVEL_RANK,
  MatchEvidence,
  MatchKind,
  MatchLevel,
  MatchType,
  NORMALIZER_VERSION,
  SCORE_VERSION,
  SearchResponse,
  SearchResult
} from "@jp-address/contracts";

export { MATCH_LEVEL_RANK, NORMALIZER_VERSION, SCORE_VERSION } from "@jp-address/contracts";

const OLD_GLYPH_MAP: Record<string, string> = {
  "髙": "高", "﨑": "崎", "邉": "辺", "邊": "辺", "濵": "浜", "濱": "浜",
  "德": "徳", "栁": "柳", "神": "神", "齋": "斎", "齊": "斉", "福": "福",
  "冨": "富", "榮": "栄", "櫻": "桜", "澤": "沢", "邨": "村", "壽": "寿",
  "廣": "広", "惠": "恵", "國": "国", "圓": "円", "龜": "亀", "鹽": "塩",
  "海": "海", "都": "都", "晴": "晴", "隆": "隆", "猪": "猪", "益": "益",
  "縣": "県", "區": "区", "驛": "駅", "臺": "台", "澁": "渋", "澀": "渋",
  "關": "関", "學": "学", "會": "会", "豐": "豊", "寶": "宝", "萬": "万",
  "龍": "竜", "佛": "仏", "氣": "気", "嶋": "島", "溪": "渓", "條": "条",
  "鐵": "鉄", "廳": "庁", "內": "内", "濟": "済", "總": "総", "龝": "秋",
  "專": "専", "雙": "双", "歲": "歳", "辯": "弁", "當": "当", "鄕": "郷"
};

const OLD_GLYPHS = new RegExp(`[${Object.keys(OLD_GLYPH_MAP).join("")}]`, "gu");

export const TIER_RANK = {
  generic_partial: 1,
  suffix_omitted: 2,
  suffix_preserved_partial: 3,
  county_omitted: 4,
  normalized: 5,
  exact: 6
} as const satisfies Record<MatchType, number>;

const ADMIN_SUFFIXES = ["都", "道", "府", "県", "市", "区", "町", "村", "郡", "丁目"];
const COMPONENT_FIELDS: Array<keyof AddressComponents> = [
  "prefecture",
  "county",
  "city",
  "ward",
  "oaza_cho",
  "chome",
  "koaza",
  "block",
  "house_number",
  "parcel_number",
  "other"
];
const FIELD_LEVEL: Record<keyof AddressComponents, MatchLevel> = {
  prefecture: "prefecture",
  county: "municipality",
  city: "municipality",
  ward: "municipality",
  oaza_cho: "oaza_cho",
  chome: "chome",
  koaza: "koaza",
  block: "block",
  house_number: "residence",
  parcel_number: "parcel",
  other: "oaza_cho"
};

const PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"
] as const;

export interface NormalizedAddress {
  original: string;
  normalized: string;
  tokens: string[];
  numeric_tail?: NumericTail;
}

export interface NumericTail {
  raw: string;
  values: string[];
  /** True when the input used an explicit marker such as 番地/番/号. */
  explicit?: boolean;
  chome?: string;
  block?: string;
  house_number?: string;
  parcel_number?: string;
}

interface Candidate {
  record: AddressRecord;
  evidence: MatchEvidence[];
  matchedTerms: string[];
  ranking: [number, number, number, number, number, number, number, string, string, number];
  score: number;
  truncated: boolean;
  matchLevel: MatchLevel;
  pointLevel: MatchLevel;
  matchKind: MatchKind;
  components: AddressComponents;
  address: string;
}

const KANJI_DIGIT: Record<string, number> = { "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
const KANJI_UNIT: Record<string, number> = { "十": 10, "百": 100, "千": 1000 };

/** Convert a kanji numeral such as "二十三" or "一〇" to Arabic digits. */
function kanjiNumberToArabic(value: string): string {
  if (!/[十百千]/u.test(value)) return [...value].map((character) => KANJI_DIGIT[character]).join("");
  let total = 0;
  let pending = 0;
  let hasPending = false;
  for (const character of value) {
    const unit = KANJI_UNIT[character];
    if (unit === undefined) {
      pending = pending * 10 + KANJI_DIGIT[character]!;
      hasPending = true;
    } else {
      total += (hasPending ? pending : 1) * unit;
      pending = 0;
      hasPending = false;
    }
  }
  return String(total + pending);
}

/** Normalize user text without discarding administrative suffixes. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(OLD_GLYPHS, (character) => OLD_GLYPH_MAP[character] ?? character)
    .replace(/[\u3000\t\r\n]+/g, " ")
    .replace(/[−‐‑‒–—―]/g, "-")
    // The long-vowel mark is a separator only between digits ("1ー2ー3").
    // Elsewhere it is part of a name ("センター") and must be preserved.
    .replace(/(?<=\d)ー(?=\d)/gu, "-")
    // Numbering units are compared in Arabic digits so "二丁目" in the
    // dataset and "2丁目" in a query are the same value. The rule is applied
    // to both sides of every comparison, so it never has to guess whether a
    // particular numeral belongs to a place name.
    .replace(/[〇一二三四五六七八九十百千]+(?=丁目|番地|番|号|条|線)/gu, (numeral) => kanjiNumberToArabic(numeral))
    .replace(/[〜～]/g, "~")
    .replace(/\s*,\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface NormalizeOptions {
  /** Normalized county/city/ward names known to the dataset. */
  adminNames?: ReadonlySet<string>;
  /** Normalized town names that end in a number + 番/号/番地 ("麻布10番"). */
  numberedTownNames?: ReadonlySet<string>;
}

/**
 * Municipality names whose interior contains an administrative suffix
 * character. The suffix heuristic below would cut them in the middle
 * ("四日市" + "市…"), so they are recognised as whole names even when no
 * dataset dictionary is supplied.
 */
const BUILTIN_ADMIN_NAMES: ReadonlySet<string> = new Set([
  "四日市市", "廿日市市", "野々市市", "大町市", "十日町市", "大村市", "田村市", "羽村市", "東村山市", "武蔵村山市",
  "蒲郡市", "小郡市", "大和郡山市", "余市町", "余市郡", "上市町", "下市町", "大町町", "玉村町", "村田町",
  "東村山郡", "西村山郡", "北村山郡", "田村郡", "中村区"
]);

function longestAdminPrefix(text: string, names: ReadonlySet<string> | undefined): string | undefined {
  if (!names || names.size === 0) return undefined;
  for (let length = Math.min(text.length, 12); length >= 2; length -= 1) {
    const candidate = text.slice(0, length);
    if (names.has(candidate)) return candidate;
  }
  return undefined;
}

interface ExtractedTail {
  /** Tail text exactly as it appears at the end of the normalized input. */
  source: string;
  /** Hyphen-separated canonical form, e.g. "1丁目2-3". */
  canonical: string;
  explicit: boolean;
}

/** Rewrite 番地/番/号/の notation to the hyphenated form, or reject it. */
function canonicalTail(source: string): ExtractedTail | undefined {
  const explicit = /[番号]/u.test(source);
  const canonical = source
    .replace(/番地の?|番の?/gu, "-")
    .replace(/(?<=\d)の(?=\d)/gu, "-")
    // "5号10" is two numbers; only a closing 号 is dropped.
    .replace(/号(?=\d)/gu, "-")
    .replace(/号/gu, "")
    .replace(/丁目-/u, "丁目")
    .replace(/-+/gu, "-")
    .replace(/-$/u, "");
  const valid = /^\d+丁目\d+(?:-\d+){0,2}$/u.test(canonical)
    || /^\d+(?:-\d+){1,3}$/u.test(canonical)
    // A lone number is only an address number when the user said so
    // ("100番地"); a bare trailing digit is more likely part of a name.
    || (explicit && /^\d+$/u.test(canonical));
  return valid ? { source, canonical, explicit } : undefined;
}

const MAX_TOWN_NAME_LENGTH = 16;

/** Last (and, at that position, longest) known numbered town name in the text. */
function findNumberedTownName(text: string, names: ReadonlySet<string> | undefined): { start: number; end: number } | undefined {
  if (!names || names.size === 0) return undefined;
  for (let end = text.length; end > 0; end -= 1) {
    for (let start = Math.max(0, end - MAX_TOWN_NAME_LENGTH); start < end; start += 1) {
      if (names.has(text.slice(start, end))) return { start, end };
    }
  }
  return undefined;
}

/**
 * Index just past a known town name that reaches into the numeric tail
 * ("麻布10番", "千町1号"). Those digits belong to the name, not to the address
 * number, so the tail may only start after it.
 */
function protectedNameEnd(normalized: string, tailStart: number, names: ReadonlySet<string> | undefined): number {
  if (!names || names.size === 0) return tailStart;
  for (let end = normalized.length; end > tailStart; end -= 1) {
    for (let start = Math.max(0, end - MAX_TOWN_NAME_LENGTH); start < tailStart; start += 1) {
      if (names.has(normalized.slice(start, end))) return end;
    }
  }
  return tailStart;
}

/**
 * Find the address-number tail and rewrite 番地/番/号/の notation to the
 * hyphenated form. "1丁目2番3号" and "1丁目2-3" are the same address.
 */
function extractNumericTail(normalized: string, numberedTownNames?: ReadonlySet<string>): ExtractedTail | undefined {
  const match = /\d[\d\-丁目番地号の]*$/u.exec(normalized);
  if (!match) return undefined;
  let start = protectedNameEnd(normalized, match.index, numberedTownNames);
  while (start < normalized.length) {
    // The tail is a suffix of the query, so candidates only ever get shorter.
    while (start < normalized.length && !/\d/u.test(normalized[start])) start += 1;
    const source = normalized.slice(start);
    if (!source) return undefined;
    const tail = canonicalTail(source);
    if (tail) return tail;
    // Not an address number as a whole ("10番2丁目3-4"): the leading unit
    // belongs to the name, so retry after it.
    const unit = /^\d+(?:丁目|番地|番|号|の)/u.exec(source);
    if (!unit) return undefined;
    start += unit[0].length;
  }
  return undefined;
}

function addressText(value: string): string {
  const text = normalizeText(value)
    .replace(/^(?:〒\s*)?\d{3}-?\d{4}(?!\d)\s*/u, "")
    .replace(/(\d丁目)\s+(?=\d)/gu, "$1");
  // Require an address number before treating a trailing building or unit
  // as separate input. A further hyphenated component remains a branch.
  const number = /(?:\d+(?:丁目|番地?の?|-|の))+\d+号?/u.exec(text);
  if (!number) return resolveReading(text);
  const end = number.index + number[0].length;
  const rest = text.slice(end);
  // A second explicit address is not a building name.
  const tail = rest.trimStart();
  if (PREFECTURES.some(pref => tail.startsWith(pref)) || /^[^\s\d-]{1,10}(?:市|区|郡)(?:$|\s|.+(?:市|区|町|村))/u.test(tail)) return "";
  const separate = /^\s+[^\d\s-]/u.test(rest);
  const unit = (/^\s/u.test(rest) || number[0].endsWith("号")) && /^\s*\d+(?:階|[Ff]|号室)$/u.test(rest);
  const building = /^(?![\d\s-])\S*?(?:ビル|マンション|ハイツ|アパート|タワー|コーポ|レジデンス|号室|本庁舎|別館)/u.test(rest);
  const address = separate || unit || building ? text.slice(0, end) : text;
  return resolveReading(address);
}

export function normalizeAddress(value: string, options: NormalizeOptions = {}): NormalizedAddress {
  const normalized = addressText(value);
  // Keep the numeric tail as an independent query term. This lets the same
  // administrative parser work for both "西新宿1-2-3" and a spaced
  // "西新宿 1-2-3" without making the town name itself unmatchable.
  const tail = extractNumericTail(normalized, options.numberedTownNames);
  const administrativeText = tail
    ? normalized.slice(0, normalized.length - tail.source.length).trim()
    : normalized;
  const split = (text: string): string[] => text.split(/[ ,、]+/u).filter(Boolean);
  // A numbered town name is one token; the suffix heuristic would otherwise
  // cut "千町1号" into "千町" + "1号".
  const town = findNumberedTownName(administrativeText, options.numberedTownNames);
  const tokens = town
    ? [
        ...splitAdministrativeToken(split(administrativeText.slice(0, town.start)), options.adminNames),
        administrativeText.slice(town.start, town.end),
        ...split(administrativeText.slice(town.end))
      ]
    : splitAdministrativeToken(split(administrativeText), options.adminNames);
  // A standalone 丁目 is an administrative token, not a house number.
  const last = tokens.at(-1)?.match(/^(.*[^0-9])(\d+丁目)$/u);
  if (!tail && last) tokens.splice(-1, 1, last[1], last[2]);
  return {
    original: value,
    normalized,
    tokens,
    numeric_tail: tail ? parseNumericTail(tail.source) : undefined
  };
}

function splitAdministrativeToken(parts: string[], adminNames?: ReadonlySet<string>): string[] {
  const result: string[] = [];
  for (const part of parts) {
    let remainder = part;
    const pref = PREFECTURES.find((candidate) => remainder.startsWith(candidate));
    if (pref && remainder !== pref) {
      result.push(pref);
      remainder = remainder.slice(pref.length);
    } else if (pref) {
      result.push(pref);
      remainder = "";
    }
    // County, city and ward: prefer whole names known to the dataset (or the
    // built-in exception list) over the suffix heuristic, which cannot tell
    // "四日市市" from "四日市" + "市…".
    // The dataset dictionary is consulted only for the leading
    // county/city/ward positions so a town name is never cut by it.
    let depth = 0;
    while (remainder) {
      const known = (depth < 3 ? longestAdminPrefix(remainder, adminNames) : undefined) ?? longestAdminPrefix(remainder, BUILTIN_ADMIN_NAMES);
      depth += 1;
      if (known) {
        result.push(known);
        remainder = remainder.slice(known.length);
        continue;
      }
      // Split only a non-terminal administrative suffix. A terminal suffix is
      // kept whole, so "高原町" never degrades to "高原". Requiring one
      // character before the suffix also keeps names such as "市川市" intact.
      const boundary = /^(.+?(?:郡|市|区|町|村))(?=.+)/u.exec(remainder);
      if (!boundary) {
        result.push(remainder);
        break;
      }
      result.push(boundary[1]);
      remainder = remainder.slice(boundary[1].length);
    }
  }
  return result;
}

export function parseNumericTail(value: string): NumericTail {
  const normalizedValue = normalizeText(value);
  const extracted = extractNumericTail(normalizedValue);
  const raw = extracted && extracted.source === normalizedValue ? extracted.canonical : normalizedValue;
  const explicitChome = /^(\d+)丁目(.+)$/u.exec(raw);
  const values = explicitChome
    ? [explicitChome[1], ...explicitChome[2].split("-").filter(Boolean)]
    : raw.split("-").filter(Boolean);
  const numeric: NumericTail = { raw, values };
  if (extracted?.explicit) numeric.explicit = true;
  if (explicitChome) {
    numeric.chome = `${values[0]}丁目`;
    if (values.length === 2) numeric.block = values[1];
    else if (values.length >= 3) {
      numeric.block = values[1];
      numeric.house_number = values.slice(2).join("-");
    }
  } else if (values.length >= 3) {
    numeric.chome = `${values[0]}丁目`;
    numeric.block = values[1];
    numeric.house_number = values.slice(2).join("-");
  } else if (values.length >= 1) {
    numeric.parcel_number = values.join("-");
  }
  return numeric;
}

export function removeAdministrativeSuffix(value: string): string {
  return normalizeText(value).replace(/(?:都|道|府|県|市|区|町|村|郡|丁目)$/u, "");
}

export function asComponents(record: AddressRecord): AddressComponents {
  const components: AddressComponents = {};
  for (const field of COMPONENT_FIELDS) {
    const value = record[field];
    if (typeof value === "string" && value !== "") components[field] = value;
  }
  return components;
}

export function formatAddress(record: AddressRecord, components = asComponents(record)): string {
  const values = [
    components.prefecture,
    components.county,
    components.city,
    components.ward,
    components.oaza_cho,
    components.chome,
    components.koaza
  ].filter((value): value is string => Boolean(value));

  // Numeric address components are not independent administrative tokens:
  // joining them without delimiters changes the meaning ("2丁目8-1" would
  // become "2丁目81"). Keep the standard residence notation intact. A
  // residence interpretation takes precedence over a parcel value when a
  // row exposes both systems; the parcel candidate is emitted separately by
  // candidateRecords().
  let numeric = components.block ?? "";
  if (components.house_number) numeric += `${components.block ? "-" : ""}${components.house_number}`;
  if (!components.house_number && components.parcel_number) {
    numeric += components.parcel_number;
  }
  if (numeric) values.push(numeric);
  if (components.other) values.push(components.other);
  return values.join("");
}

function isSuffixPreserved(term: string, value: string): boolean {
  return ADMIN_SUFFIXES.some((suffix) => term.endsWith(suffix) && value.includes(term));
}

function hasAdministrativeSuffix(term: string): boolean {
  return ADMIN_SUFFIXES.some((suffix) => term.endsWith(suffix));
}

function fieldMatch(term: string, value: string, field: keyof AddressComponents, record: AddressRecord): { type: MatchType; tier: number } | null {
  const input = normalizeText(term);
  const candidate = normalizeText(value);
  if (!input || !candidate) return null;
  if (candidate === input) return { type: "exact", tier: TIER_RANK.exact };
  if (field === "chome" || /^\d+丁目$/u.test(input)) return null;
  if (candidate.normalize("NFKC") === input.normalize("NFKC")) return { type: "normalized", tier: TIER_RANK.normalized };
  if (field === "city" && candidate.includes(input) && isSuffixPreserved(input, candidate)) {
    return { type: "suffix_preserved_partial", tier: TIER_RANK.suffix_preserved_partial };
  }
  if (candidate.includes(input)) {
    if (!hasAdministrativeSuffix(input) && hasAdministrativeSuffix(candidate)) {
      return { type: "suffix_omitted", tier: TIER_RANK.suffix_omitted };
    }
    if (field === "county" || field === "city") return { type: "county_omitted", tier: TIER_RANK.county_omitted };
    return { type: "generic_partial", tier: TIER_RANK.generic_partial };
  }
  const inputWithoutSuffix = removeAdministrativeSuffix(input);
  const candidateWithoutSuffix = removeAdministrativeSuffix(candidate);
  if (inputWithoutSuffix.length >= 2 && candidateWithoutSuffix.includes(inputWithoutSuffix)) {
    // A query such as "高原" can match "高原町", but must rank below the
    // suffix-preserving query "高原町".
    return { type: "suffix_omitted", tier: TIER_RANK.suffix_omitted };
  }
  // A county may be omitted in common Japanese addresses. This is only a
  // weaker rescue tier and never outranks an explicit suffix match.
  if (field === "city" && record.county && candidateWithoutSuffix.includes(inputWithoutSuffix) && inputWithoutSuffix.length >= 2) {
    return { type: "county_omitted", tier: TIER_RANK.county_omitted };
  }
  return null;
}

function queryTerms(normalized: NormalizedAddress): string[] {
  const terms = [...normalized.tokens];
  if (normalized.numeric_tail && !terms.includes(normalized.numeric_tail.raw)) terms.push(normalized.numeric_tail.raw);
  // When there are no spaces, expose the numeric-free administrative portion
  // while retaining the unsplit original term for exact comparisons.
  if (terms.length === 1) {
    const pref = PREFECTURES.find((candidate) => terms[0].startsWith(candidate));
    if (pref && terms[0].length > pref.length) terms.push(pref, terms[0].slice(pref.length));
  }
  return [...new Set(terms.filter(Boolean))];
}

function levelFromEvidence(evidence: MatchEvidence[]): MatchLevel {
  let level: MatchLevel = "unmatched";
  for (const item of evidence) {
    if (item.field === "full_address") continue;
    const candidate = FIELD_LEVEL[item.field];
    if (MATCH_LEVEL_RANK[candidate] > MATCH_LEVEL_RANK[level]) level = candidate;
  }
  return level;
}

// An individual point cannot stand in for a town or block. Only copy input
// numbers to the display address when a compatible representative row exists.
function resolvedComponents(record: AddressRecord, level: MatchLevel, evidence: MatchEvidence[], tail?: NumericTail) {
  const components = asComponents(record);
  let truncated = false;
  // County, city and ward share one public rank, but a city match alone
  // cannot establish a particular ward within that city.
  const lastMunicipality = level === "municipality"
    ? evidence.some(item => item.field === "ward") ? "ward" : evidence.some(item => item.field === "city") ? "city" : "county"
    : undefined;
  for (const field of COMPONENT_FIELDS) {
    const moreSpecific = lastMunicipality && COMPONENT_FIELDS.indexOf(field) > COMPONENT_FIELDS.indexOf(lastMunicipality);
    if (components[field] && (moreSpecific || MATCH_LEVEL_RANK[FIELD_LEVEL[field]] > MATCH_LEVEL_RANK[level])) {
      delete components[field];
      truncated = true;
    }
  }
  if (!truncated && tail && record.rsdt && !record.block && !record.house_number && tail.values.length >= 2) {
    components.chome ??= tail.chome;
    components.block = tail.block ?? tail.values[0];
    components.house_number = tail.house_number ?? (tail.chome ? undefined : tail.values[1]);
  }
  const point = !truncated && record.latitude !== undefined && record.longitude !== undefined ? level : "unmatched";
  return { components, point, truncated };
}

function matchKind(record: AddressRecord): MatchKind {
  if (record.rsdt || record.house_number) return "residence";
  if (record.parcel_number) return "parcel";
  return "administrative";
}

function numericEvidence(record: AddressRecord, tail: NumericTail): MatchEvidence[] {
  const evidence: MatchEvidence[] = [];
  function match(field: keyof AddressComponents, value: string | undefined, type: MatchType = "exact"): boolean {
    const actual = record[field];
    if (!actual || !value || normalizeText(actual) !== normalizeText(value)) return false;
    evidence.push({ field, input: tail.raw, value: actual, match_type: type, tier: TIER_RANK[type] });
    return true;
  }
  if ((record.rsdt || (record.chome && !record.parcel_number)) && tail.values.length >= 2) {
    if (record.chome && !tail.chome) return evidence;
    if (tail.chome && !match("chome", tail.chome)) return evidence;
    if (!match("block", tail.block ?? tail.values[0])) return evidence;
    match("house_number", tail.house_number ?? (tail.chome ? undefined : tail.values[1]));
  } else if (!record.rsdt && record.parcel_number) {
    if (tail.chome && record.chome && !match("chome", tail.chome)) return evidence;
    const number = tail.chome && record.chome ? tail.values.slice(1).join("-") : tail.raw;
    match("parcel_number", number, tail.values.length === 1 && tail.explicit ? "exact" : "normalized");
  }
  return evidence;
}

function makeCandidate(record: AddressRecord, normalized: NormalizedAddress, terms: string[], ordinal: number, standaloneChome?: string): Candidate | null {
  const evidence: MatchEvidence[] = [];
  const matchedTerms = new Set<string>();
  for (const term of terms) {
    // The address number is matched only by numericEvidence(), against the
    // number fields it denotes. As a free term, "1" from "1番地" would equal
    // any unrelated block or house number.
    if (term === normalized.numeric_tail?.raw || term === standaloneChome) continue;
    let best: MatchEvidence | undefined;
    for (const field of COMPONENT_FIELDS) {
      if (field === "chome" || field === "block" || field === "house_number" || field === "parcel_number") continue;
      const value = record[field];
      if (typeof value !== "string") continue;
      const match = fieldMatch(term, value, field, record);
      if (!match || (best && best.tier >= match.tier)) continue;
      best = { field, input: term, value, match_type: match.type, tier: match.tier };
    }
    if (best) {
      evidence.push(best);
      matchedTerms.add(term);
    }
  }
  // A matching prefecture alone does not tie a number to a town.
  const tail = normalized.numeric_tail;
  const context = record.koaza ? "koaza" : record.oaza_cho ? "oaza_cho" : record.ward ? "ward" : "city";
  const compatible = normalized.tokens.every(term => term === standaloneChome || matchedTerms.has(term));
  // A repeated small locality name is insufficient to identify its parent
  // town. An exact full address has already been checked separately.
  const supportedTown = !record.koaza || !record.oaza_cho || evidence.some(item => item.field === "oaza_cho" && item.match_type === "exact");
  const local = compatible && supportedTown && evidence.some(item => item.field === context && item.match_type === "exact");
  if (standaloneChome && local && record.chome && normalizeText(record.chome) === standaloneChome) {
    evidence.push({ field: "chome", input: standaloneChome, value: record.chome, match_type: "exact", tier: TIER_RANK.exact });
    matchedTerms.add(standaloneChome);
  }
  if (tail && local) {
    const numbers = numericEvidence(record, tail);
    evidence.push(...numbers);
    const lastField = numbers.at(-1)?.field;
    if (lastField === "house_number" || lastField === "parcel_number" || (lastField === "block" && tail.chome && !tail.house_number)) {
      matchedTerms.add(tail.raw);
    }
  }
  if (evidence.length === 0) return null;

  return scoreCandidate(record, terms, evidence, matchedTerms, ordinal, compatible && supportedTown, local ? tail : undefined);
}

function scoreCandidate(
  record: AddressRecord, terms: string[], evidence: MatchEvidence[], matchedTerms: Set<string>,
  ordinal: number, compatible: boolean, tail?: NumericTail
): Candidate {
  const uniqueMatched = matchedTerms.size;
  const coverage = terms.length === 0 ? 0 : uniqueMatched / terms.length;
  const minTier = Math.min(...evidence.map((item) => item.tier));
  const sumTier = evidence.reduce((sum, item) => sum + item.tier, 0);
  const administrativeFields = evidence.filter((item) => ["prefecture", "county", "city", "ward", "oaza_cho"].includes(item.field)).length;
  const consistency = evidence.length === 0 ? 0 : administrativeFields / Math.max(1, evidence.length);
  const sequential = terms.length > 1 && evidence.every((item, index) => index === 0 || terms[index] === item.input) ? 1 : 0;
  const level = levelFromEvidence(evidence);
  const { components, point, truncated } = resolvedComponents(record, level, evidence, tail);
  const kind = matchKind(record);
  const kindOrder = kind === "residence" ? 0 : kind === "parcel" ? 1 : 2;
  const depth = MATCH_LEVEL_RANK[level];
  // Public score is deliberately separate from this tuple. Tier is first in
  // the tuple after coverage, so a suffix-preserving match can never be
  // reversed by a cosmetic phrase-order bonus.
  const ranking: Candidate["ranking"] = [
    coverage,
    minTier,
    sumTier,
    consistency,
    sequential,
    depth,
    truncated ? 0 : 1,
    String(record.code ?? "999999999"),
    String(record.id ?? ordinal),
    -kindOrder
  ];
  const tierScore = minTier / TIER_RANK.exact;
  // Keep the public score monotone with the ranking tuple's first two
  // dimensions. Coverage and match tier must dominate cosmetic phrase order
  // and administrative-field consistency; otherwise a less complete
  // candidate can report a larger score than the candidate ranked above it.
  const score = clamp01(0.50 * coverage + 0.40 * tierScore + 0.05 * consistency + 0.03 * sequential + 0.02 * (depth / 7));
  return {
    record,
    evidence,
    matchedTerms: [...matchedTerms],
    ranking,
    score,
    truncated,
    matchLevel: level,
    pointLevel: compatible ? point : "unmatched",
    matchKind: kind,
    components,
    address: formatAddress(record, components)
  };
}

function candidateRecords(record: AddressRecord, normalized: NormalizedAddress): AddressRecord[] {
  const tail = normalized.numeric_tail;
  // A row can carry both address systems. Return two interpretations for a
  // numeric tail instead of silently discarding the parcel alternative. Both
  // variants keep the source id/code so the deterministic match_kind tie-break
  // can put residence before parcel.
  if (tail && (tail.values.length >= 2 || tail.explicit) && record.rsdt && record.parcel_number) {
    return [{ ...record, parcel_number: undefined }, { ...record, rsdt: false, house_number: undefined, block: undefined }];
  }
  return [record];
}

function compareTuple(a: Candidate["ranking"], b: Candidate["ranking"], length: number = a.length): number {
  for (let i = 0; i < length; i += 1) {
    if (a[i] === b[i]) continue;
    if (typeof a[i] === "number" && typeof b[i] === "number") return Number(b[i]) - Number(a[i]);
    return String(a[i]).localeCompare(String(b[i]), "ja");
  }
  return 0;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(6))));
}

function confidenceFor(score: number, gap: number): Confidence {
  if (score >= 0.9 && gap >= 0.15) return "high";
  if (score >= 0.7 && gap >= 0.05) return "medium";
  return "low";
}

function publicResult(candidate: Candidate, secondScore: number, count: number, generationId?: string, datasetVersion?: string): SearchResult {
  const gap = clamp01(Math.max(0, candidate.score - secondScore));
  // Expose the weakest contributing tier so callers can see when an otherwise
  // exact prefecture match relied on a suffix-preserving partial town match.
  const matchType = candidate.evidence.reduce<MatchType>((weakest, item) => (TIER_RANK[item.match_type] < TIER_RANK[weakest] ? item.match_type : weakest), "exact");
  return {
    id: candidate.record.id,
    address: candidate.address,
    normalized_address: normalizeText(candidate.address),
    components: candidate.components,
    latitude: candidate.pointLevel === "unmatched" ? undefined : candidate.record.latitude,
    longitude: candidate.pointLevel === "unmatched" ? undefined : candidate.record.longitude,
    match_level: candidate.matchLevel,
    match_level_rank: MATCH_LEVEL_RANK[candidate.matchLevel],
    point_level: candidate.pointLevel,
    point_level_rank: MATCH_LEVEL_RANK[candidate.pointLevel],
    match_kind: candidate.matchKind,
    match_score: candidate.score,
    score_version: SCORE_VERSION,
    second_score: secondScore,
    score_gap: gap,
    confidence: candidate.truncated || candidate.ranking[0] < 1 ? "low" : confidenceFor(candidate.score, gap),
    matched_terms: candidate.evidence,
    match_type: matchType,
    candidate_count: count,
    generation_id: generationId,
    dataset_version: datasetVersion,
    dataset_updated: candidate.record.dataset_updated,
    machiaza_id: candidate.record.machiaza_id
  };
}

export interface SearchOptions {
  limit?: number;
  generationId?: string;
  datasetVersion?: string;
}

/** Collect the normalized county/city/ward names used to split queries. */
export function collectAdminNames(records: Iterable<Pick<AddressRecord, "county" | "city" | "ward">>): Set<string> {
  const names = new Set<string>();
  for (const record of records) {
    for (const value of [record.county, record.city, record.ward]) {
      if (typeof value !== "string" || value === "") continue;
      const name = normalizeText(value);
      if (name.length >= 2) names.add(name);
    }
  }
  return names;
}

/** Town names whose own spelling ends in a number + 番/号/番地. */
export function collectNumberedTownNames(records: Iterable<Pick<AddressRecord, "oaza_cho" | "koaza">>): Set<string> {
  const names = new Set<string>();
  for (const record of records) {
    for (const value of [record.oaza_cho, record.koaza]) {
      if (!value) continue;
      const name = normalizeText(value);
      if (name.length <= MAX_TOWN_NAME_LENGTH && /\d(?:番地|番|号)$/u.test(name)) names.add(name);
    }
  }
  return names;
}

interface SearchSource extends NormalizeOptions {
  exact?(address: string): Iterable<AddressRecord>;
  lookup(terms: readonly string[], accepts?: (row: AddressRecord) => boolean): Iterable<AddressRecord>;
}

// Only explicitly recognized endings opt into inference. A partial town
// name, an arbitrary trailing noun, or a reordered municipality is unsafe.
const PLACE_NAME_SUFFIX = /(?:商店街振興組合|商店街|商店会|商工会|繁栄会|自治会館|町内会館|自治会|町内会|公民館|集会所)$/u;

export function isPlaceName(query: string): boolean {
  return PLACE_NAME_SUFFIX.test(addressText(query));
}

function townEvidence(record: AddressRecord, stem: string): MatchEvidence[] | undefined {
  if (!record.oaza_cho) return;
  const town = normalizeText(record.oaza_cho);
  if (!town || !stem.endsWith(town)) return;
  let prefix = stem.slice(0, -town.length);
  const evidence: MatchEvidence[] = [
    { field: "oaza_cho", value: record.oaza_cho, input: town, match_type: "normalized", tier: TIER_RANK.normalized }
  ];
  for (const field of ["ward", "city", "county", "prefecture"] as const) {
    const value = record[field];
    if (!prefix || !value) continue;
    const input = normalizeText(value);
    if (!prefix.endsWith(input)) continue;
    evidence.unshift({ field, value, input, match_type: "exact", tier: TIER_RANK.exact });
    prefix = prefix.slice(0, -input.length);
  }
  return prefix ? undefined : evidence;
}

// Collapse different houses in one town before counting ambiguous towns.
// A house can establish that a town exists but cannot supply its center.
function placeNameTowns(rows: Iterable<AddressRecord>, stem: string, full: string) {
  const towns = new Map<string, Candidate>();
  const conflicts = new Set<string>();
  let inferred = true;
  for (const row of rows) {
    // A registered literal name takes precedence over the shorter reading.
    const literal = townEvidence(row, full);
    if (literal && inferred) {
      towns.clear();
      conflicts.clear();
      inferred = false;
    }
    const evidence = literal ?? (inferred ? townEvidence(row, stem) : undefined);
    if (!evidence) continue;
    if (literal) {
      const town = evidence[evidence.length - 1];
      town.match_type = "exact";
      town.tier = TIER_RANK.exact;
    }
    const key = JSON.stringify([row.prefecture, row.county, row.city, row.ward, row.oaza_cho]);
    const hasDetail = row.chome || row.koaza || row.block || row.house_number || row.parcel_number || row.other;
    let representative = !hasDetail && row.latitude !== undefined && row.longitude !== undefined;
    const previous = towns.get(key);
    if (previous) {
      const hasPoint = previous.pointLevel === "oaza_cho";
      if (representative && hasPoint && (row.latitude !== previous.record.latitude || row.longitude !== previous.record.longitude)) {
        conflicts.add(key);
        representative = false;
      } else if (conflicts.has(key)) continue;
      else if (representative === hasPoint ? row.id >= previous.record.id : hasPoint) continue;
    }
    const { id, code, prefecture, county, city, ward, oaza_cho, dataset_updated } = row;
    const record: AddressRecord = { id, code, prefecture, county, city, ward, oaza_cho, dataset_updated };
    if (representative) {
      record.latitude = row.latitude;
      record.longitude = row.longitude;
      record.machiaza_id = row.machiaza_id;
    }
    const terms = evidence.map(item => item.input);
    towns.set(key, scoreCandidate(record, terms, evidence, new Set(terms), towns.size, true));
  }
  return { inferred, towns: [...towns.values()].sort((a, b) => compareTuple(a.ranking, b.ranking)) };
}

// An explicit administrative unit constrains every candidate, not just
// its score. A standalone 町 or 村 may instead be a town-name suffix.
function administrativeFilter(tokens: string[], names: ReadonlySet<string>) {
  const prefecture = tokens.find(token => PREFECTURES.some(name => name === token));
  const county = tokens.find(token => /^.+郡$/u.test(token));
  const city = tokens.find((token, i) => /^.+市$/u.test(token)
    || (/^.+[町村]$/u.test(token) && (county || (names.has(token) && i < tokens.length - 1))));
  const ward = tokens.find(token => /^.+区$/u.test(token));
  return (row: AddressRecord) => {
    if (prefecture && normalizeText(row.prefecture ?? "") !== prefecture) return false;
    if (county && (!row.county || normalizeText(row.county) !== county)) return false;
    if (!city && !ward) return true;
    const municipality = normalizeText(row.city ?? "");
    // Some imports store designated city + ward in the same city column.
    if (city && municipality !== city && !(municipality.startsWith(city) && municipality.endsWith("区"))) return false;
    return !ward || (row.ward ? normalizeText(row.ward) === ward : municipality === ward || municipality.endsWith("市" + ward));
  };
}

function conflictingLocation(a: Candidate, b: Candidate): boolean {
  // A representative can retain user-supplied numbers for display. Only
  // compare the registered components down to the verified match level.
  for (const field of COMPONENT_FIELDS) {
    if (MATCH_LEVEL_RANK[FIELD_LEVEL[field]] <= MATCH_LEVEL_RANK[a.matchLevel]
      && a.components[field] !== b.components[field]) return true;
  }
  return a.pointLevel !== "unmatched" && b.pointLevel !== "unmatched" &&
    (a.record.latitude !== b.record.latitude || a.record.longitude !== b.record.longitude);
}

export class AddressSearchEngine {
  readonly records: readonly AddressRecord[];
  private readonly adminNames: ReadonlySet<string>;
  private readonly numberedTownNames: ReadonlySet<string>;

  constructor(records: readonly AddressRecord[], private readonly source?: SearchSource) {
    this.records = records;
    this.adminNames = source?.adminNames ?? collectAdminNames(records);
    this.numberedTownNames = source?.numberedTownNames ?? collectNumberedTownNames(records);
  }

  search(query: string, options: SearchOptions = {}): SearchResponse {
    return this.rank(normalizeAddress(query, this.dictionaries()), options);
  }

  private dictionaries(): NormalizeOptions {
    return { adminNames: this.adminNames, numberedTownNames: this.numberedTownNames };
  }

  // Match the complete registered text before interpreting 町 or 区 inside
  // a town name as a municipal boundary. Never use an FTS hit alone as proof.
  private registered(normalized: NormalizedAddress, options: SearchOptions, limit: number, autoSelect: boolean): SearchResponse | undefined {
    const address = normalized.normalized.replace(/\s+/gu, "");
    if (!PREFECTURES.some(pref => address.startsWith(pref) && address.length > pref.length)) return;
    const rows = this.source?.exact?.(address) ?? this.source?.lookup([address]) ?? this.records;
    const matches: Candidate[] = [];
    let count = 0;
    for (const row of rows) {
      // Individual numbers require the residence/parcel interpretations below.
      if (row.block || row.house_number || row.parcel_number || (!row.oaza_cho && !row.koaza)) continue;
      if (normalizeText(formatAddress(row)).replace(/\s+/gu, "") !== address) continue;
      const evidence: MatchEvidence[] = [];
      for (const field of COMPONENT_FIELDS) {
        const value = row[field];
        if (value) evidence.push({ field, value, input: normalizeText(value), match_type: "exact", tier: TIER_RANK.exact });
      }
      const terms = evidence.map(item => item.input);
      const candidate = scoreCandidate(row, terms, evidence, new Set(terms), count++, true);
      matches.push(candidate);
      matches.sort((a, b) => compareTuple(a.ranking, b.ranking));
      if (matches.length > limit) matches.pop();
    }
    if (!count) return;
    const results = matches.map(candidate => {
      const result = publicResult(candidate, count > 1 ? candidate.score : 0, count, options.generationId, options.datasetVersion);
      if (autoSelect && count > 1) {
        result.latitude = result.longitude = undefined;
        result.point_level = "unmatched";
        result.point_level_rank = MATCH_LEVEL_RANK.unmatched;
        result.confidence = "low";
      }
      return result;
    });
    return { query: normalized.original, normalized_query: normalized.normalized, results, candidate_count: count,
      generation_id: options.generationId, dataset_version: options.datasetVersion };
  }

  private rank(normalized: NormalizedAddress, options: SearchOptions, autoSelect = false): SearchResponse {
    const query = normalized.original;
    if (!normalized.normalized) {
      return { query, normalized_query: "", results: [], candidate_count: 0, generation_id: options.generationId, dataset_version: options.datasetVersion };
    }
    const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 20)));
    const suffix = normalized.normalized.match(PLACE_NAME_SUFFIX);
    if (suffix) {
      const stem = normalized.normalized.slice(0, suffix.index).replace(/\s+/gu, "");
      const word = normalizeAddress(stem, this.dictionaries()).tokens.at(-1) ?? suffix[0];
      const rows = this.source?.lookup([word]) ?? this.records;
      const { towns, inferred } = placeNameTowns(rows, stem, stem + suffix[0]);
      const results = towns.slice(0, limit).map((town): SearchResult => {
        const result = publicResult(town, towns[1]?.score ?? 0, towns.length, options.generationId, options.datasetVersion);
        if (!inferred) return result;
        return {
          ...result, inferred_from: "place_name",
          confidence: towns.length === 1 && town.pointLevel === "oaza_cho" ? "medium" : "low"
        };
      });
      return { query, normalized_query: normalized.normalized, results, candidate_count: towns.length,
        generation_id: options.generationId, dataset_version: options.datasetVersion };
    }
    const registered = this.registered(normalized, options, limit, autoSelect);
    if (registered) return registered;
    const terms = queryTerms(normalized);
    // Keep the runner-up even for normalize(). The score gap depends on it.
    const keep = Math.max(2, limit);
    const candidates: Candidate[] = [];
    let count = 0;
    let ordinal = 0;
    const standaloneChome = normalized.tokens.find(term => /^\d+丁目$/u.test(term));
    const words = terms.filter(term => term !== normalized.numeric_tail?.raw && term !== standaloneChome);
    const accepts = administrativeFilter(normalized.tokens, this.adminNames);
    const rows = words.length ? this.source?.lookup(words, accepts) ?? this.records : [];
    let ambiguous = false;
    for (const row of rows) {
      if (!accepts(row)) continue;
      for (const variant of candidateRecords(row, normalized)) {
        const candidate = makeCandidate(variant, normalized, terms, ordinal++, standaloneChome);
        if (!candidate) continue;
        count++;
        if (autoSelect && candidates.length > 0) {
          // Compare evidence before the representative-point and ID
          // tie-breaks. An equal town may occur after many duplicate rows.
          const best = candidates[0];
          const order = compareTuple(candidate.ranking, best.ranking, 6);
          if (order < 0) ambiguous = false;
          if (order === 0 && conflictingLocation(candidate, best)) ambiguous = true;
        }
        if (candidates.length === keep && compareTuple(candidate.ranking, candidates[keep - 1].ranking) >= 0) continue;
        let position = candidates.length;
        while (position && compareTuple(candidate.ranking, candidates[position - 1].ranking) < 0) position--;
        candidates.splice(position, 0, candidate);
        if (candidates.length > keep) candidates.pop();
      }
    }
    // The tuple above is authoritative, but callers reasonably expect the
    // public score to be non-increasing in the returned order as well. Keep
    // the versioned quality formula from makeCandidate(), then apply a tiny
    // deterministic cap after ranking so a lower-tier candidate can never
    // display a larger score merely because it matched fewer terms with a
    // more favorable cosmetic combination.
    let previousScore = 1;
    const scoredCandidates = candidates.map((candidate, index) => {
      const score = index === 0 ? candidate.score : clamp01(Math.min(candidate.score, previousScore - 0.000001));
      previousScore = score;
      return score === candidate.score ? candidate : { ...candidate, score };
    });
    const secondScore = scoredCandidates[1]?.score ?? 0;
    const results = scoredCandidates.slice(0, limit).map((candidate) => publicResult(candidate, secondScore, count, options.generationId, options.datasetVersion));
    if (autoSelect && results[0] && (ambiguous || ADMIN_SUFFIXES.includes(normalized.normalized))) {
      results[0] = { ...results[0], latitude: undefined, longitude: undefined, point_level: "unmatched",
        point_level_rank: MATCH_LEVEL_RANK.unmatched, confidence: "low" };
    }
    return {
      query,
      normalized_query: normalized.normalized,
      results,
      candidate_count: count,
      generation_id: options.generationId,
      dataset_version: options.datasetVersion
    };
  }

  normalize(query: string, options: SearchOptions = {}): SearchResult | null {
    const normalized = normalizeAddress(query, this.dictionaries());
    const best = this.rank(normalized, { ...options, limit: 1 }, true).results[0];
    if (!best) return null;
    // The place-name path checks complete names and counts distinct towns
    // before the limit. This also applies when the literal name is registered.
    if (PLACE_NAME_SUFFIX.test(normalized.normalized)) return best.candidate_count === 1 ? best : null;
    if (best.normalized_address.replace(/\s+/gu, "") === normalized.normalized.replace(/\s+/gu, "")) return best;
    // A missing suffix can leave a useful prefix. A gap in the middle
    // would silently substitute another municipality in a normalized CSV.
    const matched = new Set(best.matched_terms.map(item => item.input));
    let gap = false;
    for (const token of normalized.tokens) {
      if (!matched.has(token)) gap = true;
      else if (gap) return null;
    }
    return best;
  }
}

export function searchAddresses(records: readonly AddressRecord[], query: string, options: SearchOptions = {}): SearchResponse {
  return new AddressSearchEngine(records).search(query, options);
}
