import {loadLayers} from './layers.mjs';
import {mkdir,writeFile,rename} from 'node:fs/promises';
import {verifyGeneration} from '../packages/indexer/dist/index.js';
import {details} from './abr.mjs';
import {json,unpack} from './objects.mjs';

export async function openNational(root){
  const {rail,places,census,area}=await loadLayers();
  const versions=new Map();
  let current,next=0,pending;
  async function load(){
    const {id}=await json('current.json');
    if(!/^jp-address-publish-[a-z0-9]+$/.test(id))throw Error('invalid release');
    if(current===id)return;
    const release=await json('releases/'+id+'/release.json');
    const {manifest,blobs,readings}=release;
    if(release.id!==id||manifest.generation_id!==id)throw Error('mixed release');
    const path=root+'/generations/'+id;
    await mkdir(path,{recursive:true});
    for(const file of manifest.files){
      if(!/^[a-z]+\.(json|sqlite)$/.test(file.path))throw Error('invalid path '+file.path);
      await writeFile(path+'/'+file.path,await unpack(blobs[file.path]));
    }
    await writeFile(path+'/manifest.json',JSON.stringify(manifest));
    await writeFile(path+'/readings.json',await unpack(readings));
    verifyGeneration({id,path,manifest});
    versions.set(id,details(release,unpack,rail,places,census?.(release.cities),area));
    await writeFile(root+'/next.json',JSON.stringify({generation_id:id,switched_at:new Date().toISOString()}));
    await rename(root+'/next.json',root+'/current.json');
    process.env.JP_ADDRESS_READINGS=path+'/readings.json';
    current=id;
    console.log('ABR ready',id);
  }
  async function refresh(){
    if(pending)return pending;
    if(Date.now()<next)return;
    next=Date.now()+300000;
    pending=load().catch(e=>{if(!current)throw e; console.error('ABR update failed',e);}).finally(()=>{pending=null;});
    return pending;
  }
  await refresh();
  return {refresh,details:id=>versions.get(id)};
}
