import {createApp} from '../packages/server/dist/app.js';
import {details} from './abr.mjs';
import {loadLayers} from './layers.mjs';

const {rail,places,census,area} = await loadLayers();
const app = await createApp({
  dataRoot: process.env.JP_ADDRESS_DATA_ROOT ?? 'data',
  details: id => details({id,cities:{},shards:[]}, undefined, rail, places, census?.({}), area)
});
await app.listen({host:'127.0.0.1',port:Number(process.env.PORT || 8787)});
