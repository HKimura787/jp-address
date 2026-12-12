"""Monthly orchestration. Never switch a partial or concurrently superseded release."""
import datetime as dt
import os,time
import google.auth
from google.auth.transport.requests import AuthorizedSession
from cloud import bucket,put,read

api='https://run.googleapis.com/v2/'
root=f"projects/{os.environ['GOOGLE_CLOUD_PROJECT']}/locations/{os.environ['REGION']}/jobs/jp-address-"
client=AuthorizedSession(google.auth.default(scopes=['https://www.googleapis.com/auth/cloud-platform'])[0])

def run(stage,**params):
    body={}
    if params:
        env=[dict(name=k,value=v) for k,v in params.items()]
        body=dict(overrides=dict(containerOverrides=[dict(env=env)]))
    response=client.post(api+root+stage+':run',json=body,timeout=60)
    response.raise_for_status()
    operation=response.json()
    name=operation['metadata']['name']
    print('Started',name)
    while True:
        time.sleep(20)
        response=client.get(api+name,timeout=60)
        response.raise_for_status()
        result=response.json()
        if result.get('completionTime'):
            if result.get('succeededCount')!=result['taskCount']:raise RuntimeError(name)
            return name.split('/')[-1]

def main():
    blob=bucket.get_blob('current.json')
    generation=blob.generation if blob else 0
    old=read('releases/'+read('current.json')['id']+'/release.json') if blob else None
    candidate=os.getenv('CANDIDATE')
    if not candidate:
        for stage in ['fetch','build','publish']:
            perms=['run.jobs.run','run.executions.get']
            if stage!='fetch':perms.append('run.jobs.runWithOverrides')
            r=client.post(api+root+stage+':testIamPermissions',json=dict(permissions=perms),timeout=60)
            r.raise_for_status()
            if set(r.json().get('permissions',[]))!=set(perms):raise PermissionError((stage,r.json()))
        if old and dt.datetime.now(dt.timezone.utc)-dt.datetime.fromisoformat(old['created'])<dt.timedelta(hours=24):
            print('Permissions verified, fresh release',old['id'])
            return
        source=run('fetch')
        build=run('build',SOURCE=source)
        candidate=run('publish',BUILD=build)
    new=read('releases/'+candidate+'/release.json')
    audit=read('builds/'+new['build']+'/audit.json')
    if new['id']!=candidate or new['counts']!=audit['counts']:raise ValueError('audit mismatch')
    if old and new['created']<=old['created']:raise ValueError('stale release')
    for kind in ['town','block','residence','parcel']:
        item=new['counts'][kind]
        if not item['located'] or item['rows']!=item['located']+item['missing']+item['expired']:raise ValueError(kind)
        if old and any(item[k]<old['counts'][kind][k]*.95 for k in ['rows','located']):raise ValueError('coverage drop '+kind)
    if old:
        def coverage(release):
            cities={}
            prefs={}
            for shard in release['shards']:
                kind,code=shard['kind'],shard['code']
                cities[kind,code]=shard['located']
                key=(kind,code[:2])
                prefs[key]=prefs.get(key,0)+shard['located']
            return cities,prefs
        before,regions=coverage(old)
        after,updated=coverage(new)
        for key,value in before.items():
            if value and not after.get(key):raise ValueError(('lost municipality',key))
        for key,value in regions.items():
            if updated.get(key,0)<value*.95:raise ValueError(('regional coverage drop',key))
    put('current.json',dict(id=candidate,previous=old['id'] if old else None),if_generation_match=generation)
    print('Activated',candidate)
if __name__=='__main__':main()
