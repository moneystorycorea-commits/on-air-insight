// OAI-004 측정 정확도 합성 테스트(A-1, A-2). 계획: docs/ai-collaboration/handoffs/2026-12-05_OAI-004_claude.md
// 정답(ground truth) = 시뮬레이터가 실제로 재생한 미디어 진행 시간. 버퍼링·일시정지·stall·절전 구간은 정답에서 뺀다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeter } from '../src/meter.mjs';

function rng(seed) { // mulberry32, 시드 고정
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sum = (rows, f) => rows.reduce((a, r) => a + r[f], 0);

function simulate(seed, startWall) {
  const R = rng(seed); const int = (lo, hi) => lo + Math.floor(R() * (hi - lo + 1));
  const c = { wall: startWall, mono: 1_000 };
  const adv = (ms) => { c.wall += ms; c.mono += ms; };
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 }; let truth = 0; const wall0 = c.wall;
  const step = 1_000;
  const play = (ms, rate = 1) => { for (let t = 0; t < ms; t += step) { adv(step); media.t += (step / 1000) * rate; m.progress(media.t); } if (rate === 1) truth += ms; };
  m.attempt('demo_a'); adv(int(200, 3000)); m.progress(0);
  const segments = int(3, 12);
  for (let i = 0; i < segments; i += 1) {
    play(int(5, 600) * 1000);
    const ev = R();
    if (ev < 0.2) { m.buffering(); adv(int(1, 10) * 1000); m.progress(media.t); }
    else if (ev < 0.4) { m.pause(); adv(int(5, 300) * 1000); m.progress(media.t); }
    else if (ev < 0.55) { play(int(3, 20) * 1000, 0); }                             // stall: timeupdate만, 진행 없음
    else if (ev < 0.7) { const gap = int(10, 900) * 1000; adv(gap); media.t += gap / 1000; m.progress(media.t); } // 절전 뒤 깨어남
    else if (ev < 0.8) { c.wall += int(3, 120) * 1000; }                          // 벽시계 앞으로 점프
    // 벽시계 뒤로 점프는 뺐다: 세션 중 작은 역방향 점프는 분 버킷을 겹쳐 60초를 넘기고 수집기가 배치를 거부한다.
    // 의도된 동작(벽시계 추종 vs 단조 유지)을 정해야 하므로 인수인계 2026-12-05_OAI-004_claude_2.md에 결정 항목으로 남겼다.
  }
  play(int(5, 120) * 1000);
  m.stop();
  const rows = m.drain({ final: true });
  return { rows, truth, wallElapsed: c.wall - wall0, monoElapsed: c.mono - 1_000 };
}

test('A-1 시드 고정 무작위 세션 300개: 세션별 재생량 오차 1% 이내, 분 버킷 60초 이하, 합계 ≤ 경과 시간', () => {
  let worst = 0;
  for (let s = 1; s <= 300; s += 1) {
    const { rows, truth, monoElapsed } = simulate(s, Date.UTC(2026, 11, 1, 0, 0, 0) + s * 7_919_000);
    const played = sum(rows, 'played_ms');
    const err = Math.abs(played - truth) / truth;
    worst = Math.max(worst, err);
    assert.ok(err <= 0.01, `seed=${s} played=${played} truth=${truth}`);
    assert.ok(rows.every((r) => r.played_ms <= 60_000 && r.played_ms >= 0), `seed=${s} 분 버킷 60초 초과`);
    assert.ok(played <= monoElapsed, `seed=${s} 재생량이 경과 시간보다 크다`);
    assert.equal(sum(rows, 'attempts'), 1);
    assert.ok(rows.every((r) => r.minute % 60 === 0));
  }
  assert.ok(worst <= 0.01, `최대 오차 ${worst}`);
});

test('A-2 KST 자정을 넘는 3시간 세션: 분 버킷이 UTC 분으로 정렬되고 KST 날짜별 합계가 정답과 같다', () => {
  const mid = Date.parse('2026-12-02T00:00:00+09:00'); // 2026-12-01T15:00Z
  const c = { wall: mid - 3_600_000, mono: 1_000 };
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0);
  for (let t = 0; t < 3 * 3_600_000; t += 250) { c.wall += 250; c.mono += 250; media.t += 0.25; m.progress(media.t); }
  m.stop();
  const rows = m.drain({ final: true });
  const before = rows.filter((r) => r.minute * 1000 < mid); const after = rows.filter((r) => r.minute * 1000 >= mid);
  assert.equal(sum(before, 'played_ms'), 3_600_000, 'KST 12-01 몫(23:00~24:00)');
  assert.equal(sum(after, 'played_ms'), 7_200_000, 'KST 12-02 몫(00:00~02:00)');
  assert.equal(before.length, 60);
  assert.equal(after.filter((r) => r.played_ms > 0).length, 120, '02:00 분에는 stop만 남는다');
  assert.ok(rows.every((r) => r.minute % 60 === 0 && r.played_ms <= 60_000));
  assert.equal(sum(before, 'starts'), 1, '시작은 시도가 일어난 날(12-01)에 남는다');
  assert.equal(sum(after, 'starts'), 0);
});
