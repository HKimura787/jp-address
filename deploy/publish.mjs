import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {GenerationManager,createEngineForGeneration,reverseGeocode} from '../packages/indexer/dist/index.js';
import {json,put,unpack,hash} from './objects.mjs';

const build=process.env.BUILD;
if(!/^jp-address-build-[a-z0-9]+$/.test(build)) throw Error('missing build');
const root='builds/'+build+'/';
const all=[],shards=[],used=new Set();
let first;
for(let i=0;i<144;i+=12){
  const parts=await Promise.all(Array.from({length:12},(_,j)=>json(root+'parts/'+(i+j)+'.json')));
  first??=parts[0];
  for(const part of parts){
    if(part.source!==first.source)throw Error('mixed inputs');
    for(const key of part.used){
      if(used.has(key))throw Error('duplicate source '+key);
      used.add(key);
    }
    all.push(...part.stats);shards.push(...part.shards);
  }
}
const source=await json('sources/'+first.source+'/manifest.json');
const paths=Object.keys(source.files);
if(paths.length!==used.size||paths.some(p=>!used.has(p)))throw Error('incomplete inputs');
const counts={};
for(const kind of ['town','block','residence','parcel']){
  const items=all.filter(r=>r.kind===kind);
  const sum=k=>items.reduce((s,x)=>s+(x[k]??0),0);
  const rows=sum('rows'),located=sum('located'),missing=sum('missing'),expired=sum('expired');
  if(!rows||!located||rows!==located+missing+expired) throw Error('row mismatch '+kind);
  if(kind!=='town'){
    const files=shards.filter(s=>s.kind===kind);
    if(new Set(files.map(s=>s.code.slice(0,2))).size!==47 || files.reduce((s,x)=>s+x.count,0)!==rows-expired ||
        files.reduce((s,x)=>s+x.located,0)!==located)throw Error('shard mismatch '+kind);
  }
  counts[kind]={rows,located,missing,expired,positions:sum('points'),unmatchedPositions:sum('unmatched_positions'),conflicts:sum('conflicting_keys')};
}
console.log('COVERAGE',JSON.stringify(counts));
const cities=Object.fromEntries(first.cities.map(([code,prefecture,county,city,ward])=>[code,{prefecture,city,county,ward}]));
if(cities['112011']?.city!=='川越市')throw Error('city schema');
const absent=[...new Set(shards.map(s=>s.code).filter(c=>!cities[c]))];
if(absent.length)throw Error('missing municipalities '+absent.join(','));
const qa={source:first.source,build,files:used.size,counts,stats:all};
await put(root+'audit.json',Buffer.from(JSON.stringify(qa)));
const id=process.env.CLOUD_RUN_EXECUTION;
const prefix='releases/'+id+'/';
const dataRoot='/tmp/abr';
const sourcePath='/tmp/towns.json';
writeFileSync(sourcePath,await unpack(first.towns));
const ref=new GenerationManager(dataRoot).create({sourcePath,sourceLabel:'デジタル庁 ABR',upstreamCommit:first.source,
  generationId:id,datasetUpdated:source.created,onProgress:p=>console.log(p.phase)});
if(ref.manifest.record_count!==all.find(x=>x.kind==='town').distinct)throw Error('town count');
const engine=createEngineForGeneration(ref);
const town=engine.normalize('埼玉県川越市連雀町');
if(town?.latitude==null || engine.normalize('連雀町繁栄会')?.latitude!=null ||
  !reverseGeocode(ref,{latitude:town.latitude,longitude:town.longitude,radius_m:1}).results.some(r=>r.id===town.id))
  throw Error('town roundtrip');
const blobs={};
for(const file of ref.manifest.files){
  const raw=readFileSync(ref.path+'/'+file.path);
  if(hash(raw)!==file.sha256)throw Error('invalid '+file.path);
  blobs[file.path]=await put(prefix+file.path+'.gz',gzipSync(raw,{level:2}));
}
const release={id,created:source.created,build,counts,cities,shards,blobs,manifest:ref.manifest,readings:first.readings};
await put(prefix+'release.json',Buffer.from(JSON.stringify(release)));
console.log('CANDIDATE',id);
