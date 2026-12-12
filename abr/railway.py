"""Build the immutable N02 station and track layers, preserving source feature order."""

import gzip, hashlib, json, sys, zipfile
from pathlib import Path
from pyproj import Transformer, Geod, __proj_version__

SOURCE = "https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/N02-25_GML.zip"
SHA = "aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f"
transform = Transformer.from_crs(6668, 4326, always_xy=True, allow_ballpark=False)
earth = Geod(ellps="WGS84")


def midpoint(points):
    legs = []
    for a, b in zip(points, points[1:]):
        angle, _, length = earth.inv(*a, *b)
        legs.append((a, angle, length))
    remaining = sum(leg[2] for leg in legs) / 2
    for a, angle, length in legs:
        if remaining <= length:
            lon, lat, _ = earth.fwd(*a, angle, remaining)
            return [round(lon, 7), round(lat, 7)]
        remaining -= length
    raise ValueError("invalid station geometry")


def build(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA:
        raise ValueError("N02 release mismatch")
    with zipfile.ZipFile(path) as source:

        def rows(kind):
            data = json.loads(source.read(f"N02-25_GML/UTF-8/N02-25_{kind}.geojson"))
            if data["crs"]["properties"]["name"] != "urn:ogc:def:crs:EPSG::6668":
                raise ValueError("CRS")
            for feature in data["features"]:
                g = feature["geometry"]
                p = feature["properties"]
                if g["type"] != "LineString" or len(g["coordinates"]) < 2:
                    raise ValueError("geometry")
                points = list(
                    zip(*transform.transform(*zip(*g["coordinates"]), errcheck=True))
                )
                if not all(120 < x < 155 and 18 < y < 47 for x, y in points):
                    raise ValueError("axis")
                yield p, points

        stations = [
            [
                p["N02_005"],
                p["N02_005g"],
                p["N02_005c"],
                p["N02_003"],
                p["N02_004"],
                midpoint(pts),
                p["N02_001"],
            ]
            for p, pts in rows("Station")
        ]
        sections = [
            [p["N02_003"], p["N02_004"], pts] for p, pts in rows("RailroadSection")
        ]
    if len(stations) != 10234 or len(sections) != 21933:
        raise ValueError("coverage")
    return dict(
        source=SOURCE,
        sha256=SHA,
        crs="EPSG:6668 -> EPSG:4326, lon lat, no ballpark",
        proj=__proj_version__,
        operation=transform.description,
        accuracy=transform.accuracy,
        stations=stations,
        sections=sections,
    )


if __name__ == "__main__":
    data = build(Path(sys.argv[1]))
    payload = gzip.compress(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(), mtime=0
    )
    Path(sys.argv[2]).write_bytes(payload)
    print(len(payload), hashlib.sha256(payload).hexdigest(), data["operation"])
