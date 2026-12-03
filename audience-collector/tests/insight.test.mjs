// On-Air Insight 리포트 엔진 수용 기준(P8 §6) — 엔진 쪽: A2~A6, A9, 그리고 S7 계산·결정성·차단 스위치·권리 플래그.
// 화면 쪽(A1, A7, A8, A9 UI, A10)은 analytics-pwa/tests/pwa.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarioEnv, scenarioToken, AS_OF_SEC } from './scenario-env.mjs';
import { handleReport } from '../worker/index.mjs';
import { bootstrapDiff, fsPercentile } from '../worker/insight.mjs';
import { generateScenario } from '../../scripts/generate-onair-scenario.mjs';

const envP = scenarioEnv();
async function report(name, { claims = {}, env } = {}) {
  const t = await scenarioToken(claims);
  const r = await handleReport(new Request(`http://x/api/v3/reports/${name}`, { headers: { Authorization: `Bearer ${t}` } }), env || await envP, AS_OF_SEC);
  return { status: r.status, cache: r.headers.get('Cache-Control'), body: await r.json() };
}

test('A2: 명세된 7개 규칙이 명세된 대상에서만 발동한다', async () => {
  const { body } = await report('diagnostics');
  const keys = body.data.cards.map((c) => c.key).sort();
  assert.deepEqual(keys, ['D-01:car:car_relay', 'D-02', 'P-01:08:00', 'P-02:12:00', 'Q-01:web:safari', 'Q-02:19', 'Q-03:car'].sort());
  const by = Object.fromEntries(body.data.cards.map((c) => [c.rule, c]));
  assert.ok(by['Q-01'].values.rate > 0.9 && by['Q-01'].values.rate < 0.91);
  assert.ok(by['Q-01'].values.attempts >= 200);
  assert.ok(by['Q-02'].values.days >= 2 && by['Q-02'].values.multiple >= 2);
  assert.ok(by['Q-03'].values.p95_ms > 6000 && by['Q-03'].values.p95_ms < 6800); // ≈ 6.4초
  assert.ok(Math.abs(by['P-01'].values.r5 - 0.71) < 0.01 && by['P-01'].values.avg - by['P-01'].values.r5 >= 0.10 && by['P-01'].values.p >= 50);
  assert.ok(by['D-02'].values.share > 0.05 && by['D-02'].values.share < 0.08);
  for (const c of body.data.cards) {
    assert.match(c.recommendation, /^검토 권고:/); // 원인 단정 금지
    for (const k of ['evidence', 'sample', 'period', 'confidence', 'delay']) assert.ok(c[k], `${c.key}:${k}`);
  }
  assert.ok(body.data.rules.every((r) => r.fired));
});

test('A2 보조: 다른 테넌트(효과 없음)에서는 아무 규칙도 발동하지 않는다', async () => {
  const { body } = await report('diagnostics', { claims: { tenant: 'onair_b', role: 'admin' } });
  assert.deepEqual(body.data.cards, []);
});

test('A3·A4: 00:00(P=14)은 비율 숨김, car 필터는 R5 "산출 안 함"', async () => {
  const env = await envP;
  const t = await scenarioToken();
  const get = async (q) => (await (await handleReport(new Request(`http://x/api/v3/reports/programs?${q}`, { headers: { Authorization: `Bearer ${t}` } }), env, AS_OF_SEC)).json()).data;
  const all = await get('');
  const midnight = all.rows.find((r) => r.time === '00:00');
  assert.equal(midnight.p, 14);
  assert.equal(midnight.status, 'SPARSE');
  for (const k of ['r5', 'j5', 'retained5', 'joined5', 'leavers', 'r5_4w_avg', 'diff']) assert.equal(midnight[k] ?? null, null, k);
  const car = await get('platform=car');
  assert.ok(car.rows.length >= 8 && car.rows.every((r) => r.status === 'NOT_COMPUTED' && r.r5 === undefined && r.confidence === '산출 안 함'));
  // 합산 R5에는 car가 들어가지 않고, 신뢰도는 포함 플랫폼 최저(android ESTIMATED → 보통)
  assert.ok(all.rows.filter((r) => r.status === 'OK').every((r) => !/car/.test(r.delay_status) && r.confidence === '보통'));
  const web = await get('platform=web');
  assert.ok(web.rows.filter((r) => r.status === 'OK').every((r) => r.confidence === '높음'));
  const sunday = await get('dow=0');
  assert.equal(sunday.date, '2026-11-29');
  assert.ok(!sunday.rows.some((r) => ['10:00', '12:00', '14:00'].includes(r.time))); // 특집 시간대 편성 이력 없음
  assert.equal((await handleReport(new Request('http://x/api/v3/reports/programs?platform=tv', { headers: { Authorization: `Bearer ${t}` } }), env, AS_OF_SEC)).status, 400);
});

test('A5: web 차이의 95% 구간은 0을 포함하지 않고, android 대조군은 0을 포함한다(시드 고정, 재실행 동일)', async () => {
  const a = (await report('compare')).body.data;
  const b = (await report('compare')).body.data;
  assert.deepEqual(a, b);
  const ss = (side) => a[side].metrics.find((m) => m.metric === 'start_success');
  assert.equal(a.treated.platform, 'web'); assert.equal(a.control.platform, 'android');
  assert.ok(ss('treated').excludes_zero && ss('treated').ci_lo > 0);
  assert.ok(Math.abs(ss('treated').before - 0.941) < 0.003 && Math.abs(ss('treated').after - 0.973) < 0.003);
  assert.ok(!ss('control').excludes_zero && ss('control').ci_lo <= 0 && ss('control').ci_hi >= 0);
  assert.ok(Math.abs(ss('control').diff) <= 0.002);
  const buf = a.treated.metrics.find((m) => m.metric === 'buffering_ratio');
  assert.ok(buf.diff < 0 && buf.excludes_zero);
  assert.deepEqual(a.warnings, []);
  assert.equal(a.title, '변경 전후 차이');
  assert.equal(a.method.bootstrap, '일 단위 재표본, 1,000회, 시드 고정');
  assert.equal(a.confounders.length, 1);
});

test('부트스트랩·백분위 도우미: 시드 고정이면 같은 구간, 대조군 경고는 같은 방향일 때만', () => {
  const pre = [1, 2, 3, 4, 5]; const post = [3, 4, 5, 6, 7];
  assert.deepEqual(bootstrapDiff(pre, post, { seed: 7 }), bootstrapDiff(pre, post, { seed: 7 }));
  assert.ok(bootstrapDiff(pre, post, { seed: 7 }).lo > 0);
  assert.equal(fsPercentile([0, 0, 0, 0, 0, 0, 0, 0], 0.95), null);
  assert.equal(fsPercentile([0, 0, 0, 0, 0, 100, 0, 0], 0.5), 6500);
});

test('A6: 대조 (a)는 판정 불가, (b)는 합격. 측정 계층 C0 > C1 > C2', async () => {
  const d = (await report('quality')).body.data;
  const by = Object.fromEntries(d.reconciliation.map((r) => [r.rec_id, r]));
  assert.equal(by.rec_a.verdict, '판정 불가');
  assert.equal(by.rec_a.diff, -0.38);
  assert.equal(by.rec_b.verdict, '합격');
  assert.equal(by.rec_b.diff, 0.027);
  const L = d.layers;
  assert.ok(L.c0_hours > L.c1_hours && L.c1_hours > L.c2_hours && L.idle_long_hours > 0);
  assert.ok(Math.abs(L.c1_hours - 15900) / 15900 < 0.03);
  assert.ok(d.delay_register.find((r) => r.platform === 'car').highlight);
});

test('S7: 도입 경로 값은 같은 합성 세션을 L2 변환기·L3 판정으로 계산한 결과다', async () => {
  const d = (await report('paths')).body.data;
  const q = Object.fromEntries(d.questions.map((x) => [x.question, Object.fromEntries(x.paths.map((p) => [p.path, p]))]));
  const l3 = Number(q.boundary_0800.L3.value); const l2 = Number(q.boundary_0800.L2.value);
  assert.ok(Math.abs(l3 - 0.71) < 0.03, `L3 ${l3}`);
  assert.ok(l2 > l3 + 0.03, `L2 ${l2} 과대 유지`);
  assert.match(q.boundary_0800.L2.caveat, /heartbeat 없음/);
  assert.match(q.boundary_0800.L1.caveat, /유입·이탈 구분 불가/);
  assert.equal(q.start_success.L1.label, '산출 불가');
  assert.ok(Number(q.start_success.L2.value) > Number(q.start_success.L3.value));
  assert.ok(d.unanswerable.length >= 3);
});

test('A9: 테넌트 범위 — 다른 테넌트 채널 요청 403, 응답에 다른 테넌트 값이 섞이지 않는다', async () => {
  const env = await envP;
  const a = await scenarioToken();
  const b = await scenarioToken({ tenant: 'onair_b', role: 'admin' });
  const get = async (q, t) => handleReport(new Request(`http://x/api/v3/reports/${q}`, { headers: { Authorization: `Bearer ${t}` } }), env, AS_OF_SEC);
  assert.equal((await get('overview?channel=demo_fm_b', a)).status, 403);
  assert.equal((await get('overview?channel=demo_fm', b)).status, 403);
  for (const name of ['overview', 'programs', 'qoe', 'quality', 'paths', 'compare']) {
    const tb = JSON.stringify(await (await get(name, b)).json());
    assert.ok(!tb.includes('"demo_fm"') && !tb.includes('데모 방송 A'), name);
  }
  const ta = await (await get('overview', a)).json();
  const tbo = await (await get('overview', b)).json();
  assert.notEqual(ta.data.kpis.weekly_c1_hours, tbo.data.kpis.weekly_c1_hours);
  assert.equal(tbo.meta.tenant, '데모 방송 B (가상)');
});

test('권리 플래그·즉시 차단: dashboard가 ALLOWED가 아니거나 차단 목록에 있으면 리포트도 닫힌다', async () => {
  const base = await envP;
  const blocked = { ...base, AUDIENCE_BLOCKED_CHANNELS: 'demo_fm' };
  assert.equal((await report('overview', { env: blocked })).status, 403);
  const src = JSON.parse(base.AUDIENCE_SOURCES); src.demo_onair_a.channels.demo_fm.dashboard = false;
  assert.equal((await report('overview', { env: { ...base, AUDIENCE_SOURCES: JSON.stringify(src) } })).status, 403);
  const gov = await report('governance', { claims: { role: 'admin' }, env: { ...base, AUDIENCE_BLOCKED_CHANNELS: 'demo_other' } });
  assert.equal(gov.status, 200);
  assert.deepEqual(gov.body.data.blocked_channels, ['demo_other']);
  assert.equal((await report('governance')).status, 403); // 고객
});

test('공통 메타·no-store·고정 리포트만, NOT_AVAILABLE 유지', async () => {
  for (const name of ['overview', 'programs', 'qoe', 'diagnostics', 'compare', 'quality', 'paths']) {
    const r = await report(name);
    assert.equal(r.status, 200, name);
    assert.equal(r.cache, 'no-store');
    assert.equal(r.body.meta.banner, 'DEMO / 가상 데이터 — 실제 방송사·청취 데이터 아님');
    for (const k of ['period', 'definitions_version', 'coverage', 'quality', 'delay', 'tenant']) assert.ok(r.body.meta[k], `${name}:${k}`);
  }
  for (const name of ['live', 'switches', 'campaigns']) assert.equal((await report(name)).body.data.status, 'NOT_AVAILABLE');
  assert.equal((await report('raw_export')).status, 404);
  const ov = (await report('overview')).body.data;
  assert.equal(ov.curve.points.length, 96);
  assert.equal(ov.diagnostics.count, 7);
});

test('시나리오는 결정적이고 demo_ id만, 비개인 집계 열만 쓴다', () => {
  const a = generateScenario(); const b = generateScenario();
  assert.deepEqual(a, b);
  const text = JSON.stringify(a);
  assert.ok(!/user_pseudo_id|demo_upid_|ga_session_id/.test(text));
  for (const sc of a) {
    assert.match(sc.source, /^demo_/); assert.match(sc.channel, /^demo_/);
    for (const r of sc.report_15m.slice(0, 5)) assert.deepEqual(Object.keys(r).filter((k) => /user|device|ip|session/i.test(k)), []);
  }
});
