import {readFileSync} from 'node:fs';
import {hash} from '../deploy/objects.mjs';

function describe(key) {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.\/-]*$/.test(key) || key.includes('..')) throw Error('Invalid layer path');
  const data = readFileSync(key);
  return {key, size:data.length, sha256:hash(data)};
}
const result = {places:[]};
for (const arg of process.argv.slice(2)) {
  const [kind, file] = arg.split('=');
  if (kind === 'places') result.places.push(describe(file));
  else if (['rail','area','census'].includes(kind)) result[kind] = describe(file);
  else throw Error('Unknown layer type');
}
console.log(JSON.stringify(result, null, 2));
