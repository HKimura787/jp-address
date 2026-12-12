import {normalizeAddress,normalizeText,formatAddress} from '../packages/core/dist/index.js';
import {MATCH_LEVEL_RANK,SCORE_VERSION} from '../packages/contracts/dist/index.js';
import {unpack} from './objects.mjs';

const rad=Math.PI/180,earth=6371008.8;
function distance(a,b,c,d) {
  const h=Math.sin((c-a)*rad/2)**2+Math.cos(a*rad)*Math.cos(c*rad)*Math.sin((d-b)*rad/2)**2;
  return Math.round(2*earth*Math.asin(Math.sqrt(Math.min(h,1)))*1e6)/1e6;
}
// Conservative lower bound for any point within the WGS84 bounding box.
function lower([s,w,n,e],lat,lon) {
  const dy=Math.max(s-lat,lat-n,0);
  const dx=Math.min(...[lon,lon+360,lon-360].map(x=>Math.max(w-x,x-e,0)));
  return Math.max(dy*rad*earth,2*earth*Math.asin(Math.sqrt(Math.cos(lat*rad)*Math.cos(n*rad))*Math.sin(dx*rad/2)))-0.001;
}
function compact(s){return normalizeText(s).replace(/\s/g,'');}
function canonical(s){
  return compact(s).replace(/丁目-?/gu,'-').replace(/番地?の?|の(?=\d)/gu,'-').replace(/号$/u,'').replace(/-$/u,'');
}
function decode(city,shard,names,line){
  const [tid,num,lat,lon,row]=line.split('\t');
  const [machiaza_id,oaza_cho,chome,koaza]=names[+tid];
  const components={...city,oaza_cho,chome,koaza};
  if(shard.kind==='parcel')components.parcel_number=num;
  else {
    const [block,...house]=num.split('-');
    components.block=block;
    if(house.length)components.house_number=house.join('-');
  }
  for(const key in components)if(!components[key])delete components[key];
  const address=formatAddress(components);
  return {id:shard.kind+'-'+shard.code+'-'+row,address,components,machiaza_id,
    latitude:lat?+lat:undefined,longitude:lon?+lon:undefined,
    point_level:lat?shard.kind:'unmatched',match_level:shard.kind};
}

// Shards are sorted by latitude with missing coordinates at the end.
// Seek to a complete line, never split a decimal or multibyte name.
function seek(text,latitude){
  let lo=1,hi=text.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    const start=text.lastIndexOf('\n',mid-1)+1;
    const end=text.indexOf('\n',start);
    const lat=text.slice(start,end).split('\t')[2];
    if(lat && +lat<latitude)lo=end+1;
    else hi=start;
  }
  return lo;
}
export function details(release,read=unpack,rail,places,refine,area){
  const {cities,shards,id}=release;
  const cache=new Map(),loading=new Map();
  let bytes=0;
  async function open(s) {
    if(cache.has(s.key)){
      const data=cache.get(s.key);cache.delete(s.key);cache.set(s.key,data);return data;
    }
    if(!loading.has(s.key))loading.set(s.key,read(s).then(raw=>{
      const i=raw.indexOf(10);
      const names=JSON.parse(raw.subarray(0,i));
      const text=raw.toString('utf8',i);
      const data={names,text,size:raw.length*2};
      cache.set(s.key,data);bytes+=data.size;
      while(bytes>384*1024*1024 && cache.size>1){
        const key=cache.keys().next().value;
        bytes-=cache.get(key).size;cache.delete(key);
      }
      return data;
    }).finally(()=>loading.delete(s.key)));
    return loading.get(s.key);
  }
  const districts=Object.entries(cities).map(([code,c])=>{
    const prefixes=new Set();
    for(const pref of ['',c.prefecture])for(const county of ['',c.county])
      prefixes.add(compact(pref+county+c.city+c.ward));
    return {code,prefixes:[...prefixes].filter(Boolean),files:shards.filter(s=>s.code===code)};
  });
  async function search(query,limit=20,auto=false,addressOnly=false) {
    if (!addressOnly) {
      const feature=rail?.(query,limit,auto,false,!auto);
      if(feature)return feature;
      const poi=places?.(query,limit,auto,false);
      if(poi)return poi;
    }
    if (!shards.length) return;
    const normalized=normalizeAddress(query).normalized;
    const input=compact(normalized);
    if(/\d[\s,、]+\d/u.test(normalized) || /\d[\s,、]+\d/u.test(query.normalize('NFKC')))
      return {query,normalized_query:normalized,candidate_count:0,results:[],generation_id:id,dataset_version:id};
    if(!/\d(?:番地?|号)?$/u.test(input)||input.endsWith('丁目'))return;
    const hits=[];
    for(const {code,prefixes,files} of districts){
      const areas=prefixes.filter(prefix=>input.startsWith(prefix));
      if(!areas.length)continue;
      for(const shard of files){
        if(shard.kind!=='residence' && input.endsWith('号'))continue;
        if(shard.kind!=='parcel' && /番地/u.test(input))continue;
        const {names,text}=await open(shard);
        for(let tid=0;tid<names.length;tid++){
          const [,town,chome,koaza]=names[tid];
          const stems=new Set([town+chome+koaza,(town+chome+koaza).replace(/^大字/u,'')]);
          for(const area of areas) for(const stem of stems){
            const head=compact(stem);
            const rest=input.slice(area.length);
            // A number without a named town cannot identify a dummy town.
            if(!head)continue;
            const variants=[head];
            if(head.endsWith('丁目'))variants.push(head.slice(0,-2)+'-');
            for(const prefix of variants){
              if(!rest.startsWith(prefix))continue;
              const tail=rest.slice(prefix.length);
              if(!/^\d[\d番地号の-]*$/u.test(tail))continue;
              const number=canonical(tail);
              if(!/^\d+(?:-\d+){0,2}$/.test(number))continue;
              const needle='\n'+tid+'\t'+number+'\t';
              let offset=-1;
              while((offset=text.indexOf(needle,offset+1))>=0){
                const line=text.slice(offset+1,text.indexOf('\n',offset+1));
                const hit=decode(cities[code],shard,names,line);
                if(!hits.some(h=>h.id===hit.id))hits.push(hit);
              }
            }
          }
        }
      }
    }
    if(!hits.length)return {query,normalized_query:input,candidate_count:0,results:[],generation_id:id,dataset_version:id};
    const ambiguous=hits.length>1;
    const results=hits.slice(0,limit).map(h=>{
      if(auto&&ambiguous){h.latitude=h.longitude=undefined;h.point_level='unmatched';}
      return {...h,normalized_address:h.address,match_kind:h.match_level==='block'?'administrative':h.match_level,
        match_level_rank:MATCH_LEVEL_RANK[h.match_level],point_level_rank:MATCH_LEVEL_RANK[h.point_level],
        match_type:'normalized',match_score:1,second_score:ambiguous?1:0,score_gap:ambiguous?0:1,
        confidence:ambiguous||h.latitude==null?'low':'high',candidate_count:hits.length,
        matched_terms:[{field:'full_address',value:h.address,input,match_type:'normalized',tier:1}],
        score_version:SCORE_VERSION,generation_id:id,dataset_version:id};
    });
    return {query,normalized_query:input,candidate_count:hits.length,results,generation_id:id,dataset_version:id};
  }
  async function reverse(base,limit=5){
    const {latitude,longitude,radius_m,results}=base;
    let max=results.length>=limit?results[limit-1].distance_m:radius_m;
    const sorted=shards.filter(s=>s.bbox).map(s=>[lower(s.bbox,latitude,longitude),s]).sort((a,b)=>a[0]-b[0]);
    for(const [min,s] of sorted){
      if(min>max)break;
      const {text,names}=await open(s);
      let start=seek(text,latitude-(max+.001)/earth/rad);
      while(start<text.length){
        const end=text.indexOf('\n',start);
        if(end<0)throw Error('incomplete shard');
        const line=text.slice(start,end);start=end+1;
        const [,num,lat,lon]=line.split('\t');
        if(!lat||+lat>latitude+(max+.001)/earth/rad)break;
        if(!num)continue;
        const d=distance(latitude,longitude,+lat,+lon);
        if(d>max)continue;
        const h=decode(cities[s.code],s,names,line);
        const row={components:h.components,id:h.id,address:h.address,latitude:+lat,longitude:+lon,point_level:s.kind,distance_m:d};
        let at=results.findIndex(r=>r.distance_m>d);
        if(at<0)at=results.length;
        results.splice(at,0,row);
        if(results.length>=limit){
          max=results[limit-1].distance_m;
          while(results.at(-1).distance_m>max)results.pop();
        }
      }
    }
    results.sort((a,b)=>a.distance_m-b.distance_m||a.id.localeCompare(b.id,'en'));
    return base;
  }
  return {search,reverse,rail,places,area,stations:rail?.stations,refine,counts:release.counts};
}
