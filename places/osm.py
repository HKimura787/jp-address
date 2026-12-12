"""Create a separate ODbL point layer from a dated Japan extract."""

import os, gzip, hashlib, json, osmium, requests
from pathlib import Path
from google.cloud import storage
from shapely.geometry import LineString, Polygon

source = os.environ["OSM_SOURCE"]
digest = os.environ["OSM_MD5"]
if not source.startswith("https://download.geofabrik.de/"):
    raise ValueError("Expected a Geofabrik HTTPS URL")
bucket = storage.Client().bucket(os.environ["BUCKET"])
path = Path("/tmp/japan.osm.pbf")
raw = bucket.blob("places/raw/" + source.split("/")[-1])
if raw.exists():
    raw.download_to_filename(path)
else:
    with requests.get(source, stream=True, timeout=180) as r, path.open("wb") as f:
        r.raise_for_status()
        for chunk in r.iter_content(2**20):
            f.write(chunk)
            if f.tell() % (256 * 2**20) == 0:
                print(f.tell())
with path.open("rb") as f:
    if hashlib.file_digest(f, "md5").hexdigest() != digest:
        raise ValueError("source checksum")
if not raw.exists():
    raw.upload_from_filename(str(path), if_generation_match=0, timeout=600)
print("verified", source)


def category(t, n):
    if (
        t.get("railway") == "tram_stop"
        or t.get("tram") == "yes"
        and "public_transport" in t
    ):
        return "tram_stop"
    h = t.get("highway")
    a = t.get("amenity")
    if (
        h == "bus_stop"
        or a == "bus_station"
        or t.get("bus") == "yes"
        and "public_transport" in t
    ):
        return "bus_stop"
    if (
        a == "ferry_terminal"
        or t.get("leisure") == "marina"
        or t.get("man_made") in ("pier", "quay", "lighthouse", "breakwater", "wharf")
        or t.get("industrial") == "port"
        or t.get("seamark:type") in ("harbour", "berth")
        or t.get("harbour") == "yes"
        or n.endswith(
            ("埠頭", "ふ頭", "港湾", "桟橋", "フェリーターミナル", "旅客ターミナルビル")
        )
        and a != "parking"
    ):
        return "port"
    if (
        h in ("traffic_signals", "motorway_junction", "stop")
        or t.get("junction") == "yes"
        or n.endswith("交差点")
    ):
        return "intersection"
    if (
        a
        in (
            "townhall",
            "library",
            "school",
            "university",
            "hospital",
            "place_of_worship",
            "community_centre",
            "theatre",
            "arts_centre",
            "college",
            "police",
            "fire_station",
            "post_office",
        )
        or t.get("tourism")
        in (
            "museum",
            "attraction",
            "viewpoint",
            "zoo",
            "aquarium",
            "theme_park",
            "gallery",
        )
        or t.get("natural") in ("peak", "volcano", "cape", "waterfall")
        or t.get("leisure") in ("park", "stadium", "sports_centre", "garden")
        or t.get("man_made") in ("tower", "bridge")
        or t.get("aeroway") == "aerodrome"
        or "historic" in t
    ):
        return "landmark"


out = Path("/tmp/osm.gz")
counts = {}
with gzip.open(out, "wt", encoding="utf8") as f:
    for obj in (
        osmium.FileProcessor(str(path), osmium.osm.NODE | osmium.osm.WAY)
        .with_locations("sparse_mem_array")
        .with_filter(osmium.filter.KeyFilter("name", "name:ja"))
    ):
        t = obj.tags
        name = t.get("name:ja") or t.get("name")
        kind = category(t, name)
        if not name or not kind:
            continue
        if obj.is_node():
            x, y = obj.location.lon, obj.location.lat
        else:
            pts = [(p.lon, p.lat) for p in obj.nodes if p.location.valid()]
            if len(pts) < 2 or len(pts) != len(obj.nodes):
                continue
            p = (
                Polygon(pts).representative_point()
                if len(pts) >= 4 and pts[0] == pts[-1]
                else LineString(pts).interpolate(0.5, normalized=True)
            )
            x, y = p.x, p.y
        if not (120 < x < 155 and 18 < y < 47):
            continue
        counts[kind] = counts.get(kind, 0) + 1
        row = [
            kind,
            name,
            round(x, 7),
            round(y, 7),
            obj.type_str() + str(obj.id),
            t.get("addr:province", "") + t.get("addr:city", ""),
            t.get("operator", ""),
            t.get("short_name", ""),
        ]
        print(json.dumps(row, ensure_ascii=False, separators=(",", ":")), file=f)
print(counts)
blob = bucket.blob("places/osm.ndjson.gz")
blob.upload_from_filename(str(out), if_generation_match=0)
print(blob.name, out.stat().st_size, hashlib.sha256(out.read_bytes()).hexdigest())
