import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeter, BOUNDARY_PRE_MS, BOUNDARY_PRE_MIN_MS, BOUNDARY_AFTER_MS, BOUNDARY_GAP_OK_MS, fsBucket } from '../src/meter.mjs';
import { buildBatches } from '../src/batcher.mjs';

const TAU = Date.UTC(2026, 11, 1, 23, 0, 0); // KST 08:00 경계(가상)
function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// 연속 시간 정답: P5 §5.1 정의를 재생 구간 목록에서 직접 계산
function truth(intervals, starts, tau, u = 0) {
  const ov = (a, b) => intervals.reduce((s, [f, t]) => s + Math.max(0, Math.min(t, b) - Math.max(f, a)), 0);
  const preTo = tau - u; const check = tau + u + BOUNDARY_AFTER_MS;
  const pre = ov(preTo - BOUNDARY_PRE_MS, preTo) >= BOUNDARY_PRE_MIN_MS;
  if (pre) {
    let cursor = preTo; let gap = 0;
    for (const [f, t] of intervals) { if (t < preTo || f > check) continue; gap = Math.max(gap, f - cursor); cursor = Math.max(cursor, t); }
    gap = Math.max(gap, check - cursor);
    const playingAtCheck = intervals.some(([f, t]) => f < check && t >= check);
    return { pre: 1, retained5: playingAtCheck && gap <= BOUNDARY_GAP_OK_MS ? 1 : 0, joined5: 0 };
  }
  return { pre: 0, retained5: 0, joined5: starts.some((s) => s >= preTo && s < check) ? 1 : 0 };
}

// 기기 하나를 1초 간격 진행 샘플로 흉내 낸다(Media3 position 폴링·timeupdate와 비슷한 해상도).
function simulate(plan, { boundary, step = 1000 }) {
  const c = { wall: plan.from - 5000, mono: 10_000 };
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono, getBoundaries: () => [boundary] });
  const adv = (ms) => { c.wall += ms; c.mono += ms; };
  let media = 0;
  const realIntervals = []; const realStarts = [];
  for (const seg of plan.segments) {
    adv(seg.at - c.wall);
    m.attempt(plan.channel);
    adv(400); // 시작 지연(버퍼링)
    m.progress(media);
    realStarts.push(c.wall);
    const from = c.wall;
    while (c.wall + step <= seg.end) { adv(step); media += step / 1000; m.progress(media); }
    realIntervals.push([from, c.wall]);
    m.stop();
  }
  if (plan.killed) return { out: null, real: truth(realIntervals, realStarts, boundary.at_ms, boundary.uncertainty_ms || 0) };
  adv(Math.max(0, boundary.at_ms + (boundary.uncertainty_ms || 0) + BOUNDARY_AFTER_MS + 5000 - c.wall));
  m.drain({ final: true });
  const out = m.drainBoundaries();
  return { out: out[0] || { pre: 0, retained5: 0, joined5: 0 }, real: truth(realIntervals, realStarts, boundary.at_ms, boundary.uncertainty_ms || 0) };
}

function randomPlan(rnd) {
  const s = TAU - 10 * 60_000 + Math.floor(rnd() * 16 * 60_000);
  const d = Math.floor(rnd() * 15 * 60_000);
  const segments = [{ at: s, end: s + d }];
  if (rnd() < 0.25 && d > 120_000) { // 중간 끊김(일시정지·재연결) 5~90초
    const cut = s + Math.floor(rnd() * d);
    const gap = 5000 + Math.floor(rnd() * 85_000);
    segments[0].end = cut;
    segments.push({ at: cut + gap, end: s + d + gap });
  }
  return { from: s, channel: 'demo_fm', segments, killed: rnd() < 0.03 };
}

test('합성 세션 10,000개: 기기 내 경계 판정이 연속 시간 정답과 99% 이상 일치한다 (P5 §10)', () => {
  const rnd = prng(2026);
  const boundary = { boundary_id: 'demo_fm:2026-12-02T08:00', channel: 'demo_fm', at_ms: TAU, delay_status: 'MEASURED' };
  let n = 0; let agree = 0; let killed = 0; const tally = { pre: 0, retained5: 0, joined5: 0 };
  for (let i = 0; i < 10_000; i += 1) {
    const r = simulate(randomPlan(rnd), { boundary });
    if (!r.out) { killed += 1; continue; }
    n += 1;
    if (r.out.pre === r.real.pre && r.out.retained5 === r.real.retained5 && r.out.joined5 === r.real.joined5) agree += 1;
    for (const k of Object.keys(tally)) tally[k] += r.out[k];
  }
  const rate = agree / n;
  assert.ok(rate >= 0.99, `agreement=${rate} n=${n}`);
  console.log(JSON.stringify({ n, agree, rate, killed, tally }));
  assert.ok(tally.pre > 1000 && tally.retained5 > 300 && tally.joined5 > 1000, JSON.stringify(tally));
  assert.ok(killed > 0);
});

test('지연 UNKNOWN 경계는 판정하지 않고, ESTIMATED는 오차만큼 창을 넓힌다', () => {
  const plan = { from: TAU - 5 * 60_000, channel: 'demo_fm', segments: [{ at: TAU - 5 * 60_000, end: TAU + 6 * 60_000 }] };
  assert.equal(simulate(plan, { boundary: { boundary_id: 'b', channel: 'demo_fm', at_ms: TAU, delay_status: 'UNKNOWN' } }).out.pre, 0);
  // 끝이 τ+305s라 MEASURED에서는 유지, ESTIMATED ±6s면 판정 시각 τ+306s에 이미 끝나 이탈
  const p2 = { from: TAU - 5 * 60_000, channel: 'demo_fm', segments: [{ at: TAU - 5 * 60_000, end: TAU + 305_000 }] };
  assert.equal(simulate(p2, { boundary: { boundary_id: 'b', channel: 'demo_fm', at_ms: TAU, delay_status: 'MEASURED' } }).out.retained5, 1);
  assert.equal(simulate(p2, { boundary: { boundary_id: 'b', channel: 'demo_fm', at_ms: TAU, delay_status: 'ESTIMATED', uncertainty_ms: 6000 } }).out.retained5, 0);
});

test('판정 전에 앱이 닫히면(final drain) truncated만 보내고, 출력에는 식별값이 없다', () => {
  const c = { wall: TAU - 120_000, mono: 1000 };
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono, getBoundaries: () => [{ boundary_id: 'demo_fm:x', channel: 'demo_fm', at_ms: TAU, delay_status: 'MEASURED' }] });
  m.attempt('demo_fm'); m.progress(0);
  let media = 0;
  for (let t = 0; t < 180_000; t += 1000) { c.wall += 1000; c.mono += 1000; media += 1; m.progress(media); }
  m.drain({ final: true });
  const out = m.drainBoundaries();
  assert.deepEqual(out, [{ boundary_id: 'demo_fm:x', channel: 'demo_fm', pre: 0, retained5: 0, joined5: 0, truncated: 1 }]);
  const batches = buildBatches([], { sourceId: 'demo_partner', platform: 'pwa', boundaries: out, client: 'chrome', uuid: () => '00000000-0000-4000-8000-000000000001' });
  assert.equal(batches.length, 1);
  assert.deepEqual(Object.keys(batches[0]).sort(), ['batch_id', 'boundaries', 'client', 'platform', 'rows', 'source_id', 'v']);
});

test('첫 소리 지연 히스토그램과 idle_long(4시간 무조작) 분리', () => {
  assert.deepEqual([400, 900, 1500, 2500, 4000, 6400, 9000, 20000].map(fsBucket), [0, 1, 2, 3, 4, 5, 6, 7]);
  const c = { wall: Date.UTC(2026, 11, 1), mono: 1000 };
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  m.attempt('demo_fm'); c.wall += 6400; c.mono += 6400; m.progress(0);
  let media = 0;
  for (let t = 0; t < 4.5 * 3600_000; t += 1000) { c.wall += 1000; c.mono += 1000; media += 1; m.progress(media); }
  m.stop();
  const rows = m.drain({ final: true });
  const sum = (f) => rows.reduce((a, r) => a + r[f], 0);
  assert.equal(rows.reduce((a, r) => a + r.fs_hist[5], 0), 1);
  const idle = sum('idle_long_ms');
  assert.ok(Math.abs(idle - (0.5 * 3600_000 + 6400)) <= 2000, `idle=${idle}`);
});
