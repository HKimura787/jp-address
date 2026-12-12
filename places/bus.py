"""P11-22 national GML and Sabae's Tsutsuji bus KML. Keep separate source IDs."""

import gzip, io, zipfile, json, hashlib, sys
from pathlib import Path
from xml.etree import ElementTree as ET
from pyproj import Transformer

root = Path(sys.argv[1])
archive = (root / "p11.zip").read_bytes()
if (
    hashlib.sha256(archive).hexdigest()
    != "e74da3736c56ddeb1f47c18d6e5f373f40fa7f3c7d695593029e8ac7a7f790d1"
):
    raise ValueError("P11 checksum")
transform = Transformer.from_crs(6668, 4326, always_xy=True, allow_ballpark=False)
prefs = "北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県".split()


def rows():
    seen = set()
    for line in [*range(1, 12), "5w", "9w", "10w"]:
        for i, p in enumerate(
            ET.parse(root / f"kml/{line}.kml").iterfind(".//{*}Placemark")
        ):
            point = p.findtext("{*}Point/{*}coordinates")
            if not point:
                continue
            x, y = map(float, point.split(",")[:2])
            name = p.findtext("{*}name")
            key = (name, x, y)
            if key in seen:
                continue
            seen.add(key)
            yield [
                "bus_stop",
                name,
                x,
                y,
                f"s{line}-{i}",
                "福井県鯖江市",
                "つつじバス",
                "",
            ]
    print("Sabae", len(seen))
    if not seen:
        raise ValueError("empty KML")
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        for i, pref in enumerate(prefs, 1):
            key = f"P11-22_{i:02d}"
            with zipfile.ZipFile(io.BytesIO(z.read(key + "_GML.zip"))) as child:
                doc = ET.fromstring(child.read(key + "_GML/" + key + ".xml"))
            if "JGD2011" not in doc.find(".//{*}EnvelopeWithTimePeriod").get("srsName"):
                raise ValueError("CRS")
            points = {
                next(iter(node.attrib.values())): node.findtext("{*}pos")
                for node in doc.findall("{*}Point")
            }
            if not points:
                raise ValueError(pref)
            for stop in doc.findall("{*}BusStop"):
                ref = stop.find("{*}loc").get("{http://www.w3.org/1999/xlink}href")[1:]
                lat, lon = map(float, points[ref].split())
                x, y = transform.transform(lon, lat, errcheck=True)
                yield [
                    "bus_stop",
                    stop.findtext("{*}bsn"),
                    round(x, 7),
                    round(y, 7),
                    f"b{i}-{ref}",
                    pref,
                    stop.findtext("{*}boc") or "",
                    "",
                ]


out = root / "bus.ndjson.gz"
with gzip.GzipFile(str(out), "wb", mtime=0) as f:
    for count, row in enumerate(rows(), 1):
        if not row[1] or not (120 < row[2] < 155 and 18 < row[3] < 47):
            raise ValueError(row)
        f.write(
            (json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        )
print(count, out.stat().st_size, hashlib.sha256(out.read_bytes()).hexdigest())
