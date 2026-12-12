"""Wikidata CC0 via WDQS. Archive and replay the response; no user queries."""

import gzip, hashlib, json, requests, sys
from pathlib import Path

root = Path(sys.argv[1])
query = """SELECT DISTINCT ?item ?name ?point ?kind WHERE {
 VALUES (?type ?kind) { (wd:Q44782 "port") (wd:Q283202 "port") (wd:Q1440300 "landmark") (wd:Q1068623 "landmark") }
 ?item wdt:P31 ?type; wdt:P17 wd:Q17; wdt:P625 ?point; rdfs:label ?name.
 FILTER (lang(?name)='ja' && ((?kind="port" && STRENDS(?name,"港") && !STRENDS(?name,"空港")) || (?kind="landmark" && STRENDS(?name,"タワー"))))
} ORDER BY ?item ?point"""
raw = root / "wdqs.json"
if not raw.exists():
    r = requests.get(
        "https://query.wikidata.org/sparql",
        params={"query": query, "format": "json"},
        headers={
            "User-Agent": "jp-address/0.1 (https://github.com/HKimura787/jp-address)"
        },
        timeout=60,
    )
    r.raise_for_status()
    raw.write_bytes(r.content)
rows = []
for item in json.loads(raw.read_bytes())["results"]["bindings"]:
    name = item["name"]["value"]
    point = item["point"]["value"]
    x, y = map(float, point.removeprefix("Point(").removesuffix(")").split())
    if not (120 < x < 155 and 18 < y < 47):
        continue
    key = item["item"]["value"].split("/")[-1]
    kind = item["kind"]["value"]
    row = [kind, name, round(x, 7), round(y, 7), key + "-" + str(len(rows)), "", "", ""]
    if name in ["横浜港", "神戸港", "東京タワー", "東京港", "函館港"]:
        print(row)
    rows.append(row)
if not all(
    any(r[1] == name for r in rows) for name in ["東京タワー", "横浜港", "神戸港"]
):
    raise ValueError("missing landmarks")
data = gzip.compress(
    ("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n").encode(),
    mtime=0,
)
(root / "wd.ndjson.gz").write_bytes(data)
print(len(rows), len(data), hashlib.sha256(data).hexdigest())
