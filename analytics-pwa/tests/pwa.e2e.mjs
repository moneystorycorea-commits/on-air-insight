// On-Air Insight 데모 PWA 실브라우저 수용 테스트(P8 §6). 실행: npm run test:audience:e2e (Playwright + Chromium)
// 엔진 쪽 수치 검증은 audience-collector/tests/insight.test.mjs. 여기서는 화면에 그 결과가 보이는지와 A1·A7·A8·A9·A10을 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { createDemo, createServer } from '../../scripts/serve-audience-demo.mjs';

const PORT = 8790;
const URL0 = `http://localhost:${PORT}/`;
const SCREENS = ['overview', 'programs', 'qoe', 'diagnostics', 'compare', 'quality', 'paths', 'live', 'switches', 'campaigns'];
const BANNER = 'DEMO / 가상 데이터 — 실제 방송사·청취 데이터 아님';
let server; let browser;

test.before(async () => {
  server = createServer(await createDemo());
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  browser = await chromium.launch();
});
test.after(async () => { await browser?.close(); await new Promise((r) => server.close(r)); });

async function open(opts = {}) {
  const page = await browser.newPage(opts);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL0);
  await ready(page);
  return { page, errors };
}
const ready = (page) => page.waitForFunction(() => document.querySelector('#panel').getAttribute('aria-busy') === 'false' && document.querySelector('#panel').childElementCount > 0);
async function show(page, name) { await page.click(`[data-report="${name}"]`); await page.waitForTimeout(30); await ready(page); }

test('A1: 모든 화면·인쇄·CSV에 DEMO 띠가 있다', async () => {
  const { page, errors } = await open();
  for (const t of SCREENS) {
    await show(page, t);
    assert.ok(await page.isVisible('.demo-banner'), t);
    assert.equal((await page.textContent('.demo-banner')).trim(), BANNER);
  }
  await show(page, 'programs');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-csv="programs"]')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  assert.ok(csv.split('\n')[0].includes(BANNER), csv.slice(0, 120));
  assert.match(dl.suggestedFilename(), /^DEMO_/);
  await page.emulateMedia({ media: 'print' });
  assert.ok(await page.isVisible('.demo-banner'));
  assert.deepEqual(errors, []);
  await page.close();
});

test('A2~A6이 화면에 보인다: 진단 7건, 희소 셀 숨김, car "산출 안 함", 전후 구간, 대조 판정', async () => {
  const { page } = await open();
  await show(page, 'diagnostics');
  const rules = await page.$$eval('.diag[data-rule]', (els) => els.map((e) => e.dataset.rule).sort());
  assert.deepEqual(rules, ['D-01', 'D-02', 'P-01', 'P-02', 'Q-01', 'Q-02', 'Q-03']);
  assert.equal((await page.textContent('#diagBadge')).trim(), '7');
  const text = await page.textContent('#panel');
  for (const w of ['web · safari', '19~20시', '08:00 출근길', '12:00 정오의', 'car (car_relay)', '미분류 재생 비율']) assert.ok(text.includes(w), w);
  assert.ok(!/원인은|때문입니다/.test(text));
  // S4 상태 변경 → 감사 기록·배지 반영
  await page.selectOption('.diag[data-rule="Q-01"] select', '조치함');
  await page.waitForFunction(() => document.querySelector('#diagBadge').textContent === '6');
  assert.match(await page.textContent('.diag[data-rule="Q-01"] .audit'), /검토 대기 → 조치함/);

  await show(page, 'programs');
  const midnight = await page.$eval('tbody tr.sparse', (tr) => tr.textContent);
  assert.match(midnight, /00:00/); assert.match(midnight, /표본 부족/);
  assert.ok(!/0\.\d\d/.test(midnight.replace(/00:00/, '')), midnight); // 비율 숨김(A3)
  await page.selectOption('select[aria-label="플랫폼 필터"]', 'car');
  await ready(page);
  await page.waitForFunction(() => document.querySelector('select[aria-label="플랫폼 필터"]').value === 'car');
  const carR5 = await page.$$eval('tbody tr', (trs) => trs.map((tr) => tr.querySelector('td[data-label="R5"]').textContent));
  assert.ok(carR5.length >= 8 && carR5.every((x) => x === '산출 안 함'), carR5.join(','));

  await show(page, 'compare');
  const rows = await page.$$eval('tbody tr', (trs) => trs.map((tr) => tr.textContent));
  assert.ok(rows.find((r) => r.includes('대상 web') && r.includes('시작 성공률')).endsWith('아니오'));
  assert.ok(rows.find((r) => r.includes('대조군 android') && r.includes('시작 성공률')).endsWith('예'));
  assert.match(await page.textContent('#panel'), /변경 전후 차이/);
  assert.ok(!(await page.textContent('#panel')).includes('개선 효과'));

  await show(page, 'quality');
  const q = await page.textContent('#panel');
  assert.match(q, /\(a\)[^]*판정 불가/); assert.match(q, /\(b\)[^]*합격/);
  await page.close();
});

test('A7: 두 역할의 모든 화면에 "청취자"·"청취율"·"들은 사람"이 없다', async () => {
  const { page } = await open();
  for (const role of ['customer', 'admin']) {
    await page.selectOption('#role', role); await ready(page);
    for (const t of [...SCREENS, ...(role === 'admin' ? ['governance'] : [])]) {
      await show(page, t);
      const all = await page.evaluate(() => document.body.innerText + document.title + [...document.querySelectorAll('[aria-label],[title]')].map((e) => (e.getAttribute('aria-label') || '') + (e.getAttribute('title') || '')).join(' '));
      assert.ok(!/청취자|청취율|들은 사람/.test(all), `${role}/${t}`);
    }
  }
  await page.close();
});

test('A8: 400px 폭에서 모든 화면에 가로 스크롤이 없고 터치 영역은 44px 이상', async () => {
  const { page } = await open({ viewport: { width: 400, height: 860 } });
  for (const t of SCREENS) {
    await show(page, t);
    const r = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      wide: [...document.querySelectorAll('#panel *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 3),
      scrollers: [...document.querySelectorAll('#panel *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' && e.tagName !== 'TEXTAREA').map((e) => e.tagName + '.' + e.className).slice(0, 3)
    }));
    assert.ok(r.doc <= 400, `${t} scrollWidth=${r.doc}`);
    assert.deepEqual(r.wide, [], t);
    assert.deepEqual(r.scrollers, [], t);
  }
  const small = await page.$$eval('#panel button, #panel select, .tabs button, header select', (els) => els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => e.textContent));
  assert.deepEqual(small, []);
  await page.close();
});

test('A9: 고객은 테넌트 전환이 없고, 관리자가 바꾸면 이전 테넌트 데이터가 화면·요청에 남지 않는다', async () => {
  const { page } = await open();
  assert.equal(await page.isVisible('#tenantPick'), false);
  assert.match(await page.textContent('#tenantLabel'), /데모 방송 A/);
  await page.selectOption('#role', 'admin'); await ready(page);
  assert.equal(await page.isVisible('#tenantPick'), true);
  const opts = await page.$$eval('#tenant option', (o) => o.map((x) => x.textContent));
  assert.deepEqual(opts, ['데모 방송 A (가상)', '데모 방송 B (가상)']); // 합산·전체 보기 선택지 없음
  await show(page, 'quality');
  const tokens = [];
  page.on('request', (r) => { if (r.url().includes('/api/v3/reports/')) tokens.push(r.headers().authorization); });
  await page.selectOption('#tenant', 'onair_b'); await ready(page);
  await page.waitForFunction(() => /데모 방송 B/.test(document.querySelector('#tenantLabel').textContent));
  for (const t of ['overview', 'programs', 'qoe', 'diagnostics', 'compare', 'quality', 'paths', 'governance']) {
    await show(page, t);
    const text = await page.evaluate(() => document.querySelector('#panel').innerText + document.querySelector('#tenantLabel').innerText); // 전환 선택지 자체는 제외
    assert.ok(!text.includes('데모 방송 A') && !/demo_fm(?!_b)/.test(text), t);
  }
  assert.equal(new Set(tokens).size, 1); // 전환 뒤 요청은 모두 B 토큰 하나로만
  const claims = JSON.parse(Buffer.from(tokens[0].split('.')[1], 'base64url').toString());
  assert.equal(claims.tenant, 'onair_b');
  assert.equal(await page.textContent('#diagBadge'), '');
  assert.ok(!/합산|전체 테넌트|테넌트 비교/.test(await page.evaluate(() => document.body.innerText)));
  await page.close();
});

test('A10: 서비스 워커는 앱 셸만 캐시하고, 데이터 응답은 no-store로 캐시하지 않는다', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const cc = [];
  page.on('response', (r) => { if (r.url().includes('/api/') || r.url().includes('/demo-token')) cc.push(r.headers()['cache-control']); });
  await page.goto(URL0);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); await ready(page);
  for (const t of ['programs', 'qoe']) await show(page, t);
  const keys = await page.evaluate(async () => {
    const out = [];
    for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  assert.ok(keys.includes('/app.js') && keys.includes('/index.html'), keys.join(','));
  assert.ok(keys.every((k) => ['/', '/index.html', '/app.js', '/styles.css', '/manifest.webmanifest'].includes(k)), keys.join(','));
  assert.ok(cc.length >= 3 && cc.every((h) => h === 'no-store'), cc.join(','));
  await ctx.close();
});
