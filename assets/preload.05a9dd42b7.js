'use strict';
// Only versioned, finite HLS assets belonging to this library are cached.
// No worker or interception of requests from other pages on this origin.
class LibraryPreload {
  static cacheName = 'harvey-karaoke-media-v1';
  static constrained(connection) {
    return Boolean(connection?.saveData || connection?.type === 'cellular' ||
      ['slow-2g','2g','3g'].includes(connection?.effectiveType) || (connection?.downlink > 0 && connection.downlink < 1.5));
  }

  static decode(bytes, song) {
    const end = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 65536)).indexOf(10);
    if (end < 1 || bytes.byteLength !== song.intro.bytes) throw Error('Incomplete opening');
    const index = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,0,end)));
    const parts = new Map();
    let offset = end+1;
    for (const [url, length] of index) {
      if (!/^https:\/\/gmyoung\.github\.io\/(?:karaoke-media-1\/)?media\/[\w./-]+$/.test(url) ||
          !Number.isSafeInteger(length) || length <= 0 || parts.has(url)) throw Error('Invalid opening');
      parts.set(url, new Uint8Array(bytes,offset,length));
      offset += length;
    }
    const mix = song.streaming.integrated.mixes.find(item => item.value === (song.defaultAudio === 'original' ? 100 : 0));
    if (offset !== bytes.byteLength || !parts.has(mix.url)) throw Error('Opening does not match this mix');
    return parts;
  }

  static segments(parts) {
    const result = [];
    for (const [url, bytes] of parts) {
      if (!url.endsWith('/index.m3u8') || !(/\/360\/index\.m3u8$/.test(url) || url.includes('/audio/'))) continue;
      for (const line of new TextDecoder().decode(bytes).split(/\r?\n/)) {
        if (!/^segment-\d+\.m4s$/.test(line)) continue;
        const link = new URL(line,url).href;
        if (!parts.has(link)) result.push(link);
      }
    }
    return result;
  }

  constructor() {
    LibraryPreload.instance = this;
    this.dialog = document.querySelector('#preload-panel');
    this.openButton = document.querySelector('#open-preload');
    this.openButton.onclick = () => this.dialog.showModal();
    this.dialog.querySelectorAll('[data-mode]').forEach(button => {
      button.onclick = () => this.setMode(button.dataset.mode);
    });
    this.clearButton = this.dialog.querySelector('#clear-cache');
    this.clearButton.onclick = () => this.clear();
    this.songs = [];
    this.lyrics = new Map();
    this.parts = new Map();
    this.ready = new Set();
    this.saved = new Set();
    this.mode = 'auto';
    try { if (localStorage.getItem('karaoke.preload') === 'off') this.mode = 'off'; } catch {}
    this.token = 0;
    this.requests = new Set();
    this.downloaded = 0;
    this.update('Loading songs…');
    for (const type of ['online','offline']) addEventListener(type, () => this.schedule());
    addEventListener('pageshow', event => { if (event.persisted) this.schedule(); });
    addEventListener('pagehide', () => this.cancel());
    navigator.connection?.addEventListener?.('change', () => {
      const limited = LibraryPreload.constrained(navigator.connection);
      if (limited === this.limited) return;
      this.limited = limited;
      if (limited) this.override = false;
      this.schedule();
    });
  }

  async start(videos) {
    this.limited = LibraryPreload.constrained(navigator.connection);
    this.songs = videos.filter(song => song.intro);
    this.native = !window.Hls?.isSupported() || window.AdaptiveStream.prefersNative(document.querySelector('#player'));
    this.total = this.songs.reduce((sum,song) => sum+song.intro.bytes+song.intro.remaining,0);
    this.intros = this.songs.reduce((sum,song) => sum+song.intro.bytes,0);
    this.dialog.querySelector('#preload-note').textContent = this.native ?
      'This device manages its own stream buffer. Song openings use the browser’s media cache when available.' :
      'Prepare the first 8 seconds of each song and the start of the alternate vocal track. About ' + (this.intros/1e6).toFixed(1) + ' MB, plus lyrics.';
    if (!this.native) {
      try {
        this.cache = await caches.open(LibraryPreload.cacheName);
        const keys = await this.cache.keys();
        this.saved = new Set(keys.map(key => key.url));
      } catch { this.cache = null; }
    }
    this.dialog.querySelector('#full-note').textContent = this.cache ?
      'Full library saves 360p video and all available vocal mixes on this device (about ' + Math.ceil(this.total/1e6) + ' MB). Keep this tab open. HD streams on demand. Downloads pause during playback.' :
      'Full-library saving needs browser storage and the web HLS player. Normal streaming is still available.';
    this.started = true;
    // Restore already downloaded openings even when new transfers are paused.
    const token = this.token;
    await Promise.all(this.songs.map(async song => {
      const url = new URL(song.intro.url, document.baseURI).href;
      if (!this.saved.has(url)) return;
      try {
        const bytes = await this.read(url);
        if (bytes && this.token === token) {
          for (const [link,data] of LibraryPreload.decode(bytes,song)) this.parts.set(link,data);
          this.ready.add(song.id);
        }
        const lyric = song.lyrics && new URL(song.lyrics.url,document.baseURI).href;
        if (this.saved.has(lyric)) {
          const data = await (await this.cache.match(lyric))?.json();
          if (data?.cues && this.token === token) this.lyrics.set(lyric,data);
        }
      } catch { /* Missing entries can be fetched during normal preload. */ }
    }));
    this.schedule();
  }

  update(label) {
    const full = this.mode === 'full' && this.ready.size === this.songs.length && this.segmentTotal > 0;
    const progress = this.dialog.querySelector('progress');
    progress.max = Math.max(1,full ? this.segmentTotal : this.songs.length);
    progress.value = full ? this.downloaded : this.ready.size;
    this.openButton.classList.toggle('busy',Boolean(this.busy));
    document.querySelector('#preload-summary').textContent = this.mode === 'off' ? 'Off' :
      full ? Math.floor(100*progress.value/progress.max) + '%' : this.songs.length ? this.ready.size + '/' + this.songs.length : '';
    this.dialog.querySelector('#preload-status').textContent = label;
    for (const button of this.dialog.querySelectorAll('[data-mode]')) {
      button.disabled = !this.started || this.clearing || (button.dataset.mode === 'full' && !this.cache);
      button.setAttribute('aria-pressed', String(this.mode === button.dataset.mode));
    }
    this.clearButton.hidden = !this.cache;
    this.clearButton.disabled = Boolean(this.clearing);
  }

  setMode(mode) {
    this.mode = mode;
    this.override = mode !== 'off';
    try { localStorage.setItem('karaoke.preload', mode === 'off' ? 'off' : 'auto'); } catch {}
    this.schedule();
  }

  async clear() {
    this.clearing = true;
    this.setMode('off');
    this.ready.clear();
    this.saved.clear();
    this.lyrics.clear();
    this.parts.clear();
    this.downloaded = 0;
    try {
      await caches.delete(LibraryPreload.cacheName);
      this.cache = await caches.open(LibraryPreload.cacheName);
      this.clearing = false;
      this.update('Saved media cleared. Preloading is paused.');
    } catch {
      this.clearing = false;
      this.update('Could not clear browser storage.');
    }
  }

  hold(busy) {
    this.playing = busy;
    this.schedule();
  }
  prioritize(song) { this.favorite = song; }
  cancel() {
    this.token++;
    for (const controller of this.requests) controller.abort();
    this.busy = false;
  }
  schedule() {
    this.cancel();
    if (!this.started) return;
    if (this.mode === 'off') return this.update('Preloading paused');
    if (this.playing) return this.update('Paused for playback');
    if (!this.songs.length) return this.update('No openings available');
    if (!this.override && this.limited) {
      return this.update('Paused to save data. Choose a mode to continue.');
    }
    this.busy = true;
    const token = this.token;
    this.run(token).catch(error => {
      if (this.token !== token) return;
      this.cancel();
      this.update(error.name === 'QuotaExceededError' ? 'Storage is full. The saved songs are still available.' : 'Preload interrupted. Choose a mode to resume.');
    });
  }

  async fetchMedia(url, token, save = true) {
    for (let attempt = 0; ; attempt++) {
      try { return await this.fetchOnce(url,token,save); }
      catch (error) {
        if (token !== this.token || !navigator.onLine || attempt >= 2 || error.name === 'QuotaExceededError' || error.permanent) throw error;
        await new Promise(resolve => setTimeout(resolve, 900 * (attempt + 1)));
        if (token !== this.token) throw error;
      }
    }
  }
  async fetchOnce(url, token, save) {
    const cache = save && this.cache;
    if (cache && this.saved.has(url)) {
      const hit = await cache.match(url);
      if (hit) return hit;
      this.saved.delete(url);
    }
    if (token !== this.token || !navigator.onLine) throw Error('Paused');
    const controller = new AbortController();
    this.requests.add(controller);
    const timeout = setTimeout(() => controller.abort(),15000);
    try {
      const response = await fetch(url,{cache:'force-cache',priority:'low',signal:controller.signal});
      if (response.status !== 200 || response.headers.get('Content-Type')?.includes('text/html')) {
        throw Object.assign(Error('Media unavailable'), {permanent:response.status < 500});
      }
      const data = await response.arrayBuffer();
      if (!data.byteLength || token !== this.token) throw Error('Interrupted');
      const copy = new Response(data);
      if (cache) {
        try { await cache.put(url,copy.clone()); }
        catch (error) {
          // A disabled or exhausted cache must not break the in-memory openings.
          if (!url.endsWith('.bin')) throw error;
          return copy;
        }
        if (token === this.token) this.saved.add(url);
      }
      return copy;
    } finally {
      this.requests.delete(controller);
      clearTimeout(timeout);
    }
  }

  // On native HLS the browser, not our JS loader, requests the media.
  async warmNative(song, token) {
    const mix = song.streaming.integrated.mixes.find(item => item.value === (song.defaultAudio === 'original' ? 100 : 0));
    const text = async url => (await this.fetchMedia(url,token,false)).text();
    const master = await text(mix.url);
    const audio = master.match(/^#EXT-X-MEDIA:TYPE=AUDIO,.*DEFAULT=YES,.*URI="([^"]+)"/m)?.[1];
    const video = master.split(/\r?\n/).find(line => line && !line.startsWith('#'));
    for (const uri of [audio,video]) {
      if (!uri) throw Error('Missing track');
      const url = new URL(uri,mix.url);
      const playlist = await text(url);
      const init = playlist.match(/#EXT-X-MAP:URI="([^"]+)"/)?.[1];
      const segment = playlist.split(/\r?\n/).find(line => line && !line.startsWith('#'));
      if (!init || !segment) throw Error('Missing fragment');
      for (const part of [init,segment]) await this.fetchMedia(new URL(part,url),token,false);
    }
  }

  async prepare(song, token) {
    if (this.native) await this.warmNative(song,token);
    else {
      const url = new URL(song.intro.url,document.baseURI).href;
      const bytes = await (await this.fetchMedia(url,token)).arrayBuffer();
      if (token !== this.token) return;
      let parts;
      try { parts = LibraryPreload.decode(bytes,song); }
      catch (error) {
        this.saved.delete(url);
        await this.cache?.delete(url);
        throw error;
      }
      for (const [link,data] of parts) this.parts.set(link,data);
    }
    if (token === this.token) this.ready.add(song.id);
  }

  async prepareLyrics(song, token) {
    if (!song.lyrics?.url) return;
    const url = new URL(song.lyrics.url,document.baseURI);
    if (url.origin !== location.origin || this.lyrics.has(url.href)) return;
    const response = await this.fetchMedia(url.href,token);
    const data = await response.json();
    if (token === this.token && Array.isArray(data.cues)) this.lyrics.set(url.href,data);
  }

  async run(token) {
    const pending = new Set(this.songs.filter(song => !this.ready.has(song.id)));
    this.update('Preparing song openings…');
    const worker = async () => {
      while (pending.size && token === this.token) {
        const song = pending.has(this.favorite) ? this.favorite : pending.values().next().value;
        pending.delete(song);
        try { await this.prepare(song,token); }
        catch (error) {
          if (error.name === 'QuotaExceededError') throw error;
          // Continue with the other songs. Foreground playback can always use HLS.
        }
        if (token === this.token) this.update(this.ready.size + ' of ' + this.songs.length + ' openings prepared');
      }
    };
    await Promise.all([worker(),worker()]);
    if (token !== this.token) return;
    if (this.ready.size < this.songs.length) {
      this.busy = false;
      this.update(navigator.onLine ? 'Some openings are unavailable. Choose a mode to retry.' : 'Offline. Waiting for a connection.');
      return;
    }
    for (const song of this.songs) {
      if (token !== this.token) return;
      try { await this.prepareLyrics(song, token); }
      catch { /* Playback can request optional captions directly. */ }
    }
    if (token !== this.token) return;
    if (this.mode !== 'full') {
      this.busy = false;
      return this.update(this.native ? 'Opening requests completed' : 'All song openings ready');
    }

    const segments = LibraryPreload.segments(this.parts);
    this.segmentTotal = segments.length;
    const queue = segments.filter(url => !this.saved.has(url));
    this.downloaded = segments.length - queue.length;
    this.update('Saving video and vocals…');
    const save = async () => {
      while (queue.length && token === this.token) {
        const url = queue.shift();
        await this.fetchMedia(url,token);
        if (token !== this.token) return;
        this.downloaded++;
        if (this.downloaded % 10 === 0) this.update('Saving video and vocals · ' + Math.floor(100*this.downloaded/segments.length) + '%');
      }
    };
    await Promise.all([save(),save(),save()]);
    if (token !== this.token) return;
    this.busy = false;
    this.update('360p video and all vocal mixes saved');
  }

  // The player only waits for storage on known hits. On a miss the original
  // XHR loader still owns range requests, timeouts, cancellation and fallback.
  async read(url) {
    if (this.parts.has(url)) return this.parts.get(url).slice().buffer;
    if (this.saved.has(url) && this.cache) return (await this.cache.match(url))?.arrayBuffer();
  }
  hlsConfig(Hls) {
    const preload = this;
    class MediaLoader extends Hls.DefaultConfig.loader {
      load(context, config, callbacks) {
        const url = context.url;
        if (context.rangeEnd || !(preload.parts.has(url) || preload.saved.has(url))) {
          return super.load(context,config,callbacks);
        }
        this.context = context;
        this.callbacks = callbacks;
        const start = performance.now();
        preload.read(url).catch(() => null).then(bytes => {
          if (!this.callbacks || this.cancelled) return;
          if (!bytes) return super.load(context,config,callbacks);
          const stats = this.stats;
          const data = context.responseType === 'arraybuffer' ? bytes : new TextDecoder().decode(bytes);
          stats.loading.start = start;
          stats.loading.first = stats.loading.end = performance.now();
          stats.total = stats.loaded = bytes.byteLength;
          stats.fromLibrary = true;
          callbacks.onProgress?.(stats,context,data,null);
          this.callbacks?.onSuccess({url,data,code:200},stats,context,null);
        });
      }
      abort() { this.cancelled = true; super.abort(); }
    }
    // Reading from RAM is not a network throughput sample. Keep ABR conservative.
    class NetworkABR extends Hls.DefaultConfig.abrController {
      onFragBuffered(event, data) {
        if (!data.frag.stats.fromLibrary) super.onFragBuffered(event,data);
      }
    }
    return {loader:MediaLoader,abrController:NetworkABR};
  }
}
window.LibraryPreload = LibraryPreload;
