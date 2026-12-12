// Dev QA: use original CSV text for expectations, independently of import parsing.
import {createHash} from "node:crypto";
import {readFileSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {iterateCsvRows} from "../packages/server/dist/csv.js";
import {GenerationManager, createEngineForGeneration, reverseGeocode} from "../packages/indexer/dist/index.js";
const root=resolve(process.argv[2]);
const addressCsv=resolve(root,"raw/latest.csv"), japanPost=resolve(root,"post.csv");
const digest=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const ref=new GenerationManager(resolve(root,"data")).currentGeneration();
const engine=createEngineForGeneration(ref);
const audit=JSON.parse(readFileSync(resolve(root,"import.json")));
if(audit.sha256!==digest(addressCsv)||ref.manifest.record_count!==audit.rows) throw Error("input mismatch");
const counts={}, details=[];
const summary={process:"JP03-check",node:process.version,generation:ref.id,addressCsv:audit.sha256,postal:digest(japanPost),counts};
function check(source,rows) {
  const byPref = new Map();
  for (const row of rows) {
    if (!byPref.has(row.pref)) byPref.set(row.pref,[]);
    byPref.get(row.pref).push(row);
  }
  if(byPref.size!==47) throw Error("missing prefectures");
  const totals=counts[source]={available:rows.length,selected:0,exact:0,noPoint:0,other:0,exactWithPoint:0,reverseExact:0};
  for (const group of byPref.values()) for(let i=0;i<10;i++){
    const sample=group[Math.floor((i+0.5)*group.length/10)];
    const {address,lat,lon,postal,pref,id}=sample;
    const query=postal?"〒"+postal.slice(0,3)+"-"+postal.slice(3)+" "+address:address;
    const result=engine.normalize(query);
    const exact=postal ? result?.address===address : result?.latitude===lat && result?.longitude===lon && result.id===id;
    const status=exact?"exact":result?.latitude==null?"noPoint":"other";
    totals.selected++; totals[status]++;
    if (exact && result.latitude!=null && result.longitude!=null) totals.exactWithPoint++;
    const reverse=postal?undefined:reverseGeocode(ref,{latitude:lat,longitude:lon,radius_m:1,limit:1}).results;
    if(reverse?.some(r=>r.id===id&&r.distance_m===0))totals.reverseExact++;
    details.push({source,pref,query,id,lat,lon,status,address:result?.address,latitude:result?.latitude,longitude:result?.longitude,confidence:result?.confidence,reverse:reverse?.map(r=>r.id)});
  }
  console.log(source,totals);
}
const geo=[],post=[];
let line=0,missing=0;
for(const f of iterateCsvRows(addressCsv,"utf-8")){
  if(++line===1)continue;
  if (!f[12]||!f[13]) {missing++;continue;}
  geo.push({pref:f[1],address:f[1]+f[5]+f[8]+f[11],lat:+f[12],lon:+f[13],id:"geo-"+line});
}
if(line-1!==audit.rows||missing!==audit.missing)throw Error("CSV population mismatch");
for(const f of iterateCsvRows(japanPost,"utf-8")){
  if(f.length!==15 || !/^\d{7}$/.test(f[2])) throw Error("Postal format");
  post.push({pref:f[6],address:f[6]+f[7]+f[8],postal:f[2]});
}
check("addressCsv",geo);
check("post",post);
writeFileSync(resolve(root,"results.json"),JSON.stringify({summary,details},null,2));
