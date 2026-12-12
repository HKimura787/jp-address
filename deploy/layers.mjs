import {areas} from './areas.mjs';
import {census} from './census.mjs';
import {places} from './places.mjs';
import {railway} from './railway.mjs';
import {json, unpack} from './objects.mjs';

export async function loadLayers(path = process.env.LAYER_MANIFEST) {
  if (!path) return {};
  const data = await json(path);
  const index = places();
  for (const layer of data.places ?? []) index.ingest(await unpack(layer));
  return {
    places: index,
    rail: data.rail ? railway(JSON.parse(await unpack(data.rail))) : undefined,
    census: data.census ? census(await unpack(data.census)) : undefined,
    area: data.area ? areas(await unpack(data.area)) : undefined,
  };
}
