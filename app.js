'use strict';
const $ = selector => document.querySelector(selector);
const list = $('#video-list'), search = $('#search'), message = $('#message');
const player = $('#player'), panel = $('#player-panel'), browse = $('#browse');
const cinema = new CinemaPlayer(panel);
const preloader = new LibraryPreload();
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const stage = $('.stage'), plate = $('.plate'), canvas = $('.plate canvas');
const ctx = canvas.getContext('2d', {alpha:false});
const desktop = matchMedia('(min-width:901px)');
let videos = [], filtered = [], selectedFilter = 'all', active = null, trigger;
let frame = 0, raf, lastDraw = 0, lastFrame = -1;

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value, location.href);
    return url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === location.origin) ? url.href : null;
  } catch { return null; }
}

// One contact sheet keeps all exposures in a single request and prevents
// blank frames on a slow connection. The opening advances only at the top.
const portrait = new Image();
const frameCount = 8;
portrait.onload = () => draw(true);
portrait.src = 'assets/vocalist-01.webp';
function draw(force) {
  if (!portrait.naturalWidth || (!force && lastFrame === frame)) return;
  lastFrame = frame;
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return;
  const sw = portrait.naturalWidth / 4, sh = portrait.naturalHeight / 2;
  // Keep the microphone in the composition even on narrow portrait screens.
  const height = Math.min(h, w * 1.72);
  const width = height * sw / sh;
  ctx.fillStyle = '#0b0b0b';
  ctx.fillRect(0,0,w,h);
  const sides = Math.ceil(w / (2 * width));
  for (let offset = -sides; offset <= sides; offset++) {
    const n = (frame + frameCount + (offset % 4) * 2) % frameCount;
    ctx.globalAlpha = offset === 0 ? 1 : .49;
    const x = Math.max((w-width)/2, -width * .025) + offset * (width+4);
    ctx.drawImage(portrait, (n%4)*sw+2, Math.floor(n/4)*sh+2, sw-4, sh-4,
      Math.round(x), (h-height)/2, Math.ceil(width), height);
  }
  ctx.globalAlpha = 1;
}
function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 1.5, 2000/innerWidth);
  canvas.width = Math.round(innerWidth*dpr);
  canvas.height = Math.round(stage.clientHeight*dpr);
  draw(true);
  update();
}
let pending = false;
function update() {
  pending = false;
  if (!panel.hidden) return;
  const split = Math.min(1, Math.max(0, scrollY / $('#top').offsetHeight));
  const shift = desktop.matches ? split * 50 : 0;
  stage.style.clipPath = 'inset(0 ' + shift + '% 0 0)';
  plate.style.transform = 'translateX(' + (-shift / 2) + 'vw)';
  stage.classList.toggle('in-list', split > .87);
  if (scrollY > 0 && !motion.matches) {
    cancelAnimationFrame(raf);
    frame = Math.floor(scrollY / 58) % frameCount;
    draw();
  }
  if (split < .5) return;
  let nearest, distance = Infinity;
  for (const row of list.children) {
    const rect = row.getBoundingClientRect();
    const d = Math.abs((rect.top+rect.bottom-innerHeight)/2);
    if (d < distance) { nearest = row; distance = d; }
  }
  if (active === nearest) return;
  active?.classList.remove('is-active');
  active = nearest;
  active?.classList.add('is-active');
  $('#active-number').textContent = active ? active.dataset.number + ' / ' + videos.length : '';
  $('#active-artist').textContent = active?.dataset.artist || '';
  stage.style.setProperty('--tone', active?.style.getPropertyValue('--tone') || '#0b0b0b');
}
function requestUpdate() {
  if (!pending) { pending = true; requestAnimationFrame(update); }
}
function advancePortrait(time) {
  if (scrollY > 0 || motion.matches || !panel.hidden || document.hidden) return;
  if (time - lastDraw >= 175) {
    frame = (frame+1)%frameCount;
    lastDraw = time;
    draw();
  }
  raf = requestAnimationFrame(advancePortrait);
}
function resumeVocalist() {
  cancelAnimationFrame(raf);
  if (!scrollY && panel.hidden && !document.hidden && !motion.matches) raf = requestAnimationFrame(advancePortrait);
}
addEventListener('scroll', () => { requestUpdate(); if (scrollY === 0) resumeVocalist(); }, {passive:true});
addEventListener('resize', resize);
motion.addEventListener?.('change', resumeVocalist);
document.addEventListener('visibilitychange', resumeVocalist);
resize();
resumeVocalist();

function playSong(song, source) {
  const url = safeUrl(song.url);
  if (!url) return;
  preloader.hold(true);
  trigger = source;
  $('#player-title').textContent = song.title + '  —  ' + song.artist;
  panel.hidden = false;
  document.body.classList.add('watching');
  browse.inert = true;
  const audio = Object.fromEntries(Object.entries(song.audio || {}).map(([name,value]) => [name,safeUrl(value)]));
  cinema.open({...song,audio},url,true);
  player.focus({preventScroll:true});
  panel.scrollTop = 0;
}
async function closePlayer() {
  if (panel.hidden) return;
  await cinema.close();
  if (!panel.hidden) return;
  document.body.classList.remove('watching');
  browse.inert = false;
  preloader.hold(false);
  trigger?.focus({preventScroll:true});
  requestUpdate();
  resumeVocalist();
}
$('#close-player').addEventListener('click', closePlayer);
for (const type of ['playing','pause','waiting','ended','emptied']) {
  player.addEventListener(type, () => panel.classList.toggle('playing', type === 'playing'));
}
$('#shuffle').addEventListener('click', event => playSong(videos[Math.floor(Math.random()*videos.length)],event.currentTarget));
function element(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text != null) el.textContent = text;
  return el;
}
const tones = ['#f4cca7','#a7d4ef','#dfe3cc','#91d8d7','#ecd1a8','#e4ac84','#ef9e9e','#edb780',
  '#e8e6da','#c3d6e3','#87d7ce','#eba48d','#f99486','#f8cb8c','#f3e280','#abc6f7'];
function render() {
  const term = search.value.trim().toLowerCase();
  filtered = videos.filter(v => (selectedFilter === 'all' || selectedFilter === v.type || (selectedFilter === 'karaoke' && v.karaoke))
    && [v.title, v.artist, v.label].join(' ').toLowerCase().includes(term));
  list.replaceChildren();
  for (const song of filtered) {
    const index = videos.indexOf(song);
    const number = String(index+1).padStart(2,'0');
    const row = element('li','item');
    row.style.setProperty('--tone',tones[index%tones.length]);
    Object.assign(row.dataset, {videoId:song.id,number,artist:song.artist});
    const play = element('a','song-title');
    play.href = safeUrl(song.url);
    play.setAttribute('aria-label','Play ' + song.title + ' by ' + song.artist);
    play.addEventListener('click', event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      playSong(song,play);
    });
    play.addEventListener('pointerenter', () => preloader.prioritize(song));
    play.addEventListener('focus', () => preloader.prioritize(song));
    const still = element('span','still');
    const image = new Image();
    image.alt = '';
    image.src = song.cover || song.poster;
    image.decoding = 'async';
    image.loading = index < 2 ? 'eager' : 'lazy';
    still.append(image, element('span','track-no',number),element('span','duration',song.duration));
    const lines = element('span','lines');
    lines.append(element('span','track-title',song.title),element('span','artist',song.artist));
    play.append(still, lines, element('span','play-icon'));
    row.append(play);
    const source = safeUrl(song.instrumentalSource?.url);
    const details = element('div','details');
    details.append(element('span','type',song.type === 'karaoke' ? 'Karaoke' : 'Instrumental'));
    if (source) {
      const provider = new URL(source).hostname.endsWith('bilibili.com') ? 'Bilibili' : 'YouTube';
      const kind = song.instrumentalSource.kind === 'original' ? ' original' : '';
      const link = element('a','song-source',provider + kind + ' ↗');
      link.href = source;
      link.target='_blank';
      link.rel='noopener noreferrer';
      link.setAttribute('aria-label',song.title + ' — ' + provider + (kind || ' accompaniment'));
      details.append(link);
    }
    row.append(details);
    list.append(row);
  }
  message.textContent = 'No matching songs.';
  message.hidden = filtered.length > 0;
  $('#catalog-count').textContent = (filtered.length === videos.length ? '' : filtered.length + ' of ') + videos.length + ' songs';
  requestUpdate();
}
function resetList() {
  render();
  if (filtered[0]) preloader.prioritize(filtered[0]);
  if ($('#songs').getBoundingClientRect().top < 0) $('#songs').scrollIntoView();
}
search.addEventListener('input',resetList);
$('.filters').addEventListener('click',event => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  selectedFilter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(item => {
    item.classList.toggle('active',item === button);
    item.setAttribute('aria-pressed',String(item === button));
  });
  resetList();
});
function setLayout(compact) {
  list.classList.toggle('compact', compact);
  $('#layout').setAttribute('aria-pressed',String(compact));
  $('#layout').title = compact ? 'Show large artwork' : 'Compact list';
  requestUpdate();
}
// Start in list view even when the browser disallows local storage.
let compactDefault = true;
try { compactDefault = localStorage.getItem('karaoke.compact') !== 'false'; } catch {}
setLayout(compactDefault);
$('#layout').addEventListener('click', () => {
  const bar = $('.toolbar');
  const top = getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 68;
  const midList = $('#songs').getBoundingClientRect().top < -60;
  const anchor = midList && [...list.children].find(row => row.getBoundingClientRect().bottom > top + 8);
  const compact = !list.classList.contains('compact');
  setLayout(compact);
  try { localStorage.setItem('karaoke.compact',String(compact)); } catch {}
  if (anchor) scrollBy(0,anchor.getBoundingClientRect().top - top);
});
document.addEventListener('keydown',event => {
  if ($('#preload-panel').open) return;
  if (!panel.hidden) {
    if (event.key === 'Escape' && !cinema.fullscreen?.isActive()) closePlayer();
    return;
  }
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && document.activeElement !== search) {
    event.preventDefault();
    $('#songs').scrollIntoView();
    search.focus({preventScroll:true});
  }
});

const catalogPath = $('link[rel=preload][as=fetch]').href;
async function loadCatalog() {
  try {
    const response = await fetch(catalogPath);
    if (!response.ok) throw Error('Catalog unavailable');
    const catalog = await response.json();
    videos = catalog.videos;
    $('#video-count').textContent = videos.length;
    $('#shuffle').disabled = !videos.length;
    if (catalog.showPlaylist && safeUrl(catalog.playlistUrl)) {
      $('#playlist-link').href = safeUrl(catalog.playlistUrl);
      $('#playlist-link').hidden = false;
    }
    render();
    preloader.start(videos);
  } catch {
    if (videos.length) return;
    message.hidden = false;
    message.textContent = 'Could not load the songs. ';
    const retry = element('button','retry','Try again');
    retry.onclick = loadCatalog;
    message.append(retry);
  }
}
loadCatalog();
