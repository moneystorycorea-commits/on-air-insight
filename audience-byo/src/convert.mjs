// L2 기존 이벤트 연동(BYO-events) 변환기: 고객이 이미 보내는 재생 이벤트 추출본 → 표준 분 집계 행 + 경계 근사 카운터 + 품질 보고.
// - 매핑 표(P8 §5)에 적힌 필드만 읽는다. 그 밖의 필드(user_pseudo_id 같은 장기 사용자 ID 포함)는 복사하지 않는다.
// - 세션 키는 변환 중 메모리에서 이벤트를 묶는 데만 쓰고 결과에 넣지 않는다.
// - heartbeat(재생 중 주기 이벤트)가 없으면 재생초는 start~stop 근사이고, stop이 없는 세션은 다음 이벤트 또는 세션 시간 제한까지
//   재생 중으로 본다(강제 종료 시 과대). 결과의 quality.caveats에 그대로 적는다.
import { evaluateBoundary } from '../../audience-sdk/src/boundary.mjs';

export const CANONICAL = ['attempt', 'start', 'heartbeat', 'stop', 'error'];

function pick(obj, path) {
  let cur = obj;
  for (const k of String(path).split('.')) {
    if (cur == null) return undefined;
    if (Array.isArray(cur)) { // GA4 event_params: [{key, value:{string_value|int_value}}]
      const hit = cur.find((p) => p && p.key === k);
      cur = hit ? (hit.value && (hit.value.string_value ?? hit.value.int_value ?? hit.value.double_value)) : undefined;
    } else cur = cur[k];
  }
  return cur;
}

function toMs(v, unit) {
  const n = typeof v === 'string' && !/^\d+$/.test(v) ? Date.parse(v) : Number(v);
  if (!Number.isFinite(n)) return NaN;
  return unit === 'us' ? Math.floor(n / 1000) : unit === 's' ? n * 1000 : n;
}

function spreadMinutes(rows, channel, from, to, field) {
  let t = from;
  while (t < to) {
    const next = Math.min(to, (Math.floor(t / 60_000) + 1) * 60_000);
    const minute = Math.floor(t / 60_000) * 60;
    const k = `${minute}|${channel}`;
    if (!rows.has(k)) rows.set(k, { minute, channel, played_ms: 0, muted_ms: 0, buffering_ms: 0, starts: 0, attempts: 0, qualified5: 0, stops: 0 });
    rows.get(k)[field] += next - t;
    t = next;
  }
}
function countMinute(rows, channel, at, field) {
  const minute = Math.floor(at / 60_000) * 60; const k = `${minute}|${channel}`;
  if (!rows.has(k)) rows.set(k, { minute, channel, played_ms: 0, muted_ms: 0, buffering_ms: 0, starts: 0, attempts: 0, qualified5: 0, stops: 0 });
  rows.get(k)[field] += 1;
}

export function convertEvents(events, mapping, { boundaries = [], sessionTimeoutMs = 30 * 60_000, heartbeatGraceMs = 90_000 } = {}) {
  const f = mapping.fields;
  if (!f || !f.ts || !f.event || !f.channel) throw new Error('mapping.fields.ts/event/channel required');
  const nameToCanon = new Map();
  for (const c of CANONICAL) for (const n of (mapping.events[c] || [])) nameToCanon.set(n, c);
  const quality = { events_total: 0, events_mapped: 0, unmapped: {}, missing_channel: 0, bad_ts: 0, sessions: 0, sessions_without_stop: 0, heartbeat_present: false, caveats: [] };
  const sessions = new Map();
  for (const ev of events) {
    quality.events_total += 1;
    const name = pick(ev, f.event);
    const canon = nameToCanon.get(name);
    if (!canon) { quality.unmapped[name] = (quality.unmapped[name] || 0) + 1; continue; }
    const channel = pick(ev, f.channel);
    if (typeof channel !== 'string' || !channel) { quality.missing_channel += 1; continue; }
    const at = toMs(pick(ev, f.ts), mapping.ts_unit || 'ms');
    if (!Number.isFinite(at)) { quality.bad_ts += 1; continue; }
    quality.events_mapped += 1;
    if (canon === 'heartbeat') quality.heartbeat_present = true;
    const sk = f.session ? String(pick(ev, f.session) ?? '') : '';
    const key = `${sk}|${channel}`; // 세션 키 없으면 채널 단위로만 묶임(근사 품질 낮음)
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key).push({ at, canon, channel });
  }
  const rows = new Map();
  const perChannel = new Map(); // channel -> [{ intervals, starts }] (세션 단위, 결과에는 카운터만)
  for (const evs of sessions.values()) {
    quality.sessions += 1;
    evs.sort((a, b) => a.at - b.at);
    const channel = evs[0].channel;
    const intervals = []; const starts = [];
    let playingFrom = null; let lastBeat = null; let sawStop = false;
    const close = (end, why) => {
      if (playingFrom !== null && end > playingFrom) { intervals.push([playingFrom, end]); spreadMinutes(rows, channel, playingFrom, end, 'played_ms'); }
      if (playingFrom !== null) countMinute(rows, channel, end, 'stops');
      playingFrom = null; lastBeat = null;
      if (why === 'stop') sawStop = true;
    };
    for (let i = 0; i < evs.length; i += 1) {
      const e = evs[i];
      if (playingFrom !== null && lastBeat !== null && e.at - lastBeat > heartbeatGraceMs) close(lastBeat + Math.min(heartbeatGraceMs, 60_000), 'gap');
      if (e.canon === 'attempt') { if (playingFrom !== null) close(e.at, 'restart'); countMinute(rows, channel, e.at, 'attempts'); }
      else if (e.canon === 'start') { if (playingFrom === null) { playingFrom = e.at; lastBeat = quality.heartbeat_present ? e.at : null; starts.push(e.at); countMinute(rows, channel, e.at, 'starts'); } }
      else if (e.canon === 'heartbeat') { if (playingFrom !== null) lastBeat = e.at; }
      else if (e.canon === 'stop' || e.canon === 'error') close(e.at, 'stop');
    }
    if (playingFrom !== null) {
      // stop 없이 끝난 세션: heartbeat가 있으면 마지막 heartbeat까지, 없으면 시간 제한까지(과대 가능)
      const end = lastBeat !== null ? lastBeat : playingFrom + sessionTimeoutMs;
      close(end, 'open');
    }
    if (!sawStop) quality.sessions_without_stop += 1;
    if (!perChannel.has(channel)) perChannel.set(channel, []);
    perChannel.get(channel).push({ intervals, starts });
  }
  const boundaryOut = [];
  for (const b of boundaries) {
    const counts = { boundary_id: b.boundary_id, channel: b.channel, pre: 0, retained5: 0, joined5: 0, truncated: 0, method: 'event_approx' };
    for (const s of perChannel.get(b.channel) || []) {
      const r = evaluateBoundary(s.intervals, s.starts, b);
      if (!r) { counts.method = 'not_computed_delay_unknown'; break; }
      counts.pre += r.pre; counts.retained5 += r.retained5; counts.joined5 += r.joined5;
    }
    boundaryOut.push(counts);
  }
  if (!quality.heartbeat_present) quality.caveats.push('heartbeat 없음: 재생초는 start~stop 근사, stop 없는 세션은 과대 유지 가능');
  if (!(mapping.events.attempt || []).length) quality.caveats.push('attempt 매핑 없음: 시작 성공률 산출 불가');
  if (quality.sessions_without_stop) quality.caveats.push(`stop 없는 세션 ${quality.sessions_without_stop}개`);
  const out = [...rows.values()].sort((a, b) => a.minute - b.minute || a.channel.localeCompare(b.channel));
  return { rows: out, boundaries: boundaryOut, quality };
}
