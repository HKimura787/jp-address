import {openNational} from './national.mjs';
import {apiIdentity} from './google.mjs';
import {identify} from './auth.mjs';
import {service} from './service.mjs';
const {IAP_AUDIENCE, WORKSPACE_DOMAIN, PORT='8080'} = process.env;
const api=Boolean(process.env.API_AUDIENCE);
if (api===Boolean(IAP_AUDIENCE) || !WORKSPACE_DOMAIN ||
    (api && (!process.env.API_CALLER_ID || !process.env.API_CALLER || !process.env.API_SERVICE_NAME || process.env.K_SERVICE!==process.env.API_SERVICE_NAME)))
  throw Error('Invalid authentication configuration');
const dataRoot='/tmp/abr';
const national=await openNational(dataRoot);
const app = await service({dataRoot,national,batchRoot:'/tmp/batches',web:api?null:'/srv/packages/web/dist',
  authenticate: api ? (_,authorization)=>apiIdentity(authorization,process.env) : jwt => identify(jwt,IAP_AUDIENCE,WORKSPACE_DOMAIN)});
await app.listen({host:'0.0.0.0',port:Number(PORT)});
