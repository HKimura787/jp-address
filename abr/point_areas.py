# /// script
# requires-python = ">=3.11"
# dependencies = ["pyshp==3.1.14","pyproj==3.8.0","shapely==2.2.0"]
# ///
"""Join WGS84 feature coordinates to JGD2000 census polygons. Skip ties and edges."""
import sys, json, gzip, io, zipfile, hashlib
from pathlib import Path
import shapefile, shapely, pyproj

base=Path(sys.argv[1])
coords=set()
for file in ['wd','osm','bus']:
    with gzip.open(base/(file+'.ndjson.gz')) as f:
        for row in f:
            if row.strip(): coords.add(tuple(json.loads(row)[2:4]))
for station in json.load(gzip.open(base/'rail.json.gz'))['stations']:
    coords.add(tuple(station[5]))
xy=sorted(coords)
transform=pyproj.Transformer.from_crs(4326,4612,always_xy=True,allow_ballpark=False)
pts=shapely.points(*transform.transform(*zip(*xy),errcheck=True))
tree=shapely.STRtree(pts)
found={}
for s in json.loads((base/'rural/manifest.json').read_bytes())['sources']:
    code=s['code']
    raw=(base/'rural/raw'/(code+'.zip')).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==s['sha256']
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        reader=shapefile.Reader(**{k:io.BytesIO(z.read('r2ka'+code+'.'+k)) for k in ('shp','shx','dbf')},encoding='cp932')
    for i,r in enumerate(reader.iterRecords()):
        if r.HCODE!=8101 or not r.S_NAME or r.S_NAME.startswith('（'): continue
        sh=reader.shape(i)
        if not sh.points: continue
        if not len(tree.query(shapely.box(*sh.bbox))): continue
        g=shapely.geometry.shape(sh.__geo_interface__)
        if not g.is_valid:continue
        ids=tree.query(g,predicate='contains')
        distances=shapely.distance(g.boundary,pts[ids])
        for j,d in zip(ids,distances):
            found[j]=None if j in found or d<=0.000018 else (r.PREF_NAME,r.CITY_NAME,r.S_NAME)
    reader.close()
    print(code,len(found),flush=True)
path=base/'areas.ndjson.gz'
with gzip.GzipFile(str(path),'wb',mtime=0) as out:
    for j in sorted(found):
        if found[j]:out.write((json.dumps([*xy[j],*found[j]],ensure_ascii=False,separators=(',',':'))+'\n').encode())
print(len(xy),path.stat().st_size,hashlib.sha256(path.read_bytes()).hexdigest())
