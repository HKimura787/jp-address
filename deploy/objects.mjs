import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
const bucket=process.env.BUCKET;
const api='https://storage.googleapis.com';
let cached;
async function request(url,method='GET',body) {
  for (let i=0;i<4;i++) {
    try {
      if(!cached || cached.until<Date.now()) {
        const r=await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
          {headers:{'Metadata-Flavor':'Google'},signal:AbortSignal.timeout(5000)});
        if(!r.ok) throw Error('metadata unavailable');
        const {access_token,expires_in}=await r.json();
        cached={access_token,until:Date.now()+(expires_in-120)*1000};
      }
      const r=await fetch(url,{method,body,headers:{Authorization:'Bearer '+cached.access_token,
        'Content-Type':'application/octet-stream'},signal:AbortSignal.timeout(120000)});
      if(!r.ok)throw Error('storage status '+r.status);
      return Buffer.from(await r.arrayBuffer());
    }catch(e){if(i===3) throw e;await new Promise(resolve=>setTimeout(resolve,250*2**i));}
  }
}
export function get(key) {
  if(process.env.LOCAL_OBJECTS && !process.env.K_SERVICE)return readFile(process.env.LOCAL_OBJECTS+'/'+key);
  return request(api+'/storage/v1/b/'+bucket+'/o/'+encodeURIComponent(key)+'?alt=media');
}
export async function json(key){return JSON.parse(await get(key));}
export function hash(data){return createHash('sha256').update(data).digest('hex');}
export async function unpack(file) {
  const data=await get(file.key);
  if(data.length!==file.size || hash(data)!==file.sha256)throw Error('checksum error '+file.key);
  return gunzipSync(data);
}
export async function put(key,data) {
  await request(api+'/upload/storage/v1/b/'+bucket+'/o?uploadType=media&name='+encodeURIComponent(key),'POST',data);
  return {key,sha256:hash(data),size:data.length};
}
