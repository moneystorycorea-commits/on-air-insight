// Audience SDK v3 — 재생 진행 측정기 (순수 로직, 시계·미디어는 어댑터가 넣는다)
//
// 원칙
// - 재생량은 "미디어 진행량"과 "단조 시계 경과" 중 작은 값만 인정한다. 벽시계만으로는 누적하지 않는다.
// - 재생 중 두 샘플 사이 단조 시계 간격이 MAX_GAP_MS를 넘으면(절전·탭 정지) 그 구간은 버린다(dropped_ms로 셈).
//   미디어 진행 값이 없는 정산(일시정지·정지 직전)은 0으로 인정한다(보수적, 샘플 간격(timeupdate 약 250ms)만큼 과소).
// - 5분 유지(qualified5)는 음소거가 아닌 재생 누적 300초 도달 시 세션당 1회.
// - 분 버킷은 UTC epoch 분. 버킷 배정 시각 = 세션 시작 때 잡은 (벽시계 - 단조 시계) 기준점 + 단조 시계.
//   벽시계가 기준점에서 CLOCK_JUMP_MS 넘게 벗어나면 기준점을 다시 잡고 clock_adjust를 센다.
// - 음소거(또는 볼륨 0) 중 진행은 played_ms에 포함하되 muted_ms로 따로 표시한다(청취로 간주하지 않음).
// - 편성 경계(P5 §5): 승인된 경계 시각표(getBoundaries)를 받아 기기 안에서 pre/retained5/joined5를 판정하고
//   경계 카운터만 내보낸다. 재생 구간 기록은 메모리에만 20분 두며, 세션·기기·사용자 식별값과 연결하지 않는다.
//   지연 UNKNOWN 경계는 판정하지 않는다. ESTIMATED는 오차만큼 판정 창을 넓힌다.
// - gate()가 false면 아무것도 기록하지 않는다(동의·권리·설정 확인 실패 시 fail closed).
// - 개인 식별값·연속 시청 경로를 만들지 않는다. 출력은 (minute, channel) 집계 행뿐이다.

export const MINUTE_MS = 60_000;
export const MAX_GAP_MS = 5_000;
export const CLOCK_JUMP_MS = 2_000;
export const QUALIFY_MS = 300_000;
export const MAX_BUFFER_GAP_MS = 30_000;
export const IDLE_LONG_MS = 4 * 3600_000;          // P5 §3: 마지막 조작 후 4시간 넘는 연속 재생은 idle_long으로 분리
export const FS_EDGES_MS = [500, 1000, 2000, 3000, 5000, 8000, 13000]; // 첫 소리 지연 히스토그램 8구간
// 편성 경계 판정(P5 §5.1)
export const BOUNDARY_PRE_MS = 60_000;
export const BOUNDARY_PRE_MIN_MS = 30_000;
export const BOUNDARY_AFTER_MS = 300_000;
export const BOUNDARY_GAP_OK_MS = 30_000;
const INTERVAL_KEEP_MS = 20 * 60_000;

export function minuteOf(epochMs) {
  return Math.floor(epochMs / MINUTE_MS) * 60; // UTC epoch seconds, minute aligned
}

function emptyRow(minute, channel) {
  return { minute, channel, played_ms: 0, muted_ms: 0, buffering_ms: 0, starts: 0, attempts: 0, qualified5: 0, stops: 0, idle_long_ms: 0, fs_hist: [0, 0, 0, 0, 0, 0, 0, 0] };
}

export function fsBucket(ms) {
  const i = FS_EDGES_MS.findIndex((e) => ms < e);
  return i === -1 ? FS_EDGES_MS.length : i;
}

export function createMeter({ wallNow, monoNow, gate = () => true, getBoundaries = () => [] }) {
  if (typeof wallNow !== 'function' || typeof monoNow !== 'function') throw new Error('wallNow/monoNow required');
  const rows = new Map(); // `${minute}|${channel}` -> row
  const stats = { dropped_ms: 0, clock_adjust: 0, gated: 0 };
  let session = null; // { channel, anchor, lastMono, lastMedia, state, muted, audible, qualified, started, attemptMono }
  let lastInteraction = wallNow();
  const intervals = new Map(); // channel -> [[from,to], ...] (버킷 시각 ms, 메모리 전용)
  const startTimes = new Map(); // channel -> [t, ...]
  const doneBoundaries = new Set();
  const boundaryOut = [];

  function row(minute, channel) {
    const k = `${minute}|${channel}`;
    let r = rows.get(k);
    if (!r) { r = emptyRow(minute, channel); rows.set(k, r); }
    return r;
  }

  function bucketTime(mono) {
    return session.anchor + mono;
  }

  function checkClock(mono) {
    const expected = session.anchor + mono;
    const wall = wallNow();
    if (Math.abs(wall - expected) > CLOCK_JUMP_MS) {
      session.anchor = wall - mono;
      stats.clock_adjust += 1;
    }
  }

  // [fromMono, toMono) 구간의 amountMs를 분 경계에 따라 비례 배분한다.
  function spread(fromMono, toMono, amountMs, field) {
    if (amountMs <= 0) return;
    const span = toMono - fromMono;
    let t = bucketTime(fromMono);
    const end = bucketTime(toMono);
    let left = amountMs;
    while (t < end && left > 0) {
      const nextBoundary = (Math.floor(t / MINUTE_MS) + 1) * MINUTE_MS;
      const segEnd = Math.min(nextBoundary, end);
      const share = segEnd === end ? left : Math.round(amountMs * (segEnd - t) / span);
      const take = Math.min(left, share);
      row(minuteOf(t), session.channel)[field] += take;
      left -= take;
      t = segEnd;
    }
    if (left > 0) row(minuteOf(end - 1), session.channel)[field] += left;
  }

  function countAt(mono, field) {
    row(minuteOf(bucketTime(mono)), session.channel)[field] += 1;
  }

  function addInterval(channel, from, to) {
    let list = intervals.get(channel);
    if (!list) { list = []; intervals.set(channel, list); }
    const last = list[list.length - 1];
    if (last && from - last[1] <= 1000) last[1] = Math.max(last[1], to);
    else list.push([from, to]);
    while (list.length && list[0][1] < to - INTERVAL_KEEP_MS) list.shift();
  }

  function overlap(channel, a, b) {
    let sum = 0;
    for (const [f, t] of intervals.get(channel) || []) sum += Math.max(0, Math.min(t, b) - Math.max(f, a));
    return sum;
  }

  // [a, b] 구간에서 재생이 끊긴 가장 긴 공백(시작·끝 포함)
  function maxGap(channel, a, b) {
    let cursor = a; let gap = 0;
    for (const [f, t] of intervals.get(channel) || []) {
      if (t < a || f > b) continue;
      gap = Math.max(gap, Math.max(0, f - cursor));
      cursor = Math.max(cursor, t);
    }
    return Math.max(gap, Math.max(0, b - cursor));
  }

  function evaluateBoundaries(now, { final = false } = {}) {
    let list;
    try { list = getBoundaries() || []; } catch (e) { list = []; }
    for (const b of list) {
      if (!b || doneBoundaries.has(b.boundary_id) || b.delay_status === 'UNKNOWN') continue;
      if (!['MEASURED', 'ESTIMATED'].includes(b.delay_status)) continue;
      const u = b.delay_status === 'ESTIMATED' ? Math.max(0, b.uncertainty_ms || 0) : 0;
      const tau = b.at_ms;
      const preFrom = tau - u - BOUNDARY_PRE_MS; const preTo = tau - u;
      const check = tau + u + BOUNDARY_AFTER_MS;
      if (now < preTo) continue;
      const pre = overlap(b.channel, preFrom, preTo) >= BOUNDARY_PRE_MIN_MS;
      if (now < check + 1000) {
        if (final && pre) { boundaryOut.push({ boundary_id: b.boundary_id, channel: b.channel, pre: 0, retained5: 0, joined5: 0, truncated: 1 }); doneBoundaries.add(b.boundary_id); }
        continue;
      }
      doneBoundaries.add(b.boundary_id);
      if (pre) {
        const retained = overlap(b.channel, check - 1000, check) > 0 && maxGap(b.channel, preTo, check) <= BOUNDARY_GAP_OK_MS ? 1 : 0;
        boundaryOut.push({ boundary_id: b.boundary_id, channel: b.channel, pre: 1, retained5: retained, joined5: 0, truncated: 0 });
      } else {
        const joined = (startTimes.get(b.channel) || []).some((t) => t >= preTo && t < check) ? 1 : 0;
        if (joined) boundaryOut.push({ boundary_id: b.boundary_id, channel: b.channel, pre: 0, retained5: 0, joined5: 1, truncated: 0 });
      }
    }
  }

  // 마지막 샘플 이후 경과를 현재 상태에 따라 정산한다.
  function settle(mono, mediaSec) {
    if (!session) return;
    const dMono = mono - session.lastMono;
    if (dMono <= 0) { session.lastMono = Math.max(session.lastMono, mono); return; }
    if (session.state === 'playing') {
      if (dMono > MAX_GAP_MS) {
        stats.dropped_ms += dMono; // 절전·탭 정지 등 신뢰할 수 없는 구간
      } else {
        let credit = 0;
        if (Number.isFinite(mediaSec) && Number.isFinite(session.lastMedia)) {
          const dMedia = (mediaSec - session.lastMedia) * 1000;
          // 미디어가 멈췄거나 거꾸로 갔으면 0, 앞섰으면 단조 시계 경과까지만(라이브 엣지 점프 방지)
          credit = dMedia <= 0 ? 0 : Math.min(dMedia, dMono);
        }
        credit = Math.round(credit);
        if (dMono > credit) stats.dropped_ms += dMono - credit; // 진행 없는 경과(stall 등)
        spread(session.lastMono, mono, credit, 'played_ms');
        if (credit > 0) {
          addInterval(session.channel, bucketTime(mono) - credit, bucketTime(mono));
          if (bucketTime(mono) - lastInteraction > IDLE_LONG_MS) spread(session.lastMono, mono, credit, 'idle_long_ms');
        }
        if (session.muted) spread(session.lastMono, mono, credit, 'muted_ms');
        else session.audible += credit;
        if (!session.qualified && session.audible >= QUALIFY_MS) {
          session.qualified = true;
          countAt(mono, 'qualified5');
        }
      }
    } else if (session.state === 'buffering') {
      if (dMono > MAX_BUFFER_GAP_MS) stats.dropped_ms += dMono;
      else spread(session.lastMono, mono, dMono, 'buffering_ms');
    }
    session.lastMono = mono;
    if (Number.isFinite(mediaSec)) session.lastMedia = mediaSec;
  }

  function endSession(mono) {
    if (!session) return;
    settle(mono, session.state === 'playing' ? undefined : session.lastMedia);
    if (session.started) countAt(mono, 'stops');
    session = null;
  }

  const api = {
    // 사용자가 채널 재생을 시도함(같은 채널 재시도는 새 시도)
    attempt(channel) {
      const mono = monoNow();
      endSession(mono);
      if (!gate(channel)) { stats.gated += 1; return; }
      lastInteraction = wallNow();
      session = { channel, anchor: wallNow() - mono, lastMono: mono, lastMedia: NaN, state: 'buffering', muted: false, audible: 0, qualified: false, started: false, attemptMono: mono };
      countAt(mono, 'attempts');
    },
    // 미디어 진행 샘플(timeupdate, Media3 position 등). mediaSec = currentTime
    progress(mediaSec) {
      if (!session) return;
      const mono = monoNow();
      checkClock(mono);
      if (session.state !== 'playing') {
        settle(mono, mediaSec);
        session.state = 'playing';
        session.lastMedia = mediaSec;
        if (!session.started) {
          session.started = true;
          // 시작은 그 시도가 일어난 분에 센다: 기간 경계(자정·보고 기간 끝)에서 시도와 시작이 갈라져
          // 시작 성공률이 100%를 넘거나 기간마다 어긋나는 것을 막는다(시도 1건 ↔ 시작 최대 1건, 같은 버킷).
          countAt(session.attemptMono, 'starts');
          row(minuteOf(bucketTime(session.attemptMono)), session.channel).fs_hist[fsBucket(mono - session.attemptMono)] += 1;
          const st = startTimes.get(session.channel) || [];
          st.push(bucketTime(mono));
          while (st.length && st[0] < bucketTime(mono) - INTERVAL_KEEP_MS) st.shift();
          startTimes.set(session.channel, st);
        }
        return;
      }
      settle(mono, mediaSec);
      evaluateBoundaries(bucketTime(mono));
    },
    buffering() {
      if (!session) return;
      const mono = monoNow();
      settle(mono, undefined);
      session.state = 'buffering';
    },
    pause() {
      if (!session) return;
      const mono = monoNow();
      settle(mono, undefined);
      session.state = 'paused';
    },
    muted(on) {
      if (!session) return;
      settle(monoNow(), undefined);
      session.muted = !!on;
    },
    stop() { endSession(monoNow()); },
    // 사용자 조작(채널 선택·볼륨·일시정지 등). idle_long 판정 기준
    interaction() { lastInteraction = wallNow(); },
    // 동의 철회·권리 만료: 세션과 미전송 행을 모두 버린다.
    revoke() { session = null; rows.clear(); intervals.clear(); startTimes.clear(); boundaryOut.length = 0; },
    // 닫힌 분(현재 분 제외) 또는 전체(final) 행을 꺼낸다.
    drain({ final = false } = {}) {
      if (session && final) { settle(monoNow(), undefined); }
      evaluateBoundaries(session ? bucketTime(monoNow()) : wallNow(), { final });
      const current = minuteOf(wallNow());
      const out = [];
      for (const [k, r] of rows) {
        if (final || r.minute < current) { out.push(r); rows.delete(k); }
      }
      out.sort((a, b) => a.minute - b.minute || a.channel.localeCompare(b.channel));
      return out;
    },
    // 판정이 끝난 경계 카운터를 꺼낸다(drain 뒤에 호출)
    drainBoundaries() { return boundaryOut.splice(0); },
    pendingRows: () => rows.size,
    stats: () => ({ ...stats }),
    channel: () => (session ? session.channel : null)
  };
  return api;
}
