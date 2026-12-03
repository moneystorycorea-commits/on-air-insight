import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeter, minuteOf, QUALIFY_MS } from '../src/meter.mjs';
import { buildBatches, createBatcher, MAX_ROWS, MAX_BYTES } from '../src/batcher.mjs';

// 가짜 시계: wall(벽시계)과 mono(단조)를 따로 움직일 수 있다.
function clock(startWall = Date.UTC(2026, 11, 1, 0, 0, 0)) {
  const c = { wall: startWall, mono: 1_000 };
  c.advance = (ms) => { c.wall += ms; c.mono += ms; };
  return c;
}
// 재생 시뮬레이터: stepMs마다 timeupdate, mediaRate로 미디어 진행
function play(meter, c, media, ms, { step = 250, rate = 1 } = {}) {
  for (let t = 0; t < ms; t += step) { c.advance(step); media.t += (step / 1000) * rate; meter.progress(media.t); }
}
const sum = (rows, f) => rows.reduce((a, r) => a + r[f], 0);

test('제어된 60분 재생: 오차 1% 이내, 분 버킷 60개, 버킷당 60초 이하', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); c.advance(800); m.progress(0);
  play(m, c, media, 60 * 60_000);
  m.stop();
  const rows = m.drain({ final: true });
  const played = sum(rows, 'played_ms');
  assert.ok(Math.abs(played - 3_600_000) / 3_600_000 <= 0.01, `played=${played}`);
  assert.ok(rows.every((r) => r.played_ms <= 60_000));
  assert.equal(sum(rows, 'starts'), 1);
  assert.equal(sum(rows, 'attempts'), 1);
  assert.equal(sum(rows, 'stops'), 1);
  assert.equal(sum(rows, 'qualified5'), 1);
  assert.equal(sum(rows, 'buffering_ms'), 800);
});

test('버퍼링·일시정지 구간은 재생량에서 빠지고 buffering_ms로 분리된다', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0);
  play(m, c, media, 30_000);
  m.buffering(); c.advance(4_000); // 4초 버퍼링
  m.progress(media.t); play(m, c, media, 30_000);
  m.pause(); c.advance(120_000); // 2분 일시정지
  m.progress(media.t); play(m, c, media, 10_000);
  m.stop();
  const rows = m.drain({ final: true });
  assert.equal(sum(rows, 'played_ms'), 70_000);
  assert.equal(sum(rows, 'buffering_ms'), 4_000);
});

test('미디어가 멈췄는데 timeupdate만 오는 stall은 재생으로 세지 않는다', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0);
  play(m, c, media, 10_000);
  play(m, c, media, 10_000, { rate: 0 }); // 진행 없음
  m.stop();
  const rows = m.drain({ final: true });
  assert.equal(sum(rows, 'played_ms'), 10_000);
  assert.ok(m.stats().dropped_ms >= 9_000);
});

test('절전(단조 시계 5초 초과 공백)은 버리고, 미디어 점프도 경과 시간 이상 인정하지 않는다', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0);
  play(m, c, media, 10_000);
  c.advance(600_000); media.t += 600; m.progress(media.t); // 10분 절전 후 깨어남
  play(m, c, media, 1_000);
  media.t += 30; m.progress(media.t); // 라이브 엣지로 30초 점프(경과 0)
  m.stop();
  const rows = m.drain({ final: true });
  assert.equal(sum(rows, 'played_ms'), 11_000);
  assert.ok(m.stats().dropped_ms >= 600_000);
});

test('벽시계 점프는 기준점을 다시 잡고 재생량은 유지된다', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0);
  play(m, c, media, 30_000);
  c.wall -= 3_600_000; // 사용자가 시계를 1시간 되돌림
  play(m, c, media, 30_000);
  m.stop();
  const rows = m.drain({ final: true });
  assert.equal(sum(rows, 'played_ms'), 60_000);
  assert.equal(m.stats().clock_adjust, 1);
});

test('음소거 재생은 muted_ms로 표시되고 5분 유지 판정에서 빠진다', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0);
  m.muted(true);
  play(m, c, media, QUALIFY_MS + 60_000);
  m.stop();
  const rows = m.drain({ final: true });
  assert.equal(sum(rows, 'muted_ms'), sum(rows, 'played_ms'));
  assert.equal(sum(rows, 'qualified5'), 0);
});

test('채널 변경은 이전 세션을 stop으로 닫고 새 시도를 센다', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0); play(m, c, media, 20_000);
  m.attempt('demo_b'); m.progress(media.t); play(m, c, media, 20_000);
  m.stop();
  const rows = m.drain({ final: true });
  const by = (ch) => rows.filter((r) => r.channel === ch);
  assert.equal(sum(by('demo_a'), 'played_ms'), 20_000);
  assert.equal(sum(by('demo_b'), 'played_ms'), 20_000);
  assert.equal(sum(by('demo_a'), 'stops'), 1);
  assert.equal(sum(rows, 'attempts'), 2);
});

test('분 경계를 넘는 구간은 분마다 나뉘고 UTC 분으로 정렬된다', () => {
  const c = clock(Date.UTC(2026, 11, 1, 14, 59, 50)); // KST 23:59:50
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0); play(m, c, media, 20_000); m.stop();
  const rows = m.drain({ final: true });
  assert.deepEqual(rows.map((r) => r.minute), [minuteOf(Date.UTC(2026, 11, 1, 14, 59)), minuteOf(Date.UTC(2026, 11, 1, 15, 0))]);
  assert.deepEqual(rows.map((r) => r.played_ms), [10_000, 10_000]);
});

test('gate가 false면 아무것도 기록하지 않는다(fail closed)', () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono, gate: () => false });
  m.attempt('demo_a'); m.progress(0); c.advance(10_000); m.progress(10); m.stop();
  assert.equal(m.drain({ final: true }).length, 0);
  assert.equal(m.stats().gated, 1);
});

test('drain()은 현재 분을 남기고 닫힌 분만 꺼낸다', () => {
  const c = clock(Date.UTC(2026, 11, 1, 0, 0, 30)); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0); play(m, c, media, 60_000);
  const closed = m.drain();
  assert.deepEqual(closed.map((r) => r.minute), [minuteOf(Date.UTC(2026, 11, 1, 0, 0))]);
  assert.equal(m.pendingRows(), 1);
});

test('buildBatches: 32행·16KiB 상한으로 나누고 스키마 v3을 붙인다', () => {
  let n = 0; const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const rows = Array.from({ length: 70 }, (_, i) => ({ minute: 1796202000 + i * 60, channel: 'demo_a', played_ms: 60000, muted_ms: 0, buffering_ms: 0, starts: 0, attempts: 0, qualified5: 0, stops: 0 }));
  const bs = buildBatches(rows, { sourceId: 'demo_partner', platform: 'pwa', uuid });
  assert.equal(bs.length, 3);
  for (const b of bs) {
    assert.equal(b.v, 3);
    assert.ok(b.rows.length <= MAX_ROWS);
    assert.ok(new TextEncoder().encode(JSON.stringify(b)).length <= MAX_BYTES);
  }
  assert.equal(new Set(bs.map((b) => b.batch_id)).size, 3);
});

test('batcher: 실패하면 같은 batch_id로 최대 2회 재시도 후 버린다', async () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  m.attempt('demo_a'); m.progress(0); play(m, c, media, 5_000); m.stop();
  const seen = [];
  const b = createBatcher({ meter: m, sourceId: 'demo_partner', platform: 'pwa', transport: async (p) => { seen.push(p.batch_id); return false; }, setTimer: () => 0, clearTimer: () => {} });
  await b.flush({ final: true }); await b.flush(); await b.flush(); await b.flush();
  assert.equal(seen.length, 3);
  assert.equal(new Set(seen).size, 1);
  assert.equal(b.stats().failed, 1);
  assert.equal(b.queued().length, 0);
});

test('batcher: 철회·플래그 OFF면 대기 큐와 미전송 행을 즉시 버리고 보내지 않는다', async () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const media = { t: 0 };
  let enabled = true; let sent = 0;
  const b = createBatcher({ meter: m, sourceId: 'demo_partner', platform: 'pwa', isEnabled: () => enabled, transport: async () => { sent += 1; return false; }, setTimer: () => 0, clearTimer: () => {} });
  m.attempt('demo_a'); m.progress(0); play(m, c, media, 5_000); m.stop();
  await b.flush({ final: true }); // 1회 실패, 큐에 남음
  enabled = false;
  await b.flush();
  assert.equal(b.queued().length, 0);
  assert.equal(sent, 1);
  m.attempt('demo_a'); m.progress(media.t); play(m, c, media, 5_000);
  b.revoke();
  assert.equal(m.pendingRows(), 0);
});
