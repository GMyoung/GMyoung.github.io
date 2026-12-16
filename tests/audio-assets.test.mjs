import assert from 'node:assert/strict';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const catalog=JSON.parse(await readFile(path.join(root,'videos.json'),'utf8'));
const cache=new Map();
function asset(file) {
  const volume='https://gmyoung.github.io/karaoke-media-1/';
  return file.startsWith(volume) ? path.join(root,'../karaoke-media-1/public', file.slice(volume.length)) : path.join(root,file);
}
function duration(file) {
  if(!cache.has(file)) cache.set(file,Number(JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','json',asset(file)],{encoding:'utf8'})).format.duration));
  return cache.get(file);
}
const checks=[];
for(const entry of catalog.videos) {
  const expected=duration(entry.url);
  const single=['30-karaoke','forever-karaoke'].includes(entry.id);
  assert.deepEqual(entry.streaming.integrated.mixes.map(m=>m.value),single ? [0] : [0,20,40,60,80,100]);
  assert(entry.audio?.karaoke && (single ? !entry.audio.original : entry.audio.original),entry.id);
  const hashes=[];
  for(const type of single ? ['karaoke'] : ['original','karaoke']) {
    const file=entry.audio[type];
    assert(Math.abs(duration(file)-expected)<.15,`${entry.id} ${type} timeline length`);
    hashes.push(createHash('sha256').update(await readFile(asset(file))).digest('hex'));
  }
  if(!single) assert.notEqual(hashes[0],hashes[1],`${entry.id} soundtracks must be distinct`);
  checks.push(`${entry.id} · ${hashes.length} aligned soundtrack(s)`);
}
await mkdir(path.join(root,'test-results'),{recursive:true});
await writeFile(path.join(root,'test-results','audio-assets.json'),JSON.stringify({status:'passed',checks},null,2));
console.log(JSON.stringify({status:'passed',checks},null,2));
