import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base = new URL('/karaoke.html',process.env.BASE_URL || 'http://127.0.0.1:8780').href;
const {videos} = JSON.parse(await readFile(new URL('../videos.json',import.meta.url)));
const browser = await chromium.launch({channel:'chrome',headless:true});
const errors = [];
const check = (page, predicate, value) => page.waitForFunction(predicate,value,{timeout:22000});
async function open(page, id) {
  await page.locator('[data-video-id="' + id + '"] .song-title').click();
  await check(page,() => {
    const video = document.querySelector('#player');
    return !video.paused && !video.muted && video.currentTime > .4;
  });
}
async function switchTo(page,target) {
  const toggle = page.locator('#audio-toggle');
  if (await toggle.getAttribute('data-current-audio') !== target) await toggle.click();
  await check(page,name => {
    const button = document.querySelector('#audio-toggle');
    return button.dataset.currentAudio === name && button.getAttribute('aria-busy') === 'false';
  },target);
}
const media = page => page.locator('#player').evaluate(video => ({
  time:video.currentTime,src:video.currentSrc,paused:video.paused,muted:video.muted,rate:video.playbackRate,
  volume:video.volume,frames:video.getVideoPlaybackQuality().totalVideoFrames,loads:window.loads,
  singleClock:[...document.querySelectorAll('audio')].every(audio => audio.paused && !audio.currentSrc)
}));
try {
  const page = await browser.newPage({viewport:{width:1280,height:900}});
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(base);
  await check(page,count => document.querySelectorAll('#video-list li').length === count,videos.length);
  const slash = page.locator('#search');
  await page.keyboard.press('/');
  await slash.fill('Die For You');
  assert.equal(await page.locator('#video-list li').count(),1);
  await slash.fill('');
  assert.equal(await page.locator('#layout').getAttribute('aria-pressed'),'true');
  await page.locator('#layout').click();
  assert.equal(await page.locator('#layout').getAttribute('aria-pressed'),'false');
  await page.reload();
  await check(page,count => document.querySelectorAll('#video-list li').length === count,videos.length);
  assert.equal(await page.locator('#layout').getAttribute('aria-pressed'),'false');
  await check(page,n => window.LibraryPreload.instance.ready.size === n,videos.length);
  // With the opening prepared, the player must start even if the host drops.
  await page.context().setOffline(true);
  await open(page,'vampira-karaoke');
  await check(page,() => document.querySelector('#caption-size').offsetWidth > 0);
  await page.locator('#caption-size').selectOption('1.55');
  await page.context().setOffline(false);
  await page.locator('#close-player').click();
  assert.equal(await page.evaluate(()=>document.activeElement.closest('[data-video-id]')?.dataset.videoId),'vampira-karaoke');
  await open(page,'odoriko-bilingual-karaoke');
  assert.equal(await page.locator('#caption-size').inputValue(),'1.55');
  await page.locator('#player').evaluate(video => {
    window.initialVideo=video;
    window.loads=0;
    for (const type of ['loadstart','emptied']) video.addEventListener(type,()=>window.loads++);
  });
  const before = await media(page);
  await switchTo(page,'original');
  await switchTo(page,'karaoke');
  await check(page,time => document.querySelector('#player').currentTime > time+1,before.time);
  const after = await media(page);
  assert.equal(after.src,before.src);
  assert.equal(await page.evaluate(()=>window.initialVideo===document.querySelector('#player')),true);
  assert.equal(after.loads,0);
  assert(after.singleClock && after.frames > before.frames + 15);
  for (let i=0;i<8;i++) await page.locator('#audio-toggle').click();
  await check(page,()=>document.querySelector('#audio-toggle').getAttribute('aria-busy') === 'false');
  assert.equal(await page.locator('#audio-toggle').getAttribute('data-current-audio'),'karaoke');
  await page.locator('#play-pause').click();
  const paused = await media(page);
  await switchTo(page,'original');
  const switched = await media(page);
  assert(switched.paused && switched.singleClock && Math.abs(switched.time-paused.time)<.03);
  await page.locator('#seek').evaluate(el=>{el.value='90';el.dispatchEvent(new Event('input',{bubbles:true}));});
  await check(page,()=>Math.abs(document.querySelector('#player').currentTime-90)<.2);
  await page.locator('#play-pause').click();
  await check(page,()=>document.querySelector('#player').currentTime > 90.5);
  await page.locator('#volume').evaluate(el=>{el.value='.5'; el.dispatchEvent(new Event('input',{bubbles:true}));});
  assert.equal((await media(page)).volume,.5);
  await page.locator('#mute').click();
  assert((await media(page)).muted);
  await page.locator('#mute').click();
  await page.locator('#playback-rate').selectOption('1.25');
  assert.equal((await media(page)).rate,1.25);
  await page.locator('#fullscreen-toggle').click();
  await check(page,()=>document.fullscreenElement?.id==='player-panel');
  await page.locator('#fullscreen-toggle').click();
  await check(page,()=>!document.fullscreenElement);
  assert(!(await media(page)).paused);
  await page.locator('#close-player').click();
  assert((await media(page)).paused);
  // The Breathe line at 0:48 used to shrink to 11px at every text size
  // because the decorative row shadow extended beyond the text box.
  await page.setViewportSize({width:1580,height:1200});
  await open(page,'breathe-karaoke');
  await page.locator('#play-pause').click();
  await page.locator('#seek').evaluate(el=>{el.value='48';el.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.locator('#caption-size').selectOption('1');
  const current = page.locator('.karaoke-line[data-state=current]');
  await current.waitFor();
  const sizeRatio = () => current.evaluate(el => parseFloat(getComputedStyle(el).fontSize) / el.closest('.picture-stage').clientHeight);
  assert(await sizeRatio() > .05,'Auto should use the available picture height');
  await page.locator('#caption-size').selectOption('1.55');
  assert(await sizeRatio() > .075,'TV should enlarge the same wrapped phrase');
  await page.locator('#close-player').click();
  await open(page,'vampira-karaoke');
  await page.locator('#play-pause').click();
  await page.locator('#seek').evaluate(el=>{el.value='88.6'; el.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.setViewportSize({width:1920,height:1080});
  await page.locator('#fullscreen-toggle').click();
  await check(page,()=>document.fullscreenElement && document.querySelector('.karaoke-line[data-state=current]')?.getAttribute('aria-label'));
  const lyricSize = () => page.locator('.karaoke-line[data-state=current]').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  const tv = await lyricSize();
  await page.locator('#caption-size').selectOption('1');
  const standard = await lyricSize();
  assert(tv>standard && standard>45,'1080p captions expand with the picture and TV preference');
  await page.setViewportSize({width:1280,height:720});
  await check(page,px=>parseFloat(getComputedStyle(document.querySelector('.karaoke-line[data-state=current]')).fontSize)<px,standard);
  await page.locator('#fullscreen-toggle').click();
  await page.locator('#seek').evaluate(el=>{el.value=String(Number(el.max)-.65); el.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.locator('#play-pause').click();
  await check(page,()=>document.querySelector('#player').ended);
  assert((await media(page)).singleClock);
  await page.locator('#close-player').click();

  for (const song of videos) {
    await open(page,song.id);
    if (song.audio.original) {
      await switchTo(page,'original');
      await switchTo(page,'karaoke');
    } else {
      assert(await page.locator('#audio-toggle').isHidden());
      assert(await page.locator('#vocal-mix').isHidden());
    }
    assert((await media(page)).singleClock);
    await page.locator('#close-player').click();
  }
  const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  mobile.on('pageerror',error => errors.push(error.message));
  await mobile.goto(base);
  await mobile.locator('.enter').tap();
  await mobile.locator('#search').fill('Malcolm Todd');
  await mobile.locator('#search').blur();
  const options = mobile.locator('#video-list .song-title');
  await options.first().waitFor();
  assert.equal(await options.count(),2);
  const rows = await options.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
  assert(rows.every(rect => rect.height >= 44 && rect.width > mobile.viewportSize().width * .8 && rect.left >= 0 && rect.right <= mobile.viewportSize().width));
  assert(rows[1].bottom <= mobile.viewportSize().height);
  for (const button of await mobile.locator('.filters button,#layout').all()) {
    const {width,height} = await button.boundingBox();
    assert(width >= 44 && height >= 44);
  }
  await mobile.locator('#search').fill('');
  await open(mobile,'shes-a-big-boy-karaoke');
  const clock=await media(mobile);
  await switchTo(mobile,'original');
  await switchTo(mobile,'karaoke');
  assert.equal((await media(mobile)).src,clock.src);
  for (const size of [{width:390,height:844},{width:844,height:390},{width:320,height:568}]) {
    await mobile.setViewportSize(size);
    const toggle=await mobile.locator('#audio-toggle').boundingBox();
    assert(toggle.height>=48 && toggle.y>=0 && toggle.y+toggle.height<=size.height);
    assert(await mobile.evaluate(()=>document.querySelector('#player-panel').scrollWidth<=innerWidth));
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
