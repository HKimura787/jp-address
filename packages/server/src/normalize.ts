import type { SearchResult, AddressComponents } from "@jp-address/contracts";
import type { DetailIndex } from "./batch.js";

const compact = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
export function splitTown(c: AddressComponents) {
  const s = c.oaza_cho ?? "";
  const town = s.startsWith("字") && !c.koaza ? "" : s;
  return [
    town.startsWith("大字") ? "" : town,
    town.startsWith("大字") ? town : "",
    c.koaza || (!town ? s : ""),
  ];
}

export function enrich(r: SearchResult, detail?: DetailIndex): SearchResult {
  if (!r.railway && !r.place) return r;
  const c = r.longitude != null && r.latitude != null ? detail?.area?.(r.longitude, r.latitude) : undefined;
  return {
    ...r,
    components: c ?? r.components,
    normalized_address: c
      ? [c.prefecture, c.city, c.ward, c.oaza_cho, c.chome].join("")
      : (r.place?.area ?? ""),
  };
}
const text = (r: SearchResult) =>
  compact(
    [
      r.address,
      r.normalized_address,
      r.place?.area,
      r.place?.operator,
      r.railway?.operator,
      ...(r.railway?.lines ?? []),
    ].join(" "),
  );
export async function findCandidates(
  input: string,
  limit: number,
  detail: DetailIndex | undefined,
  lookup: (q: string) => Promise<{ results: SearchResult[]; candidate_count: number }>,
) {
  const tokens = input
    .trim()
    .split(/[\s　]+/u)
    .filter(Boolean);
  if (!tokens.length || /\d\s+\d/u.test(input.normalize("NFKC")))
    return { results: [], candidate_count: 0, route: false };
  const key = tokens.join("");
  const line = detail?.stations?.(key) ?? [];
  if (line.length)
    return { results: line.map((r) => enrich(r, detail)), candidate_count: line.length, route: true };
  const pool = new Map<string, SearchResult>();
  let count = 0;
  const addressTerms = (r: SearchResult) => {
    const words = text(r);
    return tokens.every(
      (t) =>
        words.includes(compact(t)) ||
        (/^[0-9０-９]+(?:番地?|号|丁目)/u.test(t) &&
          r.match_level_rank >= 4 &&
          compact(t)
            .match(/[0-9]+/g)
            ?.every((n) => words.match(/[0-9]+/g)?.includes(n))),
    );
  };
  const add = (hit: SearchResult, filters: string[] = []) => {
    if (hit.railway?.type === "line") return;
    const r = enrich(hit, detail);
    if (filters.some((t) => !text(r).includes(compact(t)))) return;
    const identity = r.railway?.group ? "station:" + r.railway.group + ":" + r.address : r.id;
    const old = pool.get(identity);
    if (!old || r.match_score > old.match_score) pool.set(identity, r);
  };
  const primary = await lookup(key);
  count = tokens.length > 1 ? 0 : primary.candidate_count;
  for (const hit of primary.results) {
    if (tokens.length > 1 && !hit.railway && !hit.place && !addressTerms(hit)) continue;
    add(hit);
  }
  function features(q: string, filters: string[]) {
    for (const res of [detail?.rail?.(q, 100, false, true, false), detail?.places?.(q, 100)]) {
      if (!res) continue;
      for (const hit of res.results) add(hit, filters);
    }
  }
  features(key, []);
  if (tokens.length > 1) {
    // One token identifies the feature, the others constrain its area or operator.
    for (const term of new Set(tokens)) {
      const other = tokens.filter((t) => t !== term);
      features(term, other);
      for (const hit of detail?.stations?.(term) ?? []) add(hit, other);
    }
    if (
      ![...pool.values()].some((r) => !r.railway && !r.place) &&
      !primary.results.some((r) => r.railway || r.place)
    ) {
      const priority = (s: string) =>
        /[都道府県]$/u.test(s) ? 0 : /市$/u.test(s) ? 1 : /[区町村]$/u.test(s) ? 2 : 3;
      const ordered = [...tokens].sort((a, b) => priority(a) - priority(b)).join("");
      if (ordered !== key) for (const hit of (await lookup(ordered)).results) add(hit, tokens);
      const reversed = [...tokens].reverse().join("");
      if (reversed !== ordered && reversed !== key)
        for (const hit of (await lookup(reversed)).results) add(hit, tokens);
      if (!pool.size)
        for (const term of tokens.slice(0, 6)) {
          for (const hit of (await lookup(term)).results) add(hit, tokens);
        }
    }
  }
  const candidates = [...pool.values()];
  const rivalTown = candidates.some(
    (r) => !r.place && !r.railway && (r.census || compact(r.components.oaza_cho ?? "") === compact(key)),
  );
  // A bare locality may also be the name of a stop. The omitted type must
  // not make that incidental exact match outrank a registered locality.
  const all = candidates
    .map((r) => {
      const incidental = rivalTown && (r.railway || r.place);
      if (incidental) return { ...r, match_score: r.match_score * 0.85, confidence: "low" as const };
      if (r.place?.kind === "tram_stop" && candidates.some((x) => x.railway?.type === "station"))
        return { ...r, match_score: r.match_score * 0.95, confidence: "low" as const };
      return r;
    })
    .sort((a, b) => b.match_score - a.match_score);
  const total = Math.max(count, all.length);
  const tied = all.length > 1 && all[0].match_score === all[1].match_score;
  if (
    all.length === 1 &&
    tokens.length > 1 &&
    all[0].railway &&
    all[0].latitude != null &&
    all[0].candidate_count <= 100
  ) {
    all[0] = { ...all[0], confidence: "high", second_score: 0, score_gap: 1 };
  }
  const results = all
    .slice(0, limit)
    .map((r, i) => ({
      ...r,
      candidate_count: total,
      confidence:
        (tied && r.match_score === all[0].match_score) || (rivalTown && (r.railway || r.place))
          ? ("low" as const)
          : r.confidence,
      second_score: all[i === 0 ? 1 : 0]?.match_score ?? r.second_score,
      score_gap: Math.max(0, r.match_score - (all[i === 0 ? 1 : 0]?.match_score ?? r.second_score)),
    }));
  return { results, candidate_count: total, route: false };
}
