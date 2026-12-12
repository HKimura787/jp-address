import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {apiIdentity} from './google.mjs';

const config={API_AUDIENCE:'https://example.org',API_CALLER:'client@project.iam.gserviceaccount.com',API_CALLER_ID:'321',WORKSPACE_DOMAIN:'example.org'};
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const keys=async()=>[{...publicKey.export({format:'jwk'}),kid:'key'}];
const now=Math.floor(Date.now()/1000);
function token(changes={}){
  const data=[{alg:'RS256',kid:'key'},{iss:'https://accounts.google.com',iat:now,exp:now+3600,
    aud:'32555940559.apps.googleusercontent.com',email_verified:true,sub:'123',hd:'example.org',
    email:'test@example.org',...changes}].map(item=>Buffer.from(JSON.stringify(item)).toString('base64url')).join('.');
  return 'Bearer '+data+'.'+sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url');
}
test('Workspace OAuth and restricted machine identity',async()=>{
  const service={sub:'321',email:config.API_CALLER,aud:config.API_AUDIENCE,hd:undefined};
  assert.equal(await apiIdentity(token(),config,keys),'user:123');
  assert.equal(await apiIdentity(token(service),config,keys),'service:321');
  for(const patch of [{hd:undefined},{email:'other@example.net'},{email_verified:false},{iss:'other'},
    {aud:'other'},{exp:now-1},{iat:now+100},{...service,sub:'987'},{...service,email:'other@project.iam.gserviceaccount.com'},
    {...service,aud:'other'}])assert.equal(await apiIdentity(token(patch),config,keys),undefined);
  for(const header of [undefined,'Bearer invalid',token().slice(0,-9)+'invalid00'])
    assert.equal(await apiIdentity(header,config,keys),undefined);
});
