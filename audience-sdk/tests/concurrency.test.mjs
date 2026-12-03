// 비동기 전송·철회·재동의·큐 경합, 시작 성공률 기간 경계(R: 안정화 항목).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeter } from '../src/meter.mjs';
import { createBatcher } from '../src/batcher.mjs';

function clock(startWall = Date.UTC(2026, 11, 1, 14, 59, 30)) { // KST 23:59:30
  const c = { wall: startWall, mono: 1_000 };
  c.advance = (ms) => { c.wall += ms; c.mono += ms; };
  return c;
}
function deferred() { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; }
const noTimer = { setTimer: () => 0, clearTimer: () => {} };
function session(m, c, ms = 5_000) { const media = { t: 0 }; m.attempt('demo_a'); c.advance(400); m.progress(0); for (let t = 0; t < ms; t += 250) { c.advance(250); media.t += 0.25; m.progress(media.t); } m.stop(); }

test('시작은 시도가 일어난 분에 기록된다: 자정 직전 시도·직후 시작이 다른 날로 갈라지지 않는다', () => {
  const c = clock(Date.UTC(2026, 11, 1, 14, 59, 58)); // KST 23:59:58
  const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  m.attempt('demo_a'); c.advance(3_500); m.progress(0); // 시작은 다음 날 00:00:01.5
  const media = { t: 0 }; for (let t = 0; t < 10_000; t += 250) { c.advance(250); media.t += 0.25; m.progress(media.t); }
  m.stop();
  const rows = m.drain({ final: true });
  const first = rows.find((r) => r.attempts === 1);
  assert.equal(first.starts, 1, '시도와 같은 분 행에 시작');
  assert.ok(rows.every((r) => r.starts <= r.attempts));
  assert.equal(first.fs_hist[4], 1); // 첫 소리 3.5초 → 3000~5000 구간
});

test('전송 중 철회: 진행 중이던 전송 결과가 철회 뒤 큐를 건드리지 않고, 재동의 뒤 새 배치만 보낸다', async () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const calls = []; const pending = [];
  const b = createBatcher({ meter: m, sourceId: 'demo_partner', platform: 'pwa', transport: (p) => { calls.push(p.batch_id); const d = deferred(); pending.push(d); return d.p; }, ...noTimer });
  session(m, c);
  const f1 = b.flush({ final: true });
  await Promise.resolve();
  assert.equal(calls.length, 1);
  b.revoke(); // 사용자가 철회
  assert.equal(b.queued().length, 0);
  session(m, c); // 철회 뒤 재동의 전에 재생해도 gate가 열려 있는 한 새 데이터. (gate는 호스트가 닫는다)
  b.flush({ final: true });
  const newId = b.queued()[0].batch_id;
  pending[0].resolve(true); // 철회 전 전송이 늦게 성공
  await new Promise((r) => setTimeout(r, 0));
  // 늦게 온 성공이 새 배치를 지우면 안 된다
  assert.equal(b.queued()[0].batch_id, newId);
  assert.ok(calls.includes(newId), '새 배치는 실제로 전송 시도됨');
  assert.equal(b.stats().discarded_after_revoke, 1);
  pending[1].resolve(true); await f1;
  assert.equal(b.queued().length, 0);
  assert.equal(b.stats().sent, 1); // 철회 뒤 성공은 집계 안 함, 새 배치 1건만
});

test('동시 flush: 진행 중 루프가 있어도 final flush는 나중 배치까지 기다린 뒤 끝난다', async () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  const sent = [];
  const b = createBatcher({ meter: m, sourceId: 'demo_partner', platform: 'pwa', transport: async (p) => { await new Promise((r) => setTimeout(r, 5)); sent.push(p.batch_id); return true; }, ...noTimer });
  session(m, c); c.advance(61_000);
  const a = b.flush(); // 닫힌 분만 전송 시작
  session(m, c);
  const z = b.flush({ final: true }); // 진행 중 루프 뒤에 이어서
  await z;
  assert.equal(b.queued().length, 0);
  assert.equal(new Set(sent).size, sent.length); // 같은 배치를 두 번 보내지 않음
  assert.ok(sent.length >= 2);
  await a;
});

test('철회 중 실패 재시도는 하지 않고, 플래그 OFF 동안 들어온 행은 버린다', async () => {
  const c = clock(); const m = createMeter({ wallNow: () => c.wall, monoNow: () => c.mono });
  let enabled = true; const d = deferred(); let n = 0;
  const b = createBatcher({ meter: m, sourceId: 'demo_partner', platform: 'pwa', isEnabled: () => enabled, transport: () => { n += 1; return n === 1 ? d.p : Promise.resolve(true); }, ...noTimer });
  session(m, c);
  const f = b.flush({ final: true });
  await Promise.resolve();
  b.revoke(); enabled = false;
  d.resolve(false); await f;
  assert.equal(b.queued().length, 0);
  session(m, c); await b.flush({ final: true });
  assert.equal(n, 1); // OFF 동안 아무것도 보내지 않음
  enabled = true; session(m, c); await b.flush({ final: true });
  assert.equal(n, 2);
});
