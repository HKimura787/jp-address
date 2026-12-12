const version = "places-v1";
const compact = (s) => s.normalize("NFKC").replace(/\s+/gu, "").replace(/埠頭/g, "ふ頭");
const endings = new Map([
  ["intersection", /交差点$/u],
  ["bus_stop", /バス停(?:留所)?$/u],
  ["tram_stop", /(?:電停|停留場)$/u],
]);
function provenance(id) {
  if (id.startsWith("Q")) return ["Wikidata（CC0）", "https://www.wikidata.org/wiki/" + id.split("-")[0]];
  if (id.startsWith("b"))
    return [
      "国土交通省 国土数値情報 バス停留所（2022年）",
      "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P11-v3_0.html",
    ];
  if (id.startsWith("s"))
    return [
      "鯖江市 つつじバス（CC BY）",
      "https://www.city.sabae.fukui.jp/users/tutujibus/web-api/web-api.html",
    ];
  return ["© OpenStreetMap contributors（ODbL）", "https://www.openstreetmap.org/copyright"];
}
export function places() {
  const names = new Map();
  function ingest(raw) {
    for (const text of raw.toString("utf8").split("\n")) {
      if (!text) continue;
      const row = JSON.parse(text);
      const [kind, name, x, y, id, , , alias] = row;
      if (!name || !id || !(120 < x && x < 155 && 18 < y && y < 47)) throw Error("invalid place");
      const ending = endings.get(kind);
      for (const k of new Set(
        [name, alias].filter(Boolean).map((s) => (ending ? compact(s).replace(ending, "") : compact(s))),
      )) {
        if (!k) continue;
        if (!names.has(k)) names.set(k, []);
        names.get(k).push(row);
      }
    }
  }
  function lookup(query, limit = 20, auto = false, explicit = true) {
    const key = compact(query);
    const suffix = [...endings].find(([, re]) => re.test(key));
    const target = suffix ? key.replace(suffix[1], "") : key;
    const port =
      /(?:港|ふ頭|桟橋|さん橋|岸壁|フェリーターミナル|旅客ターミナル|客船ターミナル|灯台)$/u.test(key) &&
      !key.endsWith("空港");
    const landmark = /(?:タワー|スカイツリー|美術館|博物館|動物園|水族館|空港)$/u.test(key);
    if (!explicit && !suffix && !port && !landmark) return;
    const matches = new Set();
    for (let i = 0; i <= Math.min(64, target.length - 1); i++) {
      const prefix = target.slice(0, i);
      for (const row of names.get(target.slice(i)) ?? []) {
        const [kind, , , , , area] = row;
        if ((suffix && kind !== suffix[0]) || (port && kind !== "port")) continue;
        if (landmark && kind !== "landmark") continue;
        if (prefix) {
          // An operator may run services across an administrative boundary.
          const region = area.match(/^(北海道|東京都|大阪府|京都府|.{2,3}県)/u)?.[0];
          if (![area, region, region && area.slice(region.length)].some((s) => s && compact(s) === prefix))
            continue;
        }
        matches.add(row);
      }
    }
    const count = matches.size;
    if (!explicit && !count && !suffix) return;
    const results = Array.from(matches)
      .slice(0, limit)
      .map(([kind, name, x, y, id, area, operator]) => {
        const [source, url] = provenance(id);
        const exact = count === 1 && !(port && key.endsWith("港")),
          located = !auto || exact;
        return {
          id: "place-" + id,
          address: name,
          normalized_address: name,
          components: {},
          place: { kind, source, url, area, operator, source_id: id },
          match_kind: "place",
          match_level: "place",
          match_level_rank: 7,
          point_level: located ? "place" : "unmatched",
          point_level_rank: located ? 7 : 0,
          ...(located ? { latitude: y, longitude: x } : {}),
          candidate_count: count,
          match_type: "exact",
          confidence: exact ? "high" : "low",
          match_score: 1,
          score_gap: exact ? 1 : 0,
          second_score: exact ? 0 : 1,
          matched_terms: [],
          score_version: version,
          generation_id: version,
          dataset_version: version,
        };
      });
    return {
      query,
      normalized_query: key,
      results,
      candidate_count: count,
      generation_id: version,
      dataset_version: version,
    };
  }
  lookup.ingest = ingest;
  return lookup;
}
