const norm = (s) => s.normalize("NFKC").replace(/\s+/gu, "");
const short = (s) => norm(s).replace(/^(?:大字|字)/u, "");
const area = (c) => norm((c.city || "") + (c.ward || ""));
const town = (c) => norm((c.oaza_cho || "") + (c.chome || "") + (c.koaza || ""));
const administrative = (r) =>
  r.match_kind === "administrative" && ["oaza_cho", "koaza", "chome"].includes(r.match_level);
function review(r, auto) {
  const guarded = { ...r, confidence: "low" };
  if (auto) {
    delete guarded.latitude;
    delete guarded.longitude;
    guarded.point_level = "unmatched";
    guarded.point_level_rank = 0;
  }
  return guarded;
}
export function census(raw) {
  const names = new Map();
  for (const line of raw.toString("utf8").split("\n")) {
    if (!line) continue;
    const [key, id, pref, city, name, x, y, checks] = JSON.parse(line);
    if (!key || !pref || !city || !short(name) || !(120 < x && x < 155 && 18 < y && y < 47))
      throw Error("invalid census record");
    const entry = { key, id, pref, city, name, x, y, checks };
    const k = short(name);
    if (!names.has(k)) names.set(k, []);
    names.get(k).push(entry);
  }
  // Prefixes are administrative units, never arbitrary suffix truncation.
  return function bind(cities) {
    const areas = new Map();
    function add(prefix, key) {
      if (!areas.has(prefix)) areas.set(prefix, new Set());
      areas.get(prefix).add(key);
    }
    for (const c of Object.values(cities)) {
      const city = area(c),
        pref = c.prefecture;
      if (!city) continue;
      for (const lead of ["", pref])
        for (const county of ["", c.county || ""]) add(norm(lead + county + city), pref + city);
    }
    for (const group of names.values())
      for (const r of group) {
        const city = norm(r.city);
        add(city, r.pref + city);
        add(r.pref + city, r.pref + city);
      }
    function find(input) {
      const hits = new Map();
      for (let i = 0; i < Math.min(input.length, 64); i++) {
        const units = areas.get(input.slice(0, i));
        if (i && !units) continue;
        const rest = input.slice(i);
        for (const r of names.get(short(rest)) || []) {
          if (i && !units.has(r.pref + norm(r.city))) continue;
          // Accept an omitted or added prefix, never substitute 字 for 大字.
          const exact = norm(r.name) === rest;
          if (!exact && short(r.name) !== rest && short(rest) !== norm(r.name)) continue;
          hits.set(r, { r, exact, qualified: i > 0 });
        }
      }
      return [...hits.values()].sort(
        (a, b) => Number(b.exact) - Number(a.exact) || Number(b.qualified) - Number(a.qualified),
      );
    }
    function checked(r, entry) {
      const c = r.components;
      return (
        c.prefecture === entry.pref &&
        area(c) === norm(entry.city) &&
        entry.checks.some(([n, x, y]) => norm(n) === town(c) && x === r.longitude && y === r.latitude)
      );
    }
    function supplement({ r, exact }, generation_id) {
      const address = r.pref + r.city + r.name;
      return {
        id: "r2-" + r.key + "-" + r.id,
        address,
        normalized_address: address,
        components: { prefecture: r.pref, city: r.city, oaza_cho: r.name },
        latitude: r.y,
        longitude: r.x,
        match_level: "oaza_cho",
        match_level_rank: 3,
        point_level: "oaza_cho",
        point_level_rank: 3,
        match_kind: "administrative",
        confidence: "low",
        match_type: exact ? "exact" : "normalized",
        match_score: exact ? 1 : 0.98,
        score_gap: 0,
        second_score: 0,
        matched_terms: [],
        score_version: "R2-census",
        generation_id,
        dataset_version: "A002005212020",
        census: { key: r.key, kind: "reference", source: "A002005212020" },
      };
    }
    return function refine(query, base, limit, auto) {
      const input = norm(query);
      const hits = find(input);
      const original = base.results;
      const used = new Set(),
        front = [],
        rest = [];
      for (const hit of hits) {
        const verified = original.find((r) => administrative(r) && !used.has(r) && checked(r, hit.r));
        if (verified) {
          used.add(verified);
          const candidate = {
            ...verified,
            census: { kind: "verified", key: hit.r.key, source: "A002005212020" },
          };
          front.push(
            hits.length === 1 &&
              hit.qualified &&
              hit.exact &&
              norm(hit.r.name) === town(verified.components) &&
              verified.confidence === "high"
              ? candidate
              : review(candidate, auto),
          );
        } else {
          front.push(review(supplement(hit, base.generation_id), auto));
        }
      }
      for (const r of original) {
        if (used.has(r)) continue;
        if (!administrative(r)) {
          rest.push(r);
          continue;
        }
        const c = r.components;
        const group = (names.get(short(town(c))) || []).filter(
          (e) => e.pref === c.prefecture && norm(e.city) === area(c),
        );
        const allowed = group.filter((e) => checked(r, e));
        const qualified = input === norm(c.prefecture + area(c) + town(c)) || input === norm(r.address);
        const reviewed =
          hits.length > 0 || !qualified || group.length !== 1 || !allowed.length;
        const marked =
          !allowed.length && r.latitude != null
            ? { ...r, census: { source: "A002005212020", kind: "unverified", key: group[0]?.key ?? "" } }
            : r;
        rest.push(reviewed ? review(marked, auto) : marked);
      }
      const count = base.candidate_count + front.length - used.size;
      const results = [...front, ...rest].slice(0, limit).map((r) => ({ ...r, candidate_count: count }));
      return { ...base, results, candidate_count: count };
    };
  };
}
