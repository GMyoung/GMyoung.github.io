import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {test} from 'node:test';

const read = path => readFile(new URL('../' + path,import.meta.url));
const {videos} = JSON.parse(await read('videos.json'));
globalThis.window = {};
await import('../preload.js');
const {LibraryPreload} = globalThis.window;
delete globalThis.window;

test('each song has its own widescreen WebP cover, independent of the player poster', async () => {
  const images = new Set();
  for (const song of videos) {
    assert(song.cover && song.cover !== song.poster,song.id);
    const bytes = await read(song.cover);
    assert.equal(bytes.toString('ascii',8,12),'WEBP',song.id);
    const format = bytes.toString('ascii',12,16);
    const [width,height] = format === 'VP8X' ? [bytes.readUIntLE(24,3)+1,bytes.readUIntLE(27,3)+1]
      : format === 'VP8L' ? [(bytes.readUInt16LE(21)&16383)+1,((bytes.readUInt32LE(21)>>>14)&16383)+1]
      : format === 'VP8 ' ? [bytes.readUInt16LE(26)&16383,bytes.readUInt16LE(28)&16383] : [0,0];
    assert(width > 0 && width * 9 === height * 16,song.id);
    const id = createHash('sha256').update(bytes).digest('hex');
    assert(!images.has(id),song.id);
    images.add(id);
  }
});

test('Die For You is selectable once, with synchronized lyrics and both tracks', () => {
  const entries = videos.filter(v => v.artist === 'Joji' && v.title === 'Die For You');
  assert.equal(entries.length,1);
  assert(entries[0].lyrics.showCurrent && entries[0].karaoke);
  assert(entries[0].audio.karaoke && entries[0].audio.original);
});
test('Earrings has one synchronized edition including the final vocal and the instrumental break', async () => {
  const entries = videos.filter(v => v.artist === 'Malcolm Todd' && v.title === 'Earrings');
  assert.equal(entries.length,1);
  const [song] = entries;
  assert(song.karaoke && song.lyrics.showCurrent && song.audio.karaoke && song.audio.original);
  assert.equal(song.defaultAudio,'karaoke');
  assert.deepEqual(song.streaming.videoOnly.variants.map(v => v.height),[360,720,1080]);
  const {cues} = JSON.parse(await read(song.lyrics.url));
  assert(cues[0].start < 2 && cues.at(-1).end > 150 && cues.at(-1).end <= 152);
  assert(!cues.some(cue => cue.start < 68 && cue.end > 52));
  const native = (await read(song.lyrics.vtt)).toString();
  let end = 0;
  for (const cue of cues) {
    assert(cue.start >= end && cue.end > cue.start);
    assert(native.includes(cue.text));
    assert.equal(cue.words.map(w => w.text).join(' '),cue.text);
    end = cue.start;
    for (const word of cue.words) {
      assert(word.start >= end && word.end > word.start && word.end <= cue.end);
      end = word.end;
    }
    end = cue.end;
  }
});
test('Vampira outro advances on the vocal, not halfway through the line', async () => {
  const {lyrics} = videos.find(v => v.id === 'vampira-karaoke');
  const {cues} = JSON.parse(await read(lyrics.url));
  const phrase = "Just bite my neck until it's red";
  const lines = cues.filter(cue => cue.text === phrase);
  assert.equal(lines.length,1);
  const [line] = lines;
  assert(line.start >= 86.4 && line.start <= 86.8 && line.end >= 94 && line.end < 94.5);
  assert.equal(line.words.map(w => w.text).join(' '),phrase);
  for (const [time,text] of [[86.75,'Just'],[88.6,'neck'],[92.7,'red']]) {
    assert.equal(line.words.find(w => w.start <= time && time < w.end)?.text,text);
    assert.deepEqual(cues.filter(c => c.start <= time && time < c.end),[line]);
  }
  const native = (await read(lyrics.vtt)).toString().replace(/\r/g,'').split('\n\n');
  const active = native.find(block => block.includes('00:01:26.560 --> 00:01:34.240'));
  assert(active?.includes(phrase));
  assert(!active.includes('blood all out'));
});
test('automatic downloads respect metering and slow connections', () => {
  for (const value of [{saveData:true},{type:'cellular'},{effectiveType:'2g'},{effectiveType:'3g'},{downlink:.25}]) {
    assert.equal(LibraryPreload.constrained(value),true);
  }
  assert.equal(LibraryPreload.constrained({effectiveType:'4g',downlink:20}),false);
});
test('published openings are immutable and cover actual HLS video, audio and all available mixes', async () => {
  for (const song of videos) {
    const {intro} = song;
    const file = await read(intro.url);
    assert(intro.url.includes(createHash('sha256').update(file).digest('hex').slice(0,12)));
    const bytes = Uint8Array.from(file).buffer;
    const parts = LibraryPreload.decode(bytes,song);
    assert.throws(() => LibraryPreload.decode(bytes.slice(0,-1),song));
    assert.throws(() => LibraryPreload.decode(bytes,{...videos.find(other => other !== song),intro}));
    const mix = song.streaming.integrated.mixes.find(m => m.value === (song.defaultAudio === 'original' ? 100 : 0));
    const master = new TextDecoder().decode(parts.get(mix.url));
    const audio = [...master.matchAll(/#EXT-X-MEDIA:TYPE=AUDIO,.*?URI="([^"]+)"/g)];
    assert.equal(audio.length,song.streaming.integrated.mixes.length);
    const remaining = new Set(LibraryPreload.segments(parts));
    for (const url of [master.split(/\r?\n/).find(line => line.startsWith('https:')),...audio.map(m => m[1])]) {
      const playlist = new TextDecoder().decode(parts.get(url));
      assert(playlist.startsWith('#EXTM3U'));
      assert(parts.has(new URL('init.mp4',url).href));
      const fragments = playlist.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
      for (const [i,line] of fragments.entries()) {
        const fragment = new URL(line,url).href;
        if (i < 2 && (url.includes('/360/') || url.includes('/' + mix.value + '/index.m3u8'))) assert(parts.has(fragment),fragment);
        assert.notEqual(remaining.has(fragment),parts.has(fragment),fragment);
      }
    }
  }
});
test('cached transfers do not become bandwidth estimates and late reads cannot revive a cancelled load', async () => {
  const song = videos[0];
  const parts = LibraryPreload.decode(Uint8Array.from(await read(song.intro.url)).buffer,song);
  const preload = Object.assign(Object.create(LibraryPreload.prototype),{parts,saved:new Set()});
  const config = preload.hlsConfig({DefaultConfig:{
    loader:class {stats={loading:{}}; abort() {} load() { this.network=true; }},
    abrController:class { onFragBuffered() { this.samples++; } samples=0; }
  }});
  const abr = new config.abrController();
  const url = [...parts.keys()].find(item => item.endsWith('.m4s'));
  const context = {url,responseType:'arraybuffer'};
  const readFragment = () => new Promise(resolve => new config.loader().load(context,{},{
    onSuccess(response,stats) { abr.onFragBuffered('',{frag:{stats}}); resolve(response.data); }
  }));
  const first = await readFragment();
  structuredClone(first,{transfer:[first]});
  assert((await readFragment()).byteLength > 0,'Playback must not detach stored media');
  assert.equal(abr.samples,0);
  abr.onFragBuffered('',{frag:{stats:{}}});
  assert.equal(abr.samples,1);
  const miss = new config.loader();
  miss.load({...context,url:url+'?uncached'}, {}, {});
  assert(miss.network);
  const cancelled = new config.loader();
  let delivered = false;
  cancelled.load(context,{}, {onSuccess() { delivered=true; }});
  cancelled.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert(!delivered);
});

test('Spaces and /k/ open the live Carolynist catalog and keep the other spaces local', async () => {
  const catalog = 'https://carolynist.pages.dev/karaoke';
  for (const file of ['index.template.html', 'index.html']) {
    const home = (await read(file)).toString();
    const target = label => home.match(new RegExp('<a\\b(?=[^>]*aria-labelledby="' + label + '")[^>]*href="([^"]+)"'))?.[1];
    assert.equal(target('music-title'), catalog, file);
    assert.equal(target('ink-title'), 'ink/', file);
    assert.equal(target('drive-title'), 'car-game/?edition=world', file);
  }
  const shortcut = (await read('k/index.html')).toString();
  assert.equal(shortcut.match(/<meta\b(?=[^>]*http-equiv="refresh")[^>]*content="0;url=([^"]+)"/i)?.[1], catalog);
  assert.equal(shortcut.match(/<a\b[^>]*href="([^"]+)"/i)?.[1], catalog);
});
