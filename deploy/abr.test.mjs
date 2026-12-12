import test from 'node:test';
import assert from 'node:assert/strict';
import {details} from './abr.mjs';

const city={prefecture:'埼玉県',county:'',city:'川越市',ward:''};
const shard={code:'112011',kind:'parcel',bbox:[35,139,36,140]};
function make(rows,shards=[shard]){
  const data=Buffer.from(JSON.stringify([['0040000','連雀町','','']])+'\n'+
    rows.map(([num,lat,lon],i)=>[0,num,lat,lon,i+2].join('\t')+'\n').join(''));
  return details({cities:{'112011':city},shards,id:'test'},async()=>data);
}
test('parcel, ambiguity, missing coordinates and administrative mismatch',async()=>{
  const d=make([['1-6',35.2,139],['2',35.4,139],['2',35.7,139],['3',null,null]]);
  assert.equal((await d.search('埼玉県川越市連雀町１番地６')).results[0].latitude,35.2);
  assert.equal((await d.search('川越市連雀町2',1,true)).results[0].latitude,undefined);
  assert.equal((await d.search('川越市連雀町3')).results[0].latitude,undefined);
  for(const q of ['東京都川越市連雀町1-6','連雀町1-6','川越市連雀町1番6号','川越市連雀町1-6号','川越市連雀町1番地6号'])
    assert.equal((await d.search(q)).candidate_count,0);
  for(const q of ['川越市連雀町1 6','川越市連雀町1,6'])
    assert.equal((await make([['16',35.7,139]]).search(q,1,true)).candidate_count,0);
});
test('reverse matches first, interior and final points including ties and skips nulls',async()=>{
  const rows=Array.from({length:101},(_,i)=>[String(i+1),35+i/100,139]);
  const d=make([...rows,['102',36,139],['103',null,null]]);
  for(const [num,latitude] of rows){
    const {results}=await d.reverse({latitude,longitude:139,radius_m:1,results:[]},1);
    assert.equal(results.length,latitude===36?2:1);
    assert.ok(results.some(x=>x.address==='埼玉県川越市連雀町'+num && x.distance_m===0));
  }
});

test('local feature layers leave numbered addresses to the address engine', async () => {
  const index = details({id:'local', cities:{}, shards:[]});
  assert.equal(await index.search('東京都新宿区西新宿2-8-1'), undefined);
  assert.equal(await index.search('埼玉県川越市連雀町1番地6', 1, true), undefined);
});
