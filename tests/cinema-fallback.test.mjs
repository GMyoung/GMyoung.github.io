import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const base=new URL('/karaoke.html',process.env.BASE_URL || 'http://127.0.0.1:8780').href;
const browser=await chromium.launch({channel:'chrome',headless:true});
const song='[data-video-id="odoriko-bilingual-karaoke"] .song-title';
const playing=page=>page.waitForFunction(()=>{
  const video=document.querySelector('#player');
  return video.currentTime>.45 && !video.paused && !video.muted;
});
try {
  const page=await browser.newPage();
  await page.goto(base);
  await page.locator(song).click();
  await playing(page);
  await page.locator('#fullscreen-toggle').click();
  await page.waitForFunction(()=>document.fullscreenElement);
  await page.locator('#close-player').click();
  await page.waitForFunction(()=>!document.fullscreenElement && document.querySelector('#player-panel').hidden);
  assert(await page.locator(song).evaluate(el=>document.activeElement===el));
  assert(await page.evaluate(()=>[...document.querySelectorAll('audio,video')].every(el=>el.paused)));
  await page.close();

  const failed=await browser.newPage();
  await failed.route('**/assets/starts/**',route=>route.fulfill({status:404}));
  await failed.route('**/master.m3u8',route=>route.fulfill({status:404}));
  await failed.goto(base);
  await failed.locator(song).click();
  await playing(failed);
  assert.match(await failed.locator('#player').getAttribute('src'),/compatibility-360p\.mp4/);
  assert(await failed.locator('#vocal-mix').isDisabled());
  assert(await failed.locator('#audio-toggle').isHidden());
  await failed.close();

  const inactive=await browser.newPage();
  await inactive.route('**/assets/starts/**',route=>route.fulfill({status:404}));
  await inactive.route('**/audio/**/100/**',route=>route.fulfill({status:404}));
  await inactive.goto(base);
  await inactive.locator(song).click();
  await playing(inactive);
  const position=await inactive.locator('#player').evaluate(v=>v.currentTime);
  await inactive.locator('#audio-toggle').click();
  await inactive.waitForFunction(()=>document.querySelector('#audio-toggle').getAttribute('aria-busy')==='false');
  assert.equal(await inactive.locator('#audio-toggle').getAttribute('data-current-audio'),'karaoke');
  await inactive.waitForFunction(t=>document.querySelector('#player').currentTime>t+.5,position);
  await inactive.close();

  const legacy=await browser.newPage();
  await legacy.route('**/assets/catalog.*.json',async route=>{
    const response = await route.fetch();
    const catalog = await response.json();
    for (const entry of catalog.videos) {
      delete entry.intro;
      delete entry.audio;
      delete entry.defaultAudio;
      delete entry.streaming;
    }
    await route.fulfill({response,json:catalog});
  });
  await legacy.goto(base);
  await legacy.locator(song).click();
  await playing(legacy);
  assert.match(await legacy.locator('#player').getAttribute('src'),/\.mp4$/);
  assert(await legacy.locator('#vocal-mix').isHidden());
} finally {await browser.close();}
