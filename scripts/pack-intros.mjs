/** Prepare immutable, one-request HLS openings from the two existing Pages checkouts.
 * Run when media changes. CI publishes the prepared files without a second checkout.
 */
import {mkdir, readFile, writeFile, stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://gmyoung.github.io/';
const content = JSON.parse(await readFile(path.join(root, 'videos.json'), 'utf8'));
const directory = path.join(root, 'assets/starts');
await mkdir(directory, {recursive:true});

function local(url) {
  const parsed = new URL(url, origin);
  if (parsed.origin !== new URL(origin).origin || !/^\/(karaoke-media-1\/)?media\/[\w./-]+$/.test(parsed.pathname)) {
    throw new Error('Expected a local versioned HLS file: ' + url);
  }
  return path.join(root, parsed.pathname.replace(/^\/karaoke-media-1\//, '../karaoke-media-1/public/'));
}
const files = (text, url) => text.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => new URL(line, url).href);
let total = 0, readyBytes = 0;
for (const song of content.videos) {
  const mixes = song.streaming.integrated.mixes;
  const mix = mixes.find(item => item.value === (song.defaultAudio === 'original' ? 100 : 0));
  const parts = new Map();
  async function include(url) {
    const bytes = await readFile(local(url));
    parts.set(url, bytes);
    return bytes.toString('utf8');
  }
  const master = await include(mix.url);
  const audio = [...master.matchAll(/#EXT-X-MEDIA:TYPE=AUDIO,.*?URI="([^"]+)"/g)].map(m => new URL(m[1], mix.url).href);
  const levels = files(master, mix.url);
  if (audio.length !== mixes.length || !levels[0]?.includes('/360/')) throw Error(song.id + ' has unexpected HLS tracks');
  // Include two video and default audio fragments, plus the first fragment at
  // the other end of the vocal slider. Other mixes share the video.
  let remaining = 0;
  for (const uri of [...levels, ...audio]) {
    const playlist = await include(uri);
    if (levels.includes(uri) && uri !== levels[0]) continue;
    const map = playlist.match(/#EXT-X-MAP:URI="([^"]+)"/);
    if (!map || !playlist.includes('#EXT-X-ENDLIST')) throw Error('Expected fMP4 VOD: ' + uri);
    await include(new URL(map[1], uri).href);
    const segments = files(playlist, uri);
    const count = uri === levels[0] || uri.includes('/' + mix.value + '/index.m3u8') ? 2 : /\/(0|100)\/index\.m3u8$/.test(uri) ? 1 : 0;
    for (const segment of segments.slice(0, count)) await include(segment);
    for (const segment of segments.slice(count)) remaining += (await stat(local(segment))).size;
  }
  const header = Buffer.from(JSON.stringify([...parts].map(([url, data]) => [url, data.length])) + '\n');
  const pack = Buffer.concat([header, ...parts.values()]);
  const digest = createHash('sha256').update(pack).digest('hex').slice(0, 12);
  const name = song.id + '.' + digest + '.bin';
  await writeFile(path.join(directory, name), pack);
  song.intro = {url:'assets/starts/' + name, bytes:pack.length, remaining};
  total += pack.length;
  readyBytes += pack.length + remaining;
}
await writeFile(path.join(root, 'videos.json'), JSON.stringify(content, null, 2) + '\n');
console.log({songs:content.videos.length, introBytes:total, allMixesAnd360pBytes:readyBytes});
