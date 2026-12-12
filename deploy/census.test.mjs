import { test } from "node:test";
import assert from "node:assert/strict";
import {census} from "./census.mjs";
const build=(...rows)=>census(rows.map(r=>JSON.stringify(r)).join("\n"))({"01":{prefecture:"北海道",county:"苫前郡",city:"初山別村"}});
const row=["014850030",1,"北海道","初山別村","字栄",141.81,44.49,[["字栄",141.82,44.48]]];
const candidate={id:"town-42",address:"北海道苫前郡初山別村字栄",components:{prefecture:"北海道",county:"苫前郡",city:"初山別村",oaza_cho:"字栄"},match_kind:"administrative",match_level:"oaza_cho",confidence:"high",longitude:141.82,latitude:44.48};
const response=(...results)=>({results,candidate_count:results.length,generation_id:"test"});
test("a qualified ABR coordinate requires the same name and validated coordinate pair",()=>{
 const refine=build(row);
 const one=refine(candidate.address,response(candidate),1,true).results[0];
 assert.equal(one.census.kind,"verified");
 assert.equal(one.latitude,44.48);
 const outside={...candidate,latitude:44.7};
 const search=refine(candidate.address,response(outside),20,false);
 assert.equal(search.results[0].census.kind,"reference");
 assert.equal(search.results[1].confidence,"low");
 assert.equal(search.results[1].census.kind,"unverified");
 const auto=refine(candidate.address,response(outside),1,true).results[0];
 assert.equal(auto.confidence,"low");
 assert.equal(auto.latitude,undefined);
 assert.equal(auto.longitude,undefined);
});
test("omitted 字, duplicate polygons, bare names and prefecture conflicts",()=>{
 const refine=build(row,[...row.slice(0,1),2,...row.slice(2,5),141.78,44.43,[]]);
 assert.equal(refine("初山別村栄",response(),1,false).candidate_count,2);
 assert.equal(refine(candidate.address,response(candidate),1,true).results[0].latitude,undefined);
 assert.equal(build(row)("字栄",response(candidate),1,true).results[0].latitude,undefined);
 assert.equal(refine("長野県初山別村字栄",response(),20,false).candidate_count,0);
 assert.equal(refine("北海道初山別村字栄3番地",response(),20,false).candidate_count,0);
});
test("a missing or excluded polygon cannot verify an ABR town",()=>{
 const refine=build(["9999",0,"北海道","初山別村","別の町",141,44,[]]);
 const result=refine(candidate.address,response(candidate),1,true).results[0];
 assert.equal(result.latitude,undefined);
 assert.equal(result.confidence,"low");
});
