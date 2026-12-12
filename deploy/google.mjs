import {createPublicKey,verify} from 'node:crypto';

let keys, expiry=0;
async function googleKeys(){
  if(!keys || Date.now()>=expiry){
    const response=await fetch('https://www.googleapis.com/oauth2/v3/certs',{signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error('Google signing keys unavailable');
    keys=(await response.json()).keys;
    expiry=Date.now()+300000;
  }
  return keys;
}

export async function apiIdentity(header,config,load=googleKeys){
  if(typeof header!=='string'||!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(header))return;
  const [first,second,signature]=header.slice(7).split('.');
  const decode=s=>JSON.parse(Buffer.from(s,'base64url').toString());
  const {alg,kid}=decode(first);
  if(alg!=='RS256'||!kid)return;
  const key=(await load()).find(k=>k.kid===kid&&k.kty==='RSA');
  if(!key||!verify('RSA-SHA256',Buffer.from(first+'.'+second),createPublicKey({key,format:'jwk'}),Buffer.from(signature,'base64url')))return;
  const {aud,iss,sub,iat,exp,email,email_verified,hd}=decode(second);
  const now=Date.now()/1000;
  if(!['https://accounts.google.com','accounts.google.com'].includes(iss)||
    typeof sub!=='string'||!sub||typeof email!=='string'||email_verified!==true||
    !Number.isFinite(iat)||!Number.isFinite(exp)||iat>now+30||exp<=now||exp<=iat||exp-iat>3700)return;
  if(aud===config.API_AUDIENCE && sub===config.API_CALLER_ID && email===config.API_CALLER)return 'service:'+sub;
  if(aud==='32555940559.apps.googleusercontent.com' && hd===config.WORKSPACE_DOMAIN &&
     email.toLowerCase().endsWith('@'+config.WORKSPACE_DOMAIN))return 'user:'+sub;
}
