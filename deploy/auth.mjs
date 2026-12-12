import { verify } from 'node:crypto';

let keys;
let expiry = 0;
async function fetchKeys() {
  if (!keys || Date.now() >= expiry) {
    const response = await fetch('https://www.gstatic.com/iap/verify/public_key', {signal: AbortSignal.timeout(5000)});
    if (!response.ok) throw Error('IAP keys unavailable');
    keys = await response.json();
    expiry = Date.now() + 300000;
  }
  return keys;
}

export async function identify(jwt, audience, domain, load = fetchKeys) {
  if (!jwt || !audience || !domain) return;
  const parts = jwt.split('.');
  if (parts.length !== 3) return;
  const decode = s => JSON.parse(Buffer.from(s, 'base64url').toString());
  const {kid, alg} = decode(parts[0]);
  if (alg !== 'ES256' || typeof kid !== 'string') return;
  const publicKeys = await load();
  if (!Object.hasOwn(publicKeys, kid) || !verify('sha256', Buffer.from(parts.slice(0,2).join('.')),
    {key:publicKeys[kid], dsaEncoding:'ieee-p1363'}, Buffer.from(parts[2],'base64url'))) return;
  const {aud, iss, iat, exp, email, sub} = decode(parts[1]);
  const now = Date.now()/1000;
  if (aud !== audience || iss !== 'https://cloud.google.com/iap' ||
      !Number.isFinite(iat) || !Number.isFinite(exp) || exp <= now || iat > now + 30 ||
      exp <= iat || exp - iat > 660 || typeof sub !== 'string' || !sub ||
      typeof email !== 'string' || !email.toLowerCase().endsWith('@'+domain)) return;
  return sub;
}
