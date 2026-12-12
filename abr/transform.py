"""ABR master/position joins. Preserve ZIPs separately; row is original CSV line ordinal."""
import gzip, io, json, zipfile
import polars as pl
from pyproj import Transformer

KEY=['lg_code','machiaza_id']
FIELDS=['oaza_cho','chome','koaza']
KINDS={
    'town':('mt_town',[],[]),
    'block':('mt_rsdtdsp_blk',['blk_id'],['blk_num']),
    'residence':('mt_rsdtdsp_rsdt',['blk_id','rsdt_id','rsdt2_id'],['blk_num','rsdt_num','rsdt_num2']),
    'parcel':('mt_parcel',['prc_id'],['prc_num1','prc_num2','prc_num3'])
}
def parse(data,cols,area):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        frame=pl.read_csv(z.read(z.namelist()[0]),columns=cols,infer_schema=False,
                          row_index_name='row',row_index_offset=2,missing_utf8_is_empty_string=True)
    if frame.filter(~pl.col('lg_code').str.starts_with(area)).height:raise ValueError('wrong area '+area)
    return frame

def combine(kind,area,master,position):
    name,ids,nums=KINDS[kind]
    keys=KEY+ids
    qa={'area':area,'kind':kind,'rows':0,'points':0,'located':0,'missing':0,'unmatched_positions':0,'conflicting_keys':0,'crs':{}}
    columns=keys+FIELDS+nums+['ablt_date']
    if kind=='town':columns+=['pref','county','city','ward','oaza_cho_kana','oaza_cho_roma','koaza_kana','koaza_roma']
    if master is not None:
        a=parse(master,columns,area)
        qa['rows']=a.height
        qa['expired']=a['ablt_date'].ne('').sum()
        a=a.filter(pl.col('ablt_date')=='').drop('ablt_date')
    if position is not None:
        pos=position if isinstance(position,pl.DataFrame) else parse(position,keys+['rep_lat','rep_lon','rep_srid'],area)
        qa['points']=pos.height
        if master is None:
            qa['unmatched_positions']=pos.height
            return None,qa
        pos=pos.filter((pl.col('rep_lat')!='') & (pl.col('rep_lon')!=''))
        chunks=[]
        for (srid,),part in pos.partition_by('rep_srid',as_dict=True).items():
            qa['crs'][srid]=part.height
            if srid not in ('EPSG:4612','EPSG:6668','EPSG:4326'):raise ValueError((area,srid))
            transform=Transformer.from_crs(srid,'EPSG:4326',always_xy=True,allow_ballpark=False)
            x,y=transform.transform(part['rep_lon'].cast(pl.Float64).to_numpy(),part['rep_lat'].cast(pl.Float64).to_numpy(),errcheck=True)
            chunks.append(part.select(keys).with_columns(pl.Series('lat',y),pl.Series('lon',x)))
        if chunks:
            b=pl.concat(chunks)
            if b.filter(~pl.col('lat').is_between(18,47)|~pl.col('lon').is_between(120,155)).height:raise ValueError(('coordinates',area))
            qa['unmatched_positions']=b.join(a.select(keys),on=keys,how='anti').height
            b=b.unique()
            dup=b.select(keys).is_duplicated()
            qa['conflicting_keys']=int(dup.sum())
            b=b.filter(~dup)
            if kind=='town':
                # Official and trial releases can disagree on rsdt_addr_flg.
                # Exclude keys pointing to more than one distinct spelling.
                master_keys=a.select(keys+FIELDS).unique()
                collisions=master_keys.filter(master_keys.select(keys).is_duplicated()).select(keys)
                qa['ambiguous_town_keys']=collisions.unique().height
                b=b.join(collisions,on=keys,how='anti')
            a=a.join(b,on=keys,how='left',validate='m:1')
    if 'lat' not in a.columns:a=a.with_columns(pl.lit(None,dtype=pl.Float64).alias('lat'),pl.lit(None,dtype=pl.Float64).alias('lon'))
    if a.height+qa['expired']!=qa['rows']:raise ValueError('join cardinality')
    qa['located']=a['lat'].count()
    qa['missing']=a.height-qa['located']
    if nums:
        a=a.with_columns(pl.concat_str([pl.col(n).replace('',None) for n in nums],separator='-',ignore_nulls=True).alias('num'))
    return a,qa

def pack(frame):
    # Keep source line IDs so each result can be traced to the unmodified master.
    names=['machiaza_id']+FIELDS
    towns=frame.select(names).unique().sort(names).with_row_index('tid')
    data=frame.select(names+['num','lat','lon','row']).join(towns,on=names,how='left',validate='m:1')
    if data['num'].str.contains(r'[\r\n\t]').any():raise ValueError('invalid number')
    data=data.select('tid','num','lat','lon','row').sort('lat',nulls_last=True)
    header=json.dumps(towns.select(names).rows(),ensure_ascii=False,separators=(',',':')).encode()+b'\n'
    raw=header+data.write_csv(include_header=False,separator='\t',quote_style='never').encode()
    bounds=[data['lat'].min(),data['lon'].min(),data['lat'].max(),data['lon'].max()] if data['lat'].count() else None
    return gzip.compress(raw,compresslevel=1,mtime=0),dict(count=data.height,located=data['lat'].count(),bbox=bounds,bytes=len(raw))
