"""One catalog per execution, immutable original ZIPs, no listing by guessed city IDs."""
import os,io,time,zipfile,requests,datetime
from google.api_core.exceptions import PreconditionFailed, NotFound
from cloud import bucket, digest, put, read
from catalog import HOST,parcels

session=requests.Session()
session.headers['User-Agent']='jp-address/1.0 (national-abr-monthly-update)'
def download(path,old):
    previous=old.get(path)
    for i in range(6):
        try:
            headers={'If-None-Match':previous['etag']} if previous and previous.get('etag') else {}
            with session.get(HOST+path,headers=headers,timeout=(15,180),allow_redirects=False) as response:
                if response.status_code==304 and previous and bucket.blob(previous['raw']).exists():return previous
                if response.status_code!=200:raise RuntimeError((path,response.status_code))
                data=response.content
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    if len(z.filelist)!=1 or not z.filelist[0].filename.lower().endswith('.csv'):raise ValueError(path)
                    size=z.filelist[0].file_size
                sha=digest(data)
                key='raw/'+sha+'.zip'
                try:bucket.blob(key).upload_from_string(data,content_type='application/zip',if_generation_match=0,timeout=300)
                except PreconditionFailed:pass
                return dict(raw=key,sha256=sha,etag=response.headers.get('ETag'),modified=response.headers.get('Last-Modified'),size=len(data),csv_size=size)
        except Exception as e:
            print(path,repr(e)[:200],flush=True)
            if i==5:raise
            time.sleep(2**i)
def paths(codes):
    yield 'mt_city/mt_city_all.csv.zip'
    yield 'mt_town/mt_town_all.csv.zip'
    for i in range(1,48):
        for name in ['mt_town_pos','mt_rsdtdsp_blk','mt_rsdtdsp_blk_pos','mt_rsdtdsp_rsdt','mt_rsdtdsp_rsdt_pos']:
            yield f'{name}/pref/{name}_pref{i:02}.csv.zip'
    for code,kinds in codes.items():
        for k in kinds:yield f'{k}/city/{k}_city{code}.csv.zip'
if __name__=='__main__':
    idx=int(os.environ['CLOUD_RUN_TASK_INDEX'])
    n=int(os.environ['CLOUD_RUN_TASK_COUNT'])
    run=os.environ['CLOUD_RUN_EXECUTION']
    root='sources/'+run+'/'
    if idx==0 and not bucket.blob(root+'plan.json').exists():
        plan=dict(codes=parcels(),created=datetime.datetime.now(datetime.timezone.utc).isoformat(),tasks=n)
        put(root+'plan.json',plan,if_generation_match=0)
    for _ in range(180):
        try:plan=read(root+'plan.json');break
        except NotFound:time.sleep(3)
    else:raise TimeoutError('no plan')
    try:old=read(read('latest-source.json')['manifest'])['files']
    except NotFound:old={}
    urls=list(paths(plan['codes']))
    items={}
    for path in urls[idx::n]:
        items[path]=download(path,old)
        time.sleep(.35)
        if len(items)%20==0:print(idx,len(items),flush=True)
    put(root+f'parts/{idx}.json',items)
    parts=list(bucket.list_blobs(prefix=root+'parts/'))
    if len(parts)==n:
        files={k:v for part in parts for k,v in read(part.name).items()}
        if set(files)!=set(urls):raise ValueError('incomplete inventory')
        put(root+'manifest.json',dict(plan,files=files))
        put('latest-source.json',dict(manifest=root+'manifest.json'))
        print('COMPLETE',len(files),flush=True)
