import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GenerationManager} from '../packages/indexer/dist/index.js';
import {service} from './service.mjs';
import {identify} from './auth.mjs';
const {privateKey,publicKey} = generateKeyPairSync('ec',{namedCurve:'P-256'});
const now = Math.floor(Date.now()/1000);
function jwt(changes={}) {
  const fields = [{alg:'ES256',kid:'test'},{aud:'aud',iss:'https://cloud.google.com/iap',iat:now,
    exp:now+600,sub:'one',email:'user@example.org',...changes}];
  const data = fields.map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');
  return data+'.'+sign('sha256',Buffer.from(data),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
}
export const authenticate = token=>identify(token,'aud','example.org',async()=>({test:publicKey}));
test('signed identity, read-only routes and ownership of CSV jobs',async t=>{
  const batchRoot=mkdtempSync(join(tmpdir(),'geo-'));
  const dataRoot=join(batchRoot,'index');
  const records=JSON.parse(readFileSync('fixtures/addresses.json','utf8'));
  records.push({id:'second-town',code:'10202',prefecture:'群馬県',city:'高崎市',oaza_cho:'連雀町',source:'fixture'});
  const sourcePath=join(batchRoot,'addresses.json');
  writeFileSync(sourcePath,JSON.stringify(records));
  new GenerationManager(dataRoot).create({sourcePath});
  const app=await service({dataRoot,batchRoot,web:'packages/web/dist',authenticate});
  t.after(async()=>{await app.close();rmSync(batchRoot,{recursive:true,force:true})});
  const run=(url,token,payload,headers={})=>app.inject({url,method:payload?'POST':'GET',payload,headers:{...headers,...(token?{'x-goog-iap-jwt-assertion':token}:{})}});
  for (const token of [undefined,'malformed',jwt({aud:'other'}),jwt({email:'x@other.org'}),jwt({exp:now-2}),jwt().slice(0,-6)+'ffffff']) {
    for (const url of ['/','/v1/dataset','/v1/health']) assert.equal((await run(url,token)).statusCode,403,url);
  }
  const token=jwt();
  assert.equal((await run('/v1/dataset',token)).json().record_count,records.length);
  assert.equal((await run('/v1/dataset/refresh',token,{})).statusCode,403);
  assert.equal((await run('/v1/search',token,{query:'連雀町繁栄会'},{origin:'https://other.org'})).statusCode,403);
  assert.equal((await run('/v1/search',token,{query:'連雀町繁栄会'})).json().candidate_count,2);
  assert.equal((await run('/v1/reverse',token,{latitude:35.918918,longitude:139.482637})).json().results[0].address,'埼玉県川越市連雀町');
  const job=await run('/v1/batches',token,{csv:'住所\n埼玉県川越市連雀町\n連雀町繁栄会\n'});
  assert.equal(job.statusCode,process.env.IAP_AUDIENCE ? 200 : 202);
  if(process.env.IAP_AUDIENCE) assert.equal(job.json().status,'completed');
  const path='/v1/batches/'+job.json().id;
  for(let i=0;i<100;i++){
    if((await run(path,token)).json().status==='completed')break;
    await new Promise(r=>setTimeout(r,20));
  }
  for(const uri of [path,path+'/result'])assert.equal((await run(uri,jwt({sub:'two'}))).statusCode,404);
  const csv=(await run(path+'/result',token)).body;
  assert.match(csv,/success/);assert.match(csv,/ambiguous/);
});
