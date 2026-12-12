import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createApp} from '../packages/server/dist/app.js';

export async function service({dataRoot, batchRoot, web, authenticate, national}) {
  // Only the signed-identity hook below authenticates the managed listener.
  const app = await createApp({host:'127.0.0.1', dataRoot, batchRoot, details:national?.details});
  const owners = new Map();
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({'cache-control':'private, no-store','x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'self'; img-src 'self' data: https://cyberjapandata.gsi.go.jp; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      'referrer-policy':'no-referrer'});
    try { request.principal = await authenticate(request.headers['x-goog-iap-jwt-assertion'],request.headers['x-jp-address-identity'] ?? request.headers.authorization); }
    catch { request.principal = null; }
    if (!request.principal) return reply.code(403).send({error:'authentication required'});
    if (request.method === 'POST' && request.headers.origin && request.headers.origin !== 'https://' + request.headers.host)
      return reply.code(403).send({error:'origin rejected'});
    const route = request.routeOptions.url || '';
    if (route.startsWith('/v1/')) await national?.refresh();
    if (route.startsWith('/v1/dataset/refresh')) return reply.code(403).send({error:'read-only'});
    if (route.startsWith('/v1/batches/:id') && owners.get(request.params.id) !== request.principal)
      return reply.code(404).send({error:'batch not found'});
  });
  app.addHook('preSerialization', async (request, reply, body) => {
    if (request.routeOptions.url === '/v1/batches' && [200,202].includes(reply.statusCode) && body?.id) {
      owners.set(body.id, request.principal);
      setTimeout(() => owners.delete(body.id), 900000).unref();
    }
    return body;
  });
  if(!web)return app;
  const asset = (path, file, type) => {
    const data = readFileSync(join(web,file));
    app.get(path, async (_,reply) => reply.type(type).send(data));
  };
  asset('/', 'index.html', 'text/html; charset=utf-8');
  for (const file of readdirSync(join(web,'assets'))) {
    if (/^[\w-]+\.(js|css)$/.test(file)) asset('/assets/'+file,'assets/'+file,
      file.endsWith('.js') ? 'text/javascript' : 'text/css');
  }
  return app;
}
