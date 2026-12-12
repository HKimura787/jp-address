import os,json,gzip
import polars as pl
from transform import parse,combine,pack,KINDS,KEY,FIELDS
from cloud import bucket,digest,read,put

def src(name,code=''):
    if not code:return f'{name}/{name}_all.csv.zip'
    typ='pref' if len(code)==2 else 'city'
    return f'{name}/{typ}/{name}_{typ}{code}.csv.zip'

def main():
    idx=int(os.environ['CLOUD_RUN_TASK_INDEX'])
    n=int(os.environ['CLOUD_RUN_TASK_COUNT'])
    run=os.environ['CLOUD_RUN_EXECUTION']
    root='builds/'+run+'/'
    source=os.environ['SOURCE']
    catalog=read('sources/'+source+'/manifest.json')
    files=catalog['files']
    used=[];stats=[];shards=[]
    def get(name,code=''):
        path=src(name,code)
        if path not in files:
            if name.startswith('mt_parcel') and name not in catalog['codes'][code]:return None
            raise ValueError(path)
        f=files[path];data=bucket.blob(f['raw']).download_as_bytes(timeout=300)
        if digest(data)!=f['sha256']:raise ValueError(path)
        used.append(path)
        return data
    def save(name,data):
        key=root+name
        bucket.blob(key).upload_from_string(data,content_type='application/octet-stream',timeout=300)
        return dict(key=key,sha256=digest(data),size=len(data))
    def details(kind,code):
        base=KINDS[kind][0]
        frame,qa=combine(kind,code,get(base,code),get(base+'_pos',code))
        stats.append(qa)
        if frame is None:return
        for (city,),part in frame.partition_by('lg_code',as_dict=True).items():
            payload,meta=pack(part)
            shards.append(dict(kind=kind,code=city,**meta,**save(f'{kind}/{city}.gz',payload)))
    base={}
    if idx==0:
        city=parse(get('mt_city'),['lg_code','pref','city','county','ward','ablt_date'], '')
        base['cities']=city.filter(pl.col('ablt_date')=='').select('lg_code','pref','county','city','ward').rows()
        pos=pl.concat([parse(get('mt_town_pos',f'{p:02}'),KEY+['rep_lat','rep_lon','rep_srid'],f'{p:02}') for p in range(1,48)])
        towns,qa=combine('town','',get('mt_town'),pos)
        stats.append(qa)
        if towns['pref'].n_unique()!=47 or towns.height<400000:raise ValueError('town coverage')
        records=towns.select([pl.concat_str([pl.lit('town-'),pl.col('row')]).alias('id'),
            pl.col('lg_code').alias('code'),pl.col('pref').alias('prefecture'),'county','city','ward',*FIELDS,
            'machiaza_id',pl.col('lat').alias('latitude'),pl.col('lon').alias('longitude')])
        records=records.unique(subset=[c for c in records.columns if c!='id'],maintain_order=True)
        qa['distinct']=records.height
        base['towns']=save('towns.json.gz',gzip.compress(records.write_json().encode(),1,mtime=0))
        del records,towns,pos
        # Use original kana/romanization from mt_town_all, never generated aliases.
        fields=['pref','county','city','ward','oaza_cho','koaza']
        raw=files[src('mt_town')]
        spell=parse(bucket.blob(raw['raw']).download_as_bytes(),['lg_code','ablt_date']+[s+t for s in fields for t in ('','_kana','_roma')],'')
        groups=[]
        for (_code,),part in spell.filter(pl.col('ablt_date')=='').partition_by('lg_code',as_dict=True).items():
            r=part.row(0,named=True)
            def label(keys):
                return [''.join(r[s]+(' ' if s and t=='_roma' and r[s] else '') if t=='' else r[s+t]+(' ' if t=='_roma' and r[s+t] else '') for s in keys).strip() for t in ('','_kana','_roma')]
            names=set()
            for a,k,en,b,k2,en2 in part.select(['oaza_cho','oaza_cho_kana','oaza_cho_roma','koaza','koaza_kana','koaza_roma']).iter_rows():
                if a and (k or en):names.add((a,k,en))
                if b and k2:names.add((a+b,k+k2,(en+' '+en2).strip() if en2 else ''))
            groups.append([label(['pref']),label(['county','city','ward']),sorted(names)])
        base['readings']=save('readings.json.gz',gzip.compress(json.dumps(dict(areas=groups,sha256=raw['sha256']),ensure_ascii=False).encode(),1,mtime=0))
    elif idx<=47:
        for k in ['block','residence']:details(k,f'{idx:02}')
    else:
        for code in sorted(catalog['codes'])[idx-48::n-48]:
            details('parcel',code)
    put(root+f'parts/{idx}.json',dict(used=used,stats=stats,shards=shards,source=source,**base))
    print('DONE',idx,len(used),sum(s['rows'] for s in stats))
if __name__=='__main__':main()
