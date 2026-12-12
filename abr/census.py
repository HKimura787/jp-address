# /// script
# requires-python = ">=3.11"
# dependencies = ["pyshp==3.1.14","pyproj==3.8.0","shapely==2.2.0"]
# ///
"""Join the nationwide census layer to ABR town points. Never read test queries."""

import gzip, json, hashlib, io, sys, zipfile, re, unicodedata, collections
from pathlib import Path
import shapefile, shapely as sg, pyproj
from shapely.geometry import Point, shape
from shapely.affinity import scale
from math import cos, radians

raw, work = map(Path, sys.argv[1:])
to_grid = pyproj.Transformer.from_crs(4326, 4612, always_xy=True, allow_ballpark=False)
to_world = pyproj.Transformer.from_crs(4612, 4326, always_xy=True, allow_ballpark=False)


def norm(x):
    return "".join(unicodedata.normalize("NFKC", x).split())


def short(x):
    return re.sub("^(大字|字)", "", norm(x))


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def prepare():
    towns = collections.defaultdict(list)
    for r in json.load(gzip.open(work / "towns.json.gz")):
        name = "".join(r[k] or "" for k in ("oaza_cho", "chome", "koaza"))
        if name:
            towns[(r["prefecture"], r["city"] + (r["ward"] or ""), short(name))].append(
                (name, r.get("longitude"), r.get("latitude"))
            )
    return towns


def inside(g, p):
    if not g.contains(p):
        return False
    if g.boundary.distance(p) > 0.00004:
        return True
    # Local metric on GRS80. A margin beyond the 1 m transformation accuracy.
    return (
        scale(
            g.boundary, xfact=111320 * cos(radians(p.y)), yfact=110574, origin=p
        ).distance(p)
        > 1.2
    )


def build(code, towns, output):
    path = raw / f"{code}.zip"
    with zipfile.ZipFile(path) as z:

        def read(ext):
            return z.read(f"r2ka{code}." + ext)

        assert pyproj.CRS.from_wkt(read("prj").decode()).to_epsg() == 4612
        reader = shapefile.Reader(
            **{k: io.BytesIO(read(k)) for k in ("shp", "shx", "dbf")}, encoding="cp932"
        )
    counts = collections.Counter()
    for i, r in enumerate(reader.iterRecords()):
        name = r.S_NAME
        if (
            r.HCODE != 8101
            or not short(name)
            or name in ("（水面）", "（町名なし）", "（大字なし）", "（字なし）")
        ):
            counts["excluded"] += 1
            continue
        g = shape(reader.shape(i).__geo_interface__)
        if g.is_empty or not g.is_valid:
            counts["invalid"] += 1
            continue
        rep = g.representative_point()
        x, y = (round(v, 7) for v in to_world.transform(rep.x, rep.y, errcheck=True))
        if not inside(g, Point(*to_grid.transform(x, y, errcheck=True))):
            counts["thin"] += 1
            continue
        key = (r.PREF_NAME, r.CITY_NAME, short(name))
        verified = []
        for original, lon, lat in towns.get(key, ()):
            if lon is None or lat is None:
                continue
            if inside(g, Point(*to_grid.transform(lon, lat, errcheck=True))):
                verified.append([original, lon, lat])
        counts["polygons"] += 1
        if verified:
            counts["verified"] += 1
        print(
            json.dumps(
                [r.KEY_CODE, i, r.PREF_NAME, r.CITY_NAME, name, x, y, verified],
                ensure_ascii=False,
                separators=(",", ":"),
            ),
            file=output,
        )
    assert (
        counts["polygons"] > 0
        and len(reader)
        == counts["polygons"] + counts["invalid"] + counts["thin"] + counts["excluded"]
    )
    reader.close()
    print(code, counts, flush=True)
    return dict(code=code, sha256=digest(path), counts=counts)


if __name__ == "__main__":
    towns = prepare()
    path = work / "census.ndjson.gz"
    with (
        gzip.GzipFile(str(path), "wb", mtime=0, compresslevel=5) as stream,
        io.TextIOWrapper(stream, encoding="utf8") as out,
    ):
        sources = [build(f"{i:02}", towns, out) for i in range(1, 48)]
    (work / "manifest.json").write_text(
        json.dumps(
            dict(
                sources=sources,
                towns=digest(work / "towns.json.gz"),
                sha256=digest(path),
                size=path.stat().st_size,
                operation=to_grid.description,
                accuracy=to_grid.accuracy,
                proj=pyproj.proj_version_str,
            ),
            indent=2,
        )
    )
    print(path.stat().st_size, digest(path))
