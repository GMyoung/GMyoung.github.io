'use strict';

// Clean videos use two alternating bottom KTV rows with word highlighting.
// Baked-caption videos keep their smaller upcoming-line preview.
class LyricPreview {
  constructor(root, video) {
    this.root = root;
    this.video = video;
    this.overlay = root.querySelector('#lyric-preview');
    this.label = root.querySelector('.lyric-preview-label');
    this.text = root.querySelector('.lyric-preview-text');
    this.currentText = root.querySelector('.lyric-current');
    if (this.overlay && !this.currentText) {
      this.currentText = document.createElement('span');
      this.currentText.className = 'lyric-current';
      this.currentText.hidden = true;
      this.overlay.prepend(this.currentText);
    }
    this.upcomingGroup = document.createElement('div');
    this.upcomingGroup.className = 'lyric-upcoming';
    if (this.overlay) {
      this.overlay.append(this.upcomingGroup);
      this.upcomingGroup.append(this.label, this.text);
    }
    this.lines = document.createElement('div');
    this.lines.className = 'karaoke-lines';
    this.lines.hidden = true;
    this.slots = [0, 1].map(index => {
      const element = document.createElement('div');
      element.className = 'karaoke-line';
      element.dataset.slot = String(index);
      element.dataset.state = 'empty';
      this.lines.append(element);
      return { element, cue: null, state: 'empty', words: [] };
    });
    this.overlay?.append(this.lines);
    this.button = root.querySelector('#lyrics-toggle');
    this.modeButton = root.querySelector('#lyrics-mode-toggle');
    this.sizeControl = root.querySelector('#caption-size');
    this.stage = root.querySelector('.picture-stage');
    try {
      const saved = localStorage.getItem('karaoke.captionScale');
      if ([...this.sizeControl.options].some(option => option.value === saved)) this.sizeControl.value = saved;
    } catch { /* Storage can be disabled. */ }
    const resize = () => this.fitLyrics();
    this.sizeControl?.addEventListener('change', () => {
      try { localStorage.setItem('karaoke.captionScale', this.sizeControl.value); } catch {}
      resize();
    });
    video.addEventListener('resize', resize);
    window.addEventListener('resize', resize);
    if (window.ResizeObserver && this.stage) new ResizeObserver(resize).observe(this.stage);
    new MutationObserver(resize).observe(root, {attributes:true, attributeFilter:['class','style']});
    this.currentOnly = false;
    try { this.currentOnly = localStorage.getItem('karaoke.lyrics.currentOnly') === 'true'; } catch { /* Session preference still works. */ }
    this.enabled = true;
    this.cues = [];
    this.generation = 0;
    this.nativeFullscreen = false;
    this.button?.addEventListener('click', () => {
      this.enabled = !this.enabled;
      this.updateButton();
      this.updateNativeTrack();
      this.render();
      this.startClock();
    });
    this.modeButton?.addEventListener('click', () => {
      this.currentOnly = !this.currentOnly;
      try { localStorage.setItem('karaoke.lyrics.currentOnly', String(this.currentOnly)); } catch { /* Private browsing may disallow storage. */ }
      this.updateButton();
      this.updateNativeTrack();
      this.render();
      this.startClock();
    });
    for (const name of ['timeupdate', 'seeking', 'seeked', 'loadedmetadata', 'playing', 'pause', 'ended', 'ratechange']) {
      video.addEventListener(name, () => {
        if (name === 'loadedmetadata') this.updateNativeTrack();
        this.render();
        this.startClock();
      });
    }
    video.addEventListener('webkitbeginfullscreen', () => {
      this.nativeFullscreen = true;
      this.updateNativeTrack();
      this.render();
      this.startClock();
    });
    video.addEventListener('webkitendfullscreen', () => {
      this.nativeFullscreen = false;
      this.updateNativeTrack();
      this.render();
      this.startClock();
    });
    document.addEventListener('visibilitychange', () => {
      this.render();
      this.startClock();
    });
    this.updateButton();
  }

  assetUrl(value) {
    if (!value) return null;
    try {
      const url = new URL(value, document.baseURI);
      return /^https?:$/.test(url.protocol) && url.origin === location.origin ? url.href : null;
    } catch { return null; }
  }

  async open(entry) {
    this.close();
    this.showCurrent = entry.lyrics?.showCurrent === true;
    this.externalCaptions = entry.lyrics?.placement === 'bottom';
    this.japaneseLayout = entry.lyrics?.display === 'ja-en-romaji';
    this.overlay?.classList.toggle('external-captions', this.externalCaptions);
    this.overlay?.classList.toggle('ja-en-romaji', this.japaneseLayout);
    this.root.classList.toggle('external-lyrics', this.externalCaptions);
    const generation = this.generation;
    const url = this.assetUrl(entry.lyrics?.url);
    if (!url || !this.overlay) return;
    this.controller = new AbortController();
    try {
      let data = window.LibraryPreload?.instance?.lyrics.get(url);
      if (!data) {
        const response = await fetch(url, { signal: this.controller.signal, credentials: 'same-origin' });
        if (!response.ok) throw new Error('Lyrics unavailable');
        data = await response.json();
      }
      if (generation !== this.generation) return;
      this.bilingual = this.japaneseLayout || entry.lyrics.language === 'ja-Latn';
      this.overlay.classList.toggle('bilingual', this.bilingual);
      if (!Array.isArray(data.cues)) throw new Error('Invalid lyrics');
      this.cues = data.cues.filter(cue => cue && Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
        cue.start >= 0 && cue.end > cue.start && typeof cue.text === 'string' && cue.text.trim())
        .map(cue => ({ start: cue.start, end: cue.end, text: cue.text,
          backing: typeof cue.backing === 'string' ? cue.backing.trim() : '',
          japanese: typeof cue.japanese === 'string' ? cue.japanese.trim() : '',
          translation: typeof cue.translation === 'string' ? cue.translation.trim() : '',
          romaji: typeof cue.romaji === 'string' ? cue.romaji.trim() : '',
          words: this.readWords(cue), japaneseWords: this.readJapaneseWords(cue) }))
        .sort((a, b) => a.start - b.start);
      const vtt = this.assetUrl(entry.lyrics.vtt);
      if (vtt && this.cues.length) {
        this.track = document.createElement('track');
        this.track.kind = 'subtitles';
        this.track.label = this.externalCaptions ? 'Lyrics' : 'Next lyric';
        this.track.srclang = entry.lyrics.language || 'en';
        this.fullVttUrl = vtt;
        this.track.src = vtt;
        this.track.addEventListener('load', () => this.updateNativeTrack());
        this.video.append(this.track);
      }
      this.updateButton();
      this.updateNativeTrack();
      this.render();
      this.startClock();
    } catch (error) {
      if (generation !== this.generation || error.name === 'AbortError') return;
      this.cues = [];
      this.updateButton();
      this.render();
      // A missing optional lyric file must never interrupt music playback.
    }
  }

  updateButton() {
    if (this.sizeControl) {
      this.sizeControl.parentElement.hidden = !this.cues.length;
      this.sizeControl.disabled = !this.enabled;
    }
    if (this.modeButton) {
      this.modeButton.hidden = !this.cues.length || !this.showCurrent;
      this.modeButton.disabled = !this.enabled;
      this.modeButton.textContent = this.currentOnly ? 'Current only' : 'Current + next';
      this.modeButton.setAttribute('aria-pressed', String(this.currentOnly));
      this.modeButton.setAttribute('aria-label', this.currentOnly ? 'Show current and next lyrics' : 'Show only the current lyric');
      this.modeButton.title = this.currentOnly ? 'Show the next line again' : 'Hide the next line preview';
    }
    if (!this.button) return;
    this.button.hidden = !this.cues.length;
    this.button.setAttribute('aria-pressed', String(this.enabled));
    const singleOverlay = this.externalCaptions;
    this.button.textContent = `${singleOverlay ? 'Lyrics' : 'Next lyric'}: ${this.enabled ? 'on' : 'off'}`;
    this.button.setAttribute('aria-label', singleOverlay ? (this.enabled ? 'Hide lyrics' : 'Show lyrics') :
      (this.enabled ? 'Hide the next lyric preview' : 'Show the next lyric preview'));
  }

  updateNativeTrack() {
    if (!this.track?.track) return;
    const source = this.currentOnly && this.showCurrent ? this.currentOnlyTrackUrl() : this.fullVttUrl;
    if (source && this.track.getAttribute('src') !== source) {
      this.track.track.mode = 'disabled';
      this.track.src = source;
    }
    this.track.track.mode = this.nativeFullscreen && this.enabled ? 'showing' : 'disabled';
  }

  currentOnlyTrackUrl() {
    if (this.currentVttUrl) return this.currentVttUrl;
    const timestamp = seconds => {
      const ms = Math.round(seconds * 1000);
      return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
    };
    const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cues = this.cues.map((cue, index) => {
      const end = Math.min(cue.end, this.cues[index + 1]?.start ?? cue.end);
      if (end <= cue.start) return '';
      const text = this.japaneseLayout && cue.japanese ?
        [cue.japanese, cue.translation, cue.romaji].filter(Boolean).join('\n') : cue.text;
      const content = [text, cue.backing].filter(Boolean).join('\n');
      return `${timestamp(cue.start)} --> ${timestamp(end)} align:center size:92%\n${escape(content)}\n`;
    });
    // Native video fullscreen cannot render the HTML overlay. Give it only
    // active cue intervals, never the VTT's preloaded next-line preview.
    this.currentVttUrl = URL.createObjectURL(new Blob(['WEBVTT\n\n' + cues.join('\n')], { type: 'text/vtt' }));
    return this.currentVttUrl;
  }

  readWords(cue) {
    const primary = this.japaneseLayout && typeof cue.romaji === 'string' ? cue.romaji.trim() :
      this.bilingual ? cue.text.split('\n')[0] : cue.text;
    const tokens = primary.match(/\S+/g) || [];
    if (!Array.isArray(cue.words) || cue.words.length !== tokens.length) return [];
    let previous = cue.start;
    const words = [];
    for (let index = 0; index < tokens.length; index++) {
      const word = cue.words[index];
      if (!word || typeof word !== 'object' || word.text !== tokens[index] || !Number.isFinite(word.start) || !Number.isFinite(word.end) ||
          word.start < previous - .001 || word.start < cue.start - .001 || word.end > cue.end + .001 || word.end <= word.start) return [];
      words.push({ text: tokens[index], start: word.start, end: word.end });
      previous = word.start;
    }
    return words;
  }

  readJapaneseWords(cue) {
    if (!this.japaneseLayout || typeof cue.japanese !== 'string' || !Array.isArray(cue.japaneseWords)) return [];
    const compact = text => text.replace(/\s+/g, '');
    let previous = cue.start;
    const words = [];
    for (const word of cue.japaneseWords) {
      if (!word || typeof word.text !== 'string' || !compact(word.text) || !Number.isFinite(word.start) ||
          !Number.isFinite(word.end) || word.start < previous - .001 || word.start < cue.start - .001 ||
          word.end > cue.end + .001 || word.end <= word.start) return [];
      words.push({ text: word.text, start: word.start, end: word.end });
      previous = word.start;
    }
    return compact(words.map(word => word.text).join('')) === compact(cue.japanese) ? words : [];
  }

  startClock() {
    const running = this.enabled && this.externalCaptions && this.cues.length && !document.hidden &&
      !this.nativeFullscreen && !this.video.paused && !this.video.ended;
    if (!running) { this.stopClock(); return; }
    if (this.frame != null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.render();
      this.startClock();
    });
  }

  stopClock() {
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  indexAt(time) {
    // Find the most recently started cue; intervals are [start, end).
    let low = 0, high = this.cues.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.cues[mid].start <= time) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  upcoming(time) {
    const low = this.indexAt(time);
    const current = this.cues[low - 1];
    const next = this.cues[low];
    if (!next) return null;
    if (current && time < current.end && next.start - current.end <= 8) {
      return { cue: next, countdown: false };
    }
    if (next.start - time <= 5) return { cue: next, countdown: true };
    return null;
  }

  fitLyrics() {
    if (!this.stage || this.overlay?.hidden || this.root.hidden) return;
    const {clientWidth:width, clientHeight:height} = this.stage;
    if (!width || !height) return;
    const ratio = this.video.videoWidth / this.video.videoHeight || 16/9;
    const pictureHeight = Math.min(height, width / ratio);
    const scale = Number(this.sizeControl?.value) || 1;
    const factor = this.japaneseLayout ? .043 : this.externalCaptions ? .055 : .041;
    const large = Math.max(this.japaneseLayout ? 12 : 14, Math.min(width * .038, pictureHeight * factor));
    const set = px => this.overlay.style.setProperty('--lyric-px', px.toFixed(2) + 'px');
    const target = large * scale;
    set(target);
    if (!this.externalCaptions) return;
    // Measure only on phrase / geometry changes, never on the word animation clock.
    const bottom = parseFloat(getComputedStyle(this.lines).bottom) || 0;
    const limit = Math.min(height * .53, height - bottom - Math.min(height * .18, 85));
    // The row's decorative gradient extends 3% beyond both sides. Measuring
    // the grid's scrollWidth would count that halo even for a single word.
    const text = this.lines.querySelectorAll('.lyric-primary,.lyric-translation,.lyric-backing,.lyric-japanese,.lyric-english,.lyric-romaji');
    const fits = () => this.lines.offsetHeight <= limit &&
      Array.from(text).every(part => part.scrollWidth <= part.clientWidth + 1);
    if (fits()) return;
    let low = Math.min(11, target), high = target;
    for (let i = 0; i < 6; i++) {
      const mid = (low + high) / 2;
      set(mid);
      if (fits()) low = mid;
      else high = mid;
    }
    set(low);
  }

  render() {
    if (!this.overlay) return;
    const time = this.video.currentTime || 0;
    const visible = this.enabled && !this.nativeFullscreen && !this.video.ended;
    const currentOnly = this.currentOnly && this.showCurrent;
    const preview = visible && !currentOnly ? this.upcoming(time) : null;
    const candidate = this.cues[this.indexAt(time) - 1];
    const current = visible && this.showCurrent && candidate && time < candidate.end ? candidate : null;
    const changed = this.fitCurrent !== current || this.fitNext !== preview?.cue;
    this.fitCurrent = current;
    this.fitNext = preview?.cue;
    this.overlay.hidden = !preview && !current;
    this.overlay.classList.toggle('has-current', Boolean(current));
    this.overlay.classList.toggle('current-only', currentOnly);
    this.lines.hidden = !this.externalCaptions;
    if (this.externalCaptions) {
      this.currentText.hidden = true;
      this.upcomingGroup.hidden = true;
      const currentIndex = current ? this.indexAt(time) - 1 : -1;
      const nextIndex = preview ? this.indexAt(time) : -1;
      for (let index = 0; index < this.slots.length; index++) {
        const cue = currentIndex >= 0 && currentIndex % 2 === index ? current :
          nextIndex >= 0 && nextIndex % 2 === index ? preview.cue : null;
        const state = cue === current && cue ? 'current' : cue ? 'next' : 'empty';
        this.renderSlot(this.slots[index], cue, state, time);
      }
      if (changed) this.fitLyrics();
      return;
    }
    if (changed) this.fitLyrics();
    this.upcomingGroup.hidden = !preview;
    this.currentText.hidden = !current;
    if (current && this.bilingual && this.renderedCurrent !== current) {
      this.renderCue(this.currentText, current);
      this.renderedCurrent = current;
    } else if (current && !this.bilingual && this.currentText.textContent !== current.text) this.currentText.textContent = current.text;
    this.label.hidden = !preview;
    this.text.hidden = !preview;
    if (!preview) return;
    const label = preview.countdown ? `Next · starts in ${Math.max(1, Math.ceil(preview.cue.start - this.video.currentTime))}s` : 'Next';
    if (this.label.textContent !== label) this.label.textContent = label;
    if (this.renderedPreview !== preview.cue) {
      this.renderCue(this.text, preview.cue);
      this.renderedPreview = preview.cue;
    }
  }

  renderSlot(slot, cue, state, time) {
    if (slot.cue !== cue || slot.state !== state) {
      slot.cue = cue;
      slot.state = state;
      slot.element.dataset.state = state;
      slot.element.setAttribute('aria-label', state === 'current' ? 'Current lyric' : state === 'next' ? 'Upcoming lyric' : '');
      slot.words = cue ? this.renderCue(slot.element, cue, state === 'current') : [];
      if (!cue) slot.element.replaceChildren();
    }
    const sharedProgress = new Map();
    for (const word of slot.words) {
      let position = time;
      if (word.progressSource) {
        const source = word.progressSource;
        if (!sharedProgress.has(source)) {
          const painted = source.timings.reduce((sum, timing) => sum + timing.weight *
            Math.max(0, Math.min(1, (time - timing.start) / (timing.end - timing.start))), 0);
          sharedProgress.set(source, painted / source.totalWeight);
        }
        position = sharedProgress.get(source);
      }
      const progress = Math.max(0, Math.min(1, (position - word.start) / (word.end - word.start)));
      const value = `${(progress * 100).toFixed(2)}%`;
      if (word.value === value) continue;
      word.element.style.setProperty('--word-progress', value);
      word.value = value;
    }
  }

  renderCue(container, cue, karaoke = false) {
    if (this.japaneseLayout && cue.japanese) return this.renderJapaneseCue(container, cue, karaoke);
    const primary = document.createElement('span');
    primary.className = 'lyric-primary';
    const parts = cue.text.split('\n');
    const primaryText = this.bilingual ? parts.shift() : cue.text;
    const words = [];
    if (karaoke && cue.words.length) {
      let index = 0;
      for (const token of primaryText.match(/\s+|\S+/g) || []) {
        if (/^\s+$/.test(token)) { primary.append(document.createTextNode(token)); continue; }
        const timing = cue.words[index++];
        const word = document.createElement('span');
        word.className = 'karaoke-word';
        word.append(document.createTextNode(token));
        const fill = document.createElement('span');
        fill.className = 'karaoke-fill';
        fill.textContent = token;
        fill.setAttribute('aria-hidden', 'true');
        word.append(fill);
        primary.append(word);
        words.push({ element: word, start: timing.start, end: timing.end, value: null });
      }
    } else primary.textContent = primaryText;
    container.replaceChildren(primary);
    // Keep a simultaneous backing response attached to its own lead line.
    if (cue.backing) {
      const backing = document.createElement('span');
      backing.className = 'lyric-backing';
      backing.textContent = cue.backing;
      container.append(backing);
    }
    if (this.bilingual && parts.length) {
      const translation = document.createElement('span');
      translation.className = 'lyric-translation';
      translation.textContent = parts.join('\n');
      container.append(translation);
    }
    return words;
  }

  renderTimedText(container, text, timings, karaoke) {
    if (!karaoke || !timings.length) { container.textContent = text; return []; }
    // Preserve the supplied text and its spacing, including Japanese tokens
    // without spaces. Invalid token segmentation falls back to plain text.
    let cursor = 0;
    const ranges = [];
    for (const timing of timings) {
      const start = text.indexOf(timing.text, cursor);
      if (start < 0) { container.textContent = text; return []; }
      ranges.push({ timing, start });
      cursor = start + timing.text.length;
    }
    cursor = 0;
    const words = [];
    for (const { timing, start } of ranges) {
      if (start > cursor) container.append(document.createTextNode(text.slice(cursor, start)));
      const word = document.createElement('span');
      word.className = 'karaoke-word';
      word.append(document.createTextNode(timing.text));
      const fill = document.createElement('span');
      fill.className = 'karaoke-fill';
      fill.textContent = timing.text;
      fill.setAttribute('aria-hidden', 'true');
      word.append(fill);
      container.append(word);
      words.push({ element: word, start: timing.start, end: timing.end, value: null });
      cursor = start + timing.text.length;
    }
    if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)));
    return words;
  }

  renderJapaneseCue(container, cue, karaoke) {
    const pair = document.createElement('div');
    pair.className = 'lyric-language-pair';
    const japaneseColumn = document.createElement('div');
    japaneseColumn.className = 'lyric-japanese-column';
    const japanese = document.createElement('span');
    japanese.className = 'lyric-japanese';
    japanese.lang = 'ja';
    const words = this.renderTimedText(japanese, cue.japanese, cue.japaneseWords, karaoke);
    const japaneseTimings = words.length ? cue.japaneseWords : [];
    japaneseColumn.append(japanese);
    const romajiText = cue.romaji || cue.text.split('\n')[0];
    if (karaoke && romajiText && romajiText !== cue.japanese) {
      const romaji = document.createElement('span');
      romaji.className = 'lyric-romaji';
      romaji.lang = 'ja-Latn';
      words.push(...this.renderTimedText(romaji, romajiText, cue.words, true));
      japaneseColumn.append(romaji);
    }
    pair.append(japaneseColumn);
    const translation = cue.translation || cue.text.split('\n').slice(1).join('\n');
    if (translation) {
      const english = document.createElement('span');
      english.className = 'lyric-english';
      english.lang = 'en';
      words.push(...this.renderLinkedTranslation(english, translation, japaneseTimings, karaoke));
      pair.append(english);
    } else pair.classList.add('single-language');
    container.replaceChildren(pair);
    if (cue.backing) {
      const backing = document.createElement('span');
      backing.className = 'lyric-backing';
      backing.textContent = cue.backing;
      container.append(backing);
    }
    return words;
  }

  renderLinkedTranslation(container, text, sourceTimings, karaoke) {
    const tokens = text.match(/\S+/g) || [];
    if (!karaoke || !sourceTimings.length || !tokens.length) {
      container.textContent = text;
      return [];
    }
    const weight = value => Array.from(value.replace(/\s/g, '')).length;
    const timings = sourceTimings.map(timing => ({ ...timing, weight: weight(timing.text) }));
    const source = { timings, totalWeight: timings.reduce((sum, timing) => sum + timing.weight, 0) };
    const total = tokens.reduce((sum, token) => sum + weight(token), 0);
    let cursor = 0;
    // English is a translation, not a separately sung track. Its word spans
    // use normalized text positions, driven by the Japanese sweep (including
    // pauses), rather than invented English vocal timestamps.
    const spans = tokens.map(token => {
      const start = cursor / total;
      cursor += weight(token);
      return { text: token, start, end: cursor / total };
    });
    const words = this.renderTimedText(container, text, spans, true);
    for (const word of words) word.progressSource = source;
    return words;
  }

  close() {
    this.stopClock();
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
    if (this.track) {
      if (this.track.track) this.track.track.mode = 'disabled';
      this.track.remove();
      this.track = null;
    }
    if (this.currentVttUrl) URL.revokeObjectURL(this.currentVttUrl);
    this.currentVttUrl = this.fullVttUrl = null;
    this.cues = [];
    this.renderedPreview = null;
    this.renderedCurrent = null;
    for (const slot of this.slots) {
      slot.cue = null;
      slot.state = 'empty';
      slot.words = [];
      slot.element.replaceChildren();
      slot.element.dataset.state = 'empty';
    }
    this.lines.hidden = true;
    this.upcomingGroup.hidden = true;
    this.showCurrent = false;
    this.externalCaptions = false;
    this.bilingual = false;
    this.japaneseLayout = false;
    this.overlay?.classList.remove('bilingual', 'has-current', 'external-captions', 'ja-en-romaji', 'current-only');
    this.root.classList.remove('external-lyrics');
    if (this.overlay) this.overlay.hidden = true;
    if (this.text) this.text.textContent = '';
    if (this.currentText) { this.currentText.textContent = ''; this.currentText.hidden = true; }
    this.updateButton();
  }
}

window.LyricPreview = LyricPreview;
