"""Digital Agency ABR portal's public ArcGIS group. Fail closed on incomplete paging."""
import re, time, json, urllib.request, urllib.parse
GROUP='864dfb9be4ef483d864e886fa25e1c94'
HOST='https://data.address-br.digital.go.jp/'
def parcels():
    found=set()
    start=1
    while start>0:
        url='https://www.arcgis.com/sharing/rest/search?'+urllib.parse.urlencode(dict(q='group:'+GROUP+' AND title:地番マスター', f='json', num=100, start=start, sortField='title',sortOrder='asc'))
        for attempt in range(5):
            try:
                with urllib.request.urlopen(url,timeout=45) as res: page=json.load(res)
                if 'results' in page: break
            except OSError:
                if attempt==4: raise
            time.sleep(2**attempt)
        for row in page['results']:
            link=row['url']
            if not link.startswith(HOST) or not re.fullmatch(r'mt_parcel(_pos)?/city/mt_parcel(_pos)?_city\d{6}\.csv\.zip',link[len(HOST):]):
                raise ValueError(link)
            found.add(link[len(HOST):])
        start=page['nextStart']
    if len(found)!=page['total'] or len(found)<3600: raise ValueError((len(found),page['total']))
    groups={}
    for url in sorted(found):
        code=url[-14:-8]
        kind=url.split('/')[0]
        if code[:2] not in {f'{i:02}' for i in range(1,48)} or url!=f'{kind}/city/{kind}_city{code}.csv.zip': raise ValueError(url)
        groups.setdefault(code,[]).append(kind)
    return groups
if __name__=='__main__':print(json.dumps(parcels()))
