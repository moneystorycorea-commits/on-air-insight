// v3 배치 검증. 허용한 키·값만 받고, 하나라도 어긋나면 배치 전체를 거부한다(부분 수용 없음).
import { isDemoId } from './config.mjs';

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_ROWS = 32;
export const LATE_WINDOW_MS = 23 * 3600_000;   // 영수증 보관 24h(lifecycle.mjs)보다 짧아야 한다(재전송 중복 방지 불변식)
// merge 창을 지난 merge 시각 기준으로 넓힐 때 거슬러 가는 최대 폭(index.mjs runScheduled). late window와 합쳐
// shard 분 집계 보관(48시간, lifecycle.mjs)보다 짧아야 한다. Worker 모듈(index.mjs)은 핸들러 외 export를 둘 수 없어 여기 둔다.
export const MERGE_CATCHUP_MS = 24 * 3600_000;
export const FUTURE_SKEW_MS = 120_000;
export const MAX_MINUTE_MS = 60_000;
export const MINUTE_SUM_TOLERANCE_MS = 500;
export const MAX_COUNTER = 20;

const TOP_KEYS = ['v', 'source_id', 'batch_id', 'platform', 'rows'];
const TOP_OPTIONAL = ['client', 'boundaries'];
const ROW_KEYS = ['minute', 'channel', 'played_ms', 'muted_ms', 'buffering_ms', 'starts', 'attempts', 'qualified5', 'stops'];
const ROW_OPTIONAL = ['idle_long_ms', 'fs_hist'];
const BOUNDARY_KEYS = ['boundary_id', 'channel', 'pre', 'retained5', 'joined5', 'truncated'];
export const CLIENTS = ['chrome', 'safari', 'firefox', 'samsung', 'app', 'other'];
export const MAX_BOUNDARIES = 16;
const BOUNDARY_ID = /^[a-z0-9_]{1,40}:[0-9T:-]{10,20}$/;
const PLATFORMS = ['web', 'pwa', 'android', 'ios'];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isInt = (x) => Number.isSafeInteger(x) && x >= 0;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sameKeys = (o, keys, optional = []) => !!o && typeof o === 'object' && !Array.isArray(o)
  && keys.every((k) => has(o, k)) && Object.keys(o).every((k) => keys.includes(k) || optional.includes(k));
const bit = (x) => x === 0 || x === 1;

function channelRights(src, channel, atMs, platform, cfg) {
  const { blocked, purged } = cfg;
  if (!isDemoId(channel)) return 'demo_only';
  if (purged && purged.has(channel)) return 'channel_purged';
  // 09 §5.2 ③ 채널 단위 즉시 차단(권리자 항의·철회): 레지스터 재생성·배포를 기다리지 않고 환경 변수 하나로 끊는다
  if (blocked && blocked.has(channel)) return 'channel_blocked';
  const ch = (src.channels || {})[channel];
  if (!ch) return 'channel_not_allowed';
  // 권리 레지스터에서 만든 설정(rights/register.mjs). 수집 권한이 명시적으로 true가 아니거나 만료면 fail closed
  if (ch.collection !== true) return 'rights_denied';
  if (Array.isArray(ch.platforms) && ch.platforms.length && !ch.platforms.includes(platform)) return 'platform_not_allowed';
  const until = Date.parse(ch.rights_until || '');
  if (!Number.isFinite(until) || atMs >= until) return 'rights_expired';
  return null;
}
// 측정 시각과 수신 시각 둘 다에서 권리가 유효해야 한다: 만료 뒤에 늦게 도착한 과거 데이터도 받지 않는다.
const rightsAt = (src, channel, atMs, now, platform, cfg) => channelRights(src, channel, atMs, platform, cfg) || channelRights(src, channel, now, platform, cfg);

// boundary_id = `${channel}:${YYYY-MM-DDTHH:MM}` (편성표 KST 시각). 판정 창(τ+5분)이 지나야 확정되고, late window 밖은 거부.
export function boundaryTime(id) {
  const m = /^[a-z0-9_]{1,40}:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/.exec(id);
  if (!m) return NaN;
  return Date.parse(`${m[1]}:00+09:00`);
}
export const BOUNDARY_CHECK_MS = 300_000;

export function validateBatch(body, { cfg, now }) {
  const fail = (reason, status = 400) => ({ ok: false, status, reason });
  if (!sameKeys(body, TOP_KEYS, TOP_OPTIONAL)) return fail('bad_shape');
  if (has(body, 'client') && !CLIENTS.includes(body.client)) return fail('bad_client');
  if (body.v !== 3) return fail('bad_version');
  if (!cfg.sources || !Object.prototype.hasOwnProperty.call(cfg.sources, body.source_id)) return fail('unknown_source', 403);
  if (cfg.demo !== true || !isDemoId(body.source_id)) return fail('demo_only', 403);
  const src = cfg.sources[body.source_id];
  if (typeof body.batch_id !== 'string' || !UUID_V4.test(body.batch_id)) return fail('bad_batch_id');
  if (!PLATFORMS.includes(body.platform) || !(src.platforms || []).includes(body.platform)) return fail('bad_platform');
  const bs = has(body, 'boundaries') ? body.boundaries : [];
  if (!Array.isArray(bs) || bs.length > MAX_BOUNDARIES || (has(body, 'boundaries') && bs.length === 0)) return fail('bad_boundaries');
  if (!Array.isArray(body.rows) || body.rows.length > MAX_ROWS || (body.rows.length === 0 && bs.length === 0)) return fail('bad_rows');
  const seenB = new Set();
  for (const b of bs) {
    if (!sameKeys(b, BOUNDARY_KEYS)) return fail('bad_boundary_shape');
    if (typeof b.boundary_id !== 'string' || !BOUNDARY_ID.test(b.boundary_id) || !b.boundary_id.startsWith(`${b.channel}:`)) return fail('bad_boundary_id');
    if (![b.pre, b.retained5, b.joined5, b.truncated].every(bit)) return fail('bad_boundary_value');
    if (b.retained5 > b.pre || b.pre + b.joined5 + b.truncated !== 1) return fail('bad_boundary_value');
    if (seenB.has(b.boundary_id)) return fail('dup_boundary');
    seenB.add(b.boundary_id);
    const tau = boundaryTime(b.boundary_id);
    if (!Number.isFinite(tau)) return fail('bad_boundary_id');
    if (tau < now - LATE_WINDOW_MS) return fail('stale', 422);
    // 확정 결과(pre·joined5)는 판정 시각 τ+5분 뒤에만, 판정 전 종료(truncated)는 τ 뒤에만 올 수 있다
    if (tau + (b.truncated ? 0 : BOUNDARY_CHECK_MS) > now + FUTURE_SKEW_MS) return fail('future', 422);
    const why = rightsAt(src, b.channel, tau, now, body.platform, cfg);
    if (why) return fail(why, 403);
  }
  const seen = new Set();
  const perMinute = new Map();
  for (const r of body.rows) {
    if (!sameKeys(r, ROW_KEYS, ROW_OPTIONAL)) return fail('bad_row_shape');
    if (!ROW_KEYS.filter((k) => k !== 'channel').every((k) => isInt(r[k]))) return fail('bad_row_value');
    if (has(r, 'idle_long_ms') && (!isInt(r.idle_long_ms) || r.idle_long_ms > r.played_ms)) return fail('bad_row_value');
    if (has(r, 'fs_hist') && (!Array.isArray(r.fs_hist) || r.fs_hist.length !== 8 || !r.fs_hist.every(isInt) || r.fs_hist.reduce((a, x) => a + x, 0) > r.starts)) return fail('bad_row_value');
    if (r.minute % 60 !== 0) return fail('bad_minute');
    const ms = r.minute * 1000;
    if (ms < now - LATE_WINDOW_MS) return fail('stale', 422);
    if (ms > now + FUTURE_SKEW_MS) return fail('future', 422);
    const why = rightsAt(src, r.channel, ms, now, body.platform, cfg);
    if (why) return fail(why, 403);
    if (r.played_ms > MAX_MINUTE_MS || r.buffering_ms > MAX_MINUTE_MS) return fail('over_minute');
    if (r.muted_ms > r.played_ms) return fail('muted_gt_played');
    if (r.played_ms + r.buffering_ms > MAX_MINUTE_MS + MINUTE_SUM_TOLERANCE_MS) return fail('over_minute');
    if ([r.starts, r.attempts, r.qualified5, r.stops].some((x) => x > MAX_COUNTER)) return fail('counter_limit');
    const key = `${r.minute}|${r.channel}`;
    if (seen.has(key)) return fail('dup_row');
    seen.add(key);
    // 플레이어 하나는 한 분에 60초 이상 재생할 수 없다(채널 합산)
    const sum = (perMinute.get(r.minute) || 0) + r.played_ms;
    if (sum > MAX_MINUTE_MS + MINUTE_SUM_TOLERANCE_MS) return fail('over_minute');
    perMinute.set(r.minute, sum);
  }
  return { ok: true, source: src };
}

// 재전송 비교용 정규화(키 순서 고정)
export function canonical(body) {
  return JSON.stringify({
    v: body.v, source_id: body.source_id, batch_id: body.batch_id, platform: body.platform,
    client: body.client || null,
    rows: body.rows.map((r) => [...ROW_KEYS.map((k) => r[k]), r.idle_long_ms || 0, r.fs_hist || null]),
    boundaries: (body.boundaries || []).map((b) => BOUNDARY_KEYS.map((k) => b[k]))
  });
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
