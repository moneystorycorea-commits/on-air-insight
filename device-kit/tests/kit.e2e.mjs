// 측정 키트 동작 확인(헤드리스 Chromium). 실기기 측정을 대신하지 않는다: 페이지·SDK 배선·요약 형식만 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
execFileSync(process.execPath, ['device-kit/build.mjs'], { cwd: root });
const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');

test('키트: 외부 요청 없음, SDK 내장', () => {
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/);
  assert.match(html, /function createMeter/);
  assert.match(html, /function createBatcher/);
  assert.doesNotMatch(html, /^export /m);
});

test('키트: 재생·단계·오프라인·요약', async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const requests = [];
    page.on('request', (r) => { if (!r.url().startsWith('blob:') && !r.url().startsWith('data:')) requests.push(r.url()); });
    await page.setContent(html);
    await page.click('#start');
    await page.waitForFunction(() => !document.querySelector('#a').paused && document.querySelector('#a').currentTime > 2, null, { timeout: 15000 });
    await page.click('[data-go="lock"]');
    await ctx.setOffline(true);
    await page.waitForTimeout(800);
    await ctx.setOffline(false);
    await page.waitForTimeout(1500);
    await page.click('#end');
    await page.waitForFunction(() => document.querySelector('#out').value.length > 0);
    const s = JSON.parse(await page.inputValue('#out'));
    assert.equal(s.kit, 'oai-device-kit/2');
    assert.equal(s.in_app_webview, false);
    assert.equal(s.finished, true);
    assert.deepEqual(s.segments.map((x) => x.id), ['base', 'lock']);
    assert.ok(s.total.media_s >= 2, `media_s ${s.total.media_s}`);
    assert.ok(s.total.ratio > 0.5 && s.total.ratio <= 1.05, `ratio ${s.total.ratio}`);
    assert.equal(s.segments[1].events.offline, 1);
    assert.equal(s.segments[1].events.online, 1);
    assert.ok(s.sdk.sends_ok >= 1, 'final flush 전송');
    assert.ok(s.sdk.played_s >= 1, `sdk played ${s.sdk.played_s}`);
    assert.equal(s.sdk.queued, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  } finally { await browser.close(); }
});
