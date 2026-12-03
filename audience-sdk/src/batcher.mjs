// Audience SDK v3 — 배치 전송기
// - 2분(FLUSH_MS)마다 닫힌 분 행을 보낸다. 종료·채널 변경·페이지 이탈 때 flush({final:true})로 남은 행까지 보낸다.
// - 배치 하나는 최대 32행·16KiB. 넘으면 여러 배치로 나눈다.
// - batch_id는 암호학적 난수 UUID, 같은 배치를 재시도할 때만 재사용한다(최대 2회 재시도). 배치 사이를 잇는 값은 없다.
// - 대기 큐는 메모리에만 둔다(지속 저장은 승인 전 금지). 철회·플래그 OFF면 큐를 즉시 버린다.
// - 전송 실패는 재생에 영향을 주지 않는다.

export const SCHEMA_VERSION = 3;
export const FLUSH_MS = 120_000;
export const MAX_ROWS = 32;
export const MAX_BYTES = 16 * 1024;
export const MAX_RETRIES = 2;
export const MAX_QUEUE_BATCHES = 20;
export const MAX_BOUNDARIES = 16;
export const CLIENT_FAMILIES = ['chrome', 'safari', 'firefox', 'samsung', 'app', 'other'];

function defaultUuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  throw new Error('crypto.randomUUID unavailable');
}

// 스키마 3.1: v=3 + 선택 필드(client, rows[].idle_long_ms·fs_hist, boundaries[]). 행이 없어도 경계 카운터만 보낼 수 있다.
export function buildBatches(rows, { sourceId, platform, uuid = defaultUuid, boundaries = [], client } = {}) {
  const batches = [];
  const make = (rs, bs) => {
    const b = { v: SCHEMA_VERSION, source_id: sourceId, batch_id: uuid(), platform, rows: rs };
    if (client && CLIENT_FAMILIES.includes(client)) b.client = client;
    if (bs && bs.length) b.boundaries = bs;
    return b;
  };
  let cur = [];
  for (const r of rows) {
    const next = [...cur, r];
    const tooBig = next.length > MAX_ROWS || new TextEncoder().encode(JSON.stringify(make(next))).length > MAX_BYTES;
    if (tooBig && cur.length) { batches.push(make(cur)); cur = [r]; } else cur = next;
  }
  if (cur.length) batches.push(make(cur));
  // 경계 카운터는 별도 배치(최대 16개씩)로 보낸다. uuid가 다르므로 행 배치와 연결되지 않는다.
  for (let i = 0; i < boundaries.length; i += MAX_BOUNDARIES) batches.push(make([], boundaries.slice(i, i + MAX_BOUNDARIES)));
  return batches;
}

export function createBatcher({ meter, transport, sourceId, platform, client, isEnabled = () => true, uuid = defaultUuid, setTimer = setInterval, clearTimer = clearInterval }) {
  const queue = []; // { payload, tries }
  let timer = null;
  let running = null; // 진행 중인 전송 루프(Promise). 동시에 하나만 돈다.
  let epoch = 0; // revoke()마다 증가: 철회 전에 시작된 전송 결과가 철회 뒤 큐를 건드리지 못하게 한다
  const stats = { sent: 0, failed: 0, dropped: 0, discarded_after_revoke: 0 };

  async function loop() {
    while (queue.length) {
      if (!isEnabled()) { stats.dropped += queue.length; queue.length = 0; break; }
      const item = queue[0];
      const myEpoch = epoch;
      let ok = false;
      try { ok = await transport(item.payload); } catch (e) { ok = false; }
      if (myEpoch !== epoch) { stats.discarded_after_revoke += 1; continue; } // 철회됨: 결과 무시, 재시도 없음
      const idx = queue.indexOf(item);
      if (idx === -1) continue; // 큐 상한으로 이미 밀려난 항목
      if (ok) { queue.splice(idx, 1); stats.sent += 1; continue; }
      item.tries += 1;
      if (item.tries > MAX_RETRIES) { queue.splice(idx, 1); stats.failed += 1; continue; }
      break; // 다음 주기에 같은 batch_id로 재시도
    }
  }
  // 이미 전송 중이면 그 루프가 끝난 뒤 한 번 더 돌려, 나중에 들어온 배치(final flush 포함)도 기다릴 수 있게 한다.
  function pump() {
    const next = (running || Promise.resolve()).then(() => loop());
    const mine = next.finally(() => { if (running === mine) running = null; });
    running = mine;
    return mine;
  }

  function enqueue(rows) {
    const boundaries = meter.drainBoundaries ? meter.drainBoundaries() : [];
    if (!rows.length && !boundaries.length) return;
    if (!isEnabled()) { stats.dropped += 1; return; }
    for (const payload of buildBatches(rows, { sourceId, platform, uuid, boundaries, client })) {
      if (queue.length >= MAX_QUEUE_BATCHES) { queue.shift(); stats.dropped += 1; }
      queue.push({ payload, tries: 0 });
    }
  }

  return {
    start() { if (!timer) timer = setTimer(() => { enqueue(meter.drain()); pump(); }, FLUSH_MS); },
    stopTimer() { if (timer) { clearTimer(timer); timer = null; } },
    flush({ final = false } = {}) { enqueue(meter.drain({ final })); return pump(); },
    revoke() { meter.revoke(); epoch += 1; stats.dropped += queue.length; queue.length = 0; },
    queued: () => queue.map((q) => q.payload),
    stats: () => ({ ...stats })
  };
}
