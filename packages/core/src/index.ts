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
  "海": "海", "都": "都", "晴": "晴", "隆": "隆", "猪": "猪", "益": "益"
};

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
  ranking: [number, number, number, number, number, number, string, string, number];
  score: number;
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
    .replace(/[髙﨑邉邊濵濱德栁神齋齊福冨榮櫻澤邨壽廣惠國圓龜鹽海都晴隆猪益]/gu, (character) => OLD_GLYPH_MAP[character] ?? character)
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

export function normalizeAddress(value: string, options: NormalizeOptions = {}): NormalizedAddress {
  const normalized = normalizeText(value);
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
    else if (values.length === 3) {
      numeric.block = values[1];
      numeric.house_number = values[2];
    } else if (values.length > 3) numeric.parcel_number = values.slice(1).join("-");
  } else if (values.length === 3) {
    numeric.chome = `${values[0]}丁目`;
    numeric.block = values[1];
    numeric.house_number = values[2];
  } else if (values.length >= 1) {
    numeric.parcel_number = values.join("-");
  }
  return numeric;
}

export function removeAdministrativeSuffix(value: string): string {
  return normalizeText(value).replace(/(?:都|道|府|県|市|区|町|村|郡|丁目)$/u, "");
}

function asComponents(record: AddressRecord): AddressComponents {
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
    components.koaza
  ].filter((value): value is string => Boolean(value));

  // Numeric address components are not independent administrative tokens:
  // joining them without delimiters changes the meaning ("2丁目8-1" would
  // become "2丁目81"). Keep the standard residence notation intact. A
  // residence interpretation takes precedence over a parcel value when a
  // row exposes both systems; the parcel candidate is emitted separately by
  // candidateRecords().
  const residenceParts = [components.chome, components.block].filter((value): value is string => Boolean(value));
  let numeric = residenceParts.join("");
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

function numericComponents(record: AddressRecord, normalized: NormalizedAddress): AddressComponents {
  const components = asComponents(record);
  const tail = normalized.numeric_tail;
  if (!tail || tail.values.length < 2) return components;
  if (record.rsdt && !record.block && !record.house_number) {
    // A town/chome representative row has no individual address number. Keep
    // the query interpretation as a fallback, but never overwrite a source
    // chome. Individual residence rows are handled by numericEvidence(),
    // which compares the query against their actual block/house values.
    if (tail.chome) components.chome = components.chome ?? tail.chome;
    if (tail.block) components.block = components.block ?? tail.block;
    if (tail.house_number) components.house_number = components.house_number ?? tail.house_number;
  } else if (record.parcel_number && !components.parcel_number) {
    components.parcel_number = tail.parcel_number ?? tail.raw;
  }
  return components;
}

function levelFromEvidence(evidence: MatchEvidence[], record: AddressRecord, components: AddressComponents): MatchLevel {
  let level: MatchLevel = "unmatched";
  for (const item of evidence) {
    const candidate = FIELD_LEVEL[item.field as keyof AddressComponents] ?? "unmatched";
    if (MATCH_LEVEL_RANK[candidate] > MATCH_LEVEL_RANK[level]) level = candidate;
  }
  if (level === "unmatched" && record.prefecture) level = "prefecture";
  if (components.house_number && record.rsdt && MATCH_LEVEL_RANK[level] < MATCH_LEVEL_RANK.residence) level = "residence";
  if (components.parcel_number && !record.rsdt && MATCH_LEVEL_RANK[level] < MATCH_LEVEL_RANK.parcel) level = "parcel";
  return level;
}

function pointLevel(record: AddressRecord, level: MatchLevel): MatchLevel {
  const hasPoint = record.latitude !== undefined && record.longitude !== undefined;
  if (hasPoint) {
    // These checks intentionally use the source record, not the synthetic
    // components inferred from a query such as "1-2-3". A numeric tail can
    // raise match_level to residence while the dataset only contains a
    // chome or town representative point.
    if (record.house_number) return "residence";
    if (record.parcel_number) return "parcel";
    if (record.block) return "block";
    if (record.koaza) return "koaza";
    if (record.chome) return "chome";
    if (record.oaza_cho) return "oaza_cho";
    if (record.city) return "municipality";
  }
  return level;
}

function matchKind(record: AddressRecord): MatchKind {
  if (record.rsdt || record.house_number) return "residence";
  if (record.parcel_number) return "parcel";
  return "administrative";
}

function numericEvidence(record: AddressRecord, normalized: NormalizedAddress, hasAdministrativeEvidence: boolean): MatchEvidence[] {
  const tail = normalized.numeric_tail;
  if (!tail) return [];
  // A single number is accepted only with an explicit 番地/番/号 marker, and
  // then only as a parcel number.
  const single = tail.values.length < 2;
  if (single && !tail.explicit) return [];
  // A numeric tail is only meaningful in the context of the same town/city.
  // Without an administrative match, a representative rsdt row from an
  // unrelated municipality would otherwise become a false positive for every
  // query containing `1-2-3`.
  if (!hasAdministrativeEvidence) return [];
  if (record.rsdt) {
    if (single) return [];
    const hasIndividualNumber = Boolean(record.block || record.house_number);
    if (hasIndividualNumber) {
      const expected: Array<["chome" | "block" | "house_number", string | undefined]> = tail.chome
        ? [["chome", tail.chome], ["block", tail.block], ["house_number", tail.house_number]]
        : tail.values.length === 2
          ? [["block", tail.values[0]], ["house_number", tail.values[1]]]
          : [["house_number", tail.values.at(-1)]];
      const evidence: MatchEvidence[] = [];
      for (const [field, value] of expected) {
        if (!value) continue;
        const actual = record[field];
        if (typeof actual !== "string") return [];
        if (normalizeText(actual) !== normalizeText(value)) return [];
        evidence.push({ field, input: tail.raw, value: actual, match_type: "exact", tier: TIER_RANK.exact });
      }
      return evidence;
    }
    // Representative-point rows may only carry rsdt=true. They can still be
    // returned as an explicitly low-precision interpretation of a numeric
    // query, but this fallback must not compete with an actual row above.
    return ([
      ["chome", tail.chome],
      ["block", tail.block],
      ["house_number", tail.house_number]
    ] as const)
      .filter((entry): entry is ["chome" | "block" | "house_number", string] => Boolean(entry[1]))
      .map(([field, value]) => ({ field, input: tail.raw, value, match_type: "normalized" as const, tier: TIER_RANK.normalized }));
  }
  if (record.parcel_number) {
    const requested = normalizeText(tail.parcel_number ?? tail.raw);
    if (requested !== normalizeText(record.parcel_number)) return [];
    // Parcel notation has several equivalent spellings (omitted trailing
    // components, separators, and legal sub-parcel suffixes). Keep a
    // normalized numeric match below a residence interpretation when a row
    // carries both systems; callers still receive the parcel candidate.
    // An explicitly marked single number ("100番地") has no alternative
    // spelling and no residence reading, so it is an exact parcel match.
    const exact = single && tail.explicit === true;
    return [{ field: "parcel_number", input: tail.raw, value: record.parcel_number, match_type: exact ? "exact" : "normalized", tier: exact ? TIER_RANK.exact : TIER_RANK.normalized }];
  }
  return [];
}

function makeCandidate(record: AddressRecord, normalized: NormalizedAddress, terms: string[], ordinal: number): Candidate | null {
  const components = numericComponents(record, normalized);
  const evidence: MatchEvidence[] = [];
  const matchedTerms = new Set<string>();
  for (const term of terms) {
    // The address number is matched only by numericEvidence(), against the
    // number fields it denotes. As a free term, "1" from "1番地" would equal
    // any unrelated block or house number.
    if (term === normalized.numeric_tail?.raw) continue;
    let best: MatchEvidence | undefined;
    for (const field of COMPONENT_FIELDS) {
      const value = components[field];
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
  const numericMatches = numericEvidence(record, normalized, evidence.some((item) => ["prefecture", "county", "city", "ward", "oaza_cho", "chome", "koaza"].includes(item.field)));
  evidence.push(...numericMatches);
  if (numericMatches.length > 0 && normalized.numeric_tail) matchedTerms.add(normalized.numeric_tail.raw);
  if (evidence.length === 0) {
    const full = normalizeText(formatAddress(record, components));
    if (full.includes(normalized.normalized)) {
      evidence.push({ field: "full_address", input: normalized.normalized, value: full, match_type: "generic_partial", tier: TIER_RANK.generic_partial });
      matchedTerms.add(normalized.normalized);
    }
  }
  if (evidence.length === 0) return null;

  const uniqueMatched = matchedTerms.size;
  const coverage = terms.length === 0 ? 0 : uniqueMatched / terms.length;
  const minTier = Math.min(...evidence.map((item) => item.tier));
  const sumTier = evidence.reduce((sum, item) => sum + item.tier, 0);
  const administrativeFields = evidence.filter((item) => ["prefecture", "county", "city", "ward", "oaza_cho"].includes(item.field)).length;
  const consistency = evidence.length === 0 ? 0 : administrativeFields / Math.max(1, evidence.length);
  const sequential = terms.length > 1 && evidence.every((item, index) => index === 0 || terms[index] === item.input) ? 1 : 0;
  const level = levelFromEvidence(evidence, record, components);
  const point = pointLevel(record, level);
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
    matchLevel: level,
    pointLevel: point,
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
    return [record, { ...record, rsdt: false, house_number: undefined, block: undefined }];
  }
  return [record];
}

function compareTuple(a: Candidate["ranking"], b: Candidate["ranking"]): number {
  for (let i = 0; i < a.length; i += 1) {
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
    latitude: candidate.record.latitude,
    longitude: candidate.record.longitude,
    match_level: candidate.matchLevel,
    match_level_rank: MATCH_LEVEL_RANK[candidate.matchLevel],
    point_level: candidate.pointLevel,
    point_level_rank: MATCH_LEVEL_RANK[candidate.pointLevel],
    match_kind: candidate.matchKind,
    match_score: candidate.score,
    score_version: SCORE_VERSION,
    second_score: secondScore,
    score_gap: gap,
    confidence: confidenceFor(candidate.score, gap),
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

export class AddressSearchEngine {
  readonly records: readonly AddressRecord[];
  private readonly adminNames: ReadonlySet<string>;
  private readonly numberedTownNames: ReadonlySet<string>;

  constructor(records: readonly AddressRecord[]) {
    this.records = records;
    this.adminNames = collectAdminNames(records);
    this.numberedTownNames = collectNumberedTownNames(records);
  }

  search(query: string, options: SearchOptions = {}): SearchResponse {
    const normalized = normalizeAddress(query, { adminNames: this.adminNames, numberedTownNames: this.numberedTownNames });
    if (!normalized.normalized) {
      return { query, normalized_query: "", results: [], candidate_count: 0, generation_id: options.generationId, dataset_version: options.datasetVersion };
    }
    const terms = queryTerms(normalized);
    const candidates = this.records
      .flatMap((record, index) => candidateRecords(record, normalized).map((variant, variantIndex) => makeCandidate(variant, normalized, terms, index * 2 + variantIndex)))
      .filter((candidate): candidate is Candidate => candidate !== null)
      .sort((a, b) => compareTuple(a.ranking, b.ranking));
    const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 20)));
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
    return {
      query,
      normalized_query: normalized.normalized,
      results: scoredCandidates.slice(0, limit).map((candidate) => publicResult(candidate, secondScore, scoredCandidates.length, options.generationId, options.datasetVersion)),
      candidate_count: candidates.length,
      generation_id: options.generationId,
      dataset_version: options.datasetVersion
    };
  }

  normalize(query: string, options: SearchOptions = {}): SearchResult | null {
    return this.search(query, { ...options, limit: 1 }).results[0] ?? null;
  }
}

export function searchAddresses(records: readonly AddressRecord[], query: string, options: SearchOptions = {}): SearchResponse {
  return new AddressSearchEngine(records).search(query, options);
}
