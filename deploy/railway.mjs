const version = "N02-25";
const compact = (s) =>
  s
    .normalize("NFKC")
    .replace(/[\s　]+/gu, "")
    .replace(/jr/gi, "JR");
const companies = new Map(
  ["北海道", "東日本", "東海", "西日本", "四国", "九州"].map((name) => [name + "旅客鉄道", "JR" + name]),
);
companies.set("東京地下鉄", "東京メトロ");
companies.set("大阪市高速電気軌道", "大阪メトロ");

const stationLabel = (name) => (name.endsWith("駅") ? name : name + "駅");
// N02_001=21 includes subway infrastructure. Limit stop aliases to tram systems.
const trams = new Map(
  Object.entries({
    富山地方鉄道: "富山地鉄",
    伊予鉄道: "伊予鉄",
    岡山電気軌道: "岡電",
    京阪電気鉄道: "京阪",
    京福電気鉄道: "嵐電",
    熊本市: "熊本市電",
    広島電鉄: "広電",
    阪堺電気軌道: "阪堺",
    一般社団法人札幌市交通事業振興公社: "札幌市電",
    鹿児島市: "鹿児島市電",
    長崎電気軌道: "長崎電軌",
    とさでん交通: "とさでん",
    東急電鉄: "東急",
    東京都: "都電",
    函館市: "函館市電",
    福井鉄道: "福鉄",
    豊橋鉄道: "豊鉄",
    万葉線: "万葉線",
    宇都宮ライトレール: "ライトライン",
  }),
);
// Municipal operator names are also geographic filters. Never infer the operator from them.
function companyName(operator, line) {
  if (operator === "東京都") return line === "荒川線" ? "都電" : "都営";
  if (operator.endsWith("市")) return operator + "営";
  return operator;
}
function aliases(line, operator) {
  const names = new Set([compact(line)]);
  names.add(compact(line).replace(/^\d+号線\(?(.+?)\)?$/u, "$1"));
  if (operator === "東京都" && line === "荒川線") {
    names.add("都電荒川線");
    names.add("東京さくらトラム");
  }
  const prefixes = ["", compact(companyName(operator, line))];
  const short = companies.get(operator);
  if (short) prefixes.push(short);
  if (short?.startsWith("JR")) prefixes.push("JR");
  return [...names].flatMap((n) => prefixes.map((p) => p + n));
}

function add(index, key, item) {
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(item);
}

// N02 records infrastructure lines. The passenger service uses three of them.
// JY01–JY30, JR East, January 2026. Only names and order are used here.
// https://www.jreast.co.jp/equipment/equipment_1/wheelchair/pdf/yamanote.pdf
const jy = [
  ["東北線", "東京 神田 秋葉原 御徒町 上野 鶯谷 日暮里 西日暮里"],
  ["山手線", "田端 駒込 巣鴨 大塚 池袋 目白 高田馬場 新大久保 新宿 代々木 原宿 渋谷 恵比寿 目黒 五反田 大崎 品川"],
  ["東海道線", "高輪ゲートウェイ 田町 浜松町 新橋 有楽町"],
];

function serviceStops(route, routes) {
  if (route.operator !== "東日本旅客鉄道" || route.line !== "山手線") return [...route.stops.values()];
  return jy.flatMap(([line, names]) => {
    const source = routes.get(JSON.stringify([line, route.operator]));
    if (!source) return [];
    const stops = [...source.stops.values()];
    return names.split(" ").flatMap((name) => stops.filter((s) => s.name === stationLabel(name)));
  });
}

function asResult({ id, address, railway, point }, count, auto) {
  const exact = count === 1 && !!point;
  const located = point && (!auto || exact);
  const level = railway.type === "station" ? "station" : "railway_line";
  return {
    id,
    address,
    normalized_address: address,
    railway,
    components: {},
    match_kind: level,
    match_level: level,
    match_level_rank: point ? 7 : 0,
    point_level: located ? "station" : "unmatched",
    point_level_rank: located ? 7 : 0,
    ...(located ? { latitude: point[1], longitude: point[0] } : {}),
    candidate_count: count,
    match_type: "exact",
    confidence: exact ? "high" : "low",
    match_score: 1,
    score_gap: count === 1 ? 1 : 0,
    second_score: count === 1 ? 0 : 1,
    matched_terms: [],
    score_version: version,
    generation_id: version,
    dataset_version: version,
  };
}

export function railway({ stations, sections }) {
  const routes = new Map(),
    stationIndex = new Map(),
    routeIndex = new Map();
  for (const [line, operator, points] of sections) {
    const k = JSON.stringify([line, operator]);
    if (!routes.has(k)) {
      const route = { line, operator, id: "line-" + routes.size, paths: [], stops: new Map() };
      routes.set(k, route);
      for (const name of aliases(line, operator)) add(routeIndex, name, route);
    }
    routes.get(k).paths.push(points);
  }
  for (const [name, group, code, line, operator, point, type] of stations) {
    const route = routes.get(JSON.stringify([line, operator]));
    if (!route) throw Error("unknown N02 line");
    const stop = { name, group, code, line, operator, point };
    const station = compact(name);
    const stationName = stationLabel(station);
    if (type === "21" && trams.has(operator)) {
      const short = trams.get(operator);
      for (const prefix of [
        "",
        companyName(operator, line),
        ...aliases(line, operator),
        ...(short ? [short] : []),
      ])
        for (const suffix of ["電停", "停留場"]) add(stationIndex, compact(prefix) + station + suffix, stop);
    }
    add(stationIndex, stationName, stop);
    if (station.endsWith("駅")) add(stationIndex, station, stop);
    for (const prefix of aliases(line, operator)) {
      add(stationIndex, prefix + stationName, stop);
      add(stationIndex, stationName + prefix, stop);
      add(stationIndex, stationName + "(" + prefix + ")", stop);
    }
    for (const company of [
      companyName(operator, line),
      companies.get(operator),
      companies.get(operator)?.startsWith("JR") ? "JR" : null,
    ]) {
      if (company) add(stationIndex, compact(company) + stationName, stop);
    }
    const key = group + "-" + name;
    if (!route.stops.has(key)) route.stops.set(key, { name: stationName, group, coordinates: point });
  }

  function search(query, limit = 20, auto = false, explicit = false, geometry = false) {
    const key = compact(query);
    const matches = stationIndex.get(key) ?? (explicit ? stationIndex.get(key + "駅") : undefined);
    const lines = routeIndex.get(key);
    if (!matches && !lines && !explicit && !key.endsWith("駅")) return;
    const groups = new Map();
    for (const s of matches ?? []) {
      const group = s.group + "-" + s.name;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(s);
    }
    const candidates = [];
    for (const stops of groups.values()) {
      const { name, group, point } = stops[0];
      const labels = [...new Set(stops.map((s) => s.operator + " " + s.line))];
      candidates.push({
        id: "station-" + group + "-" + name,
        address: stationLabel(name),
        point,
        railway: {
          type: "station",
          group,
          lines: labels,
          source: version,
          ...(geometry ? { geometry: { type: "Point", coordinates: point } } : {}),
        },
      });
    }
    for (const route of lines ?? []) {
      candidates.push({
        id: route.id,
        address: route.line,
        railway: {
          type: "line",
          operator: route.operator,
          stations: [...route.stops.values()],
          source: version,
          ...(geometry ? { geometry: { type: "MultiLineString", coordinates: route.paths } } : {}),
        },
      });
    }
    const count = candidates.length;
    const results = candidates.slice(0, limit).map((item) => asResult(item, count, auto));
    return {
      query,
      normalized_query: key,
      results,
      candidate_count: count,
      generation_id: version,
      dataset_version: version,
    };
  }
  // Preserve the registered routes in search() for existing clients and maps.
  search.stations = (query) => {
    const lines = [...(routeIndex.get(compact(query)) ?? [])];
    const candidates = [];
    // Present the JR loop first when another operator has the same line name.
    lines.sort((a, b) => Number(b.operator === "東日本旅客鉄道") - Number(a.operator === "東日本旅客鉄道"));
    for (const route of lines) {
      for (const { name, group, coordinates } of serviceStops(route, routes)) {
        candidates.push({
          id: route.id + "-station-" + group + "-" + name,
          address: name,
          point: coordinates,
          railway: {
            type: "station",
            group,
            operator: route.operator,
            lines: [route.operator + " " + route.line],
            source: version,
          },
        });
      }
    }
    return candidates.map((item) => asResult(item, candidates.length, false));
  };
  return search;
}
