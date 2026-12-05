// Audience collector Worker (G1: 가상 데이터 전용, 운영 배포 금지)
//   POST /v3/collect                 SDK 배치 수신
//   GET  /api/v3/reports/{name}      On-Air Insight 고정 리포트(JWT 필요, insight.mjs)
//   scheduled                        영수증 정리 + 15분 merge
// 모든 스위치 기본 OFF. DEMO_MODE가 아니면 수집·리포트 모두 거부한다.
import { readConfig, shardIndex, shardDb, reportDb, shardSpan } from './config.mjs';
import { validateBatch, MAX_BODY_BYTES, LATE_WINDOW_MS, hmacHex, timingSafeEqualHex } from './validate.mjs';
import { ingestBatch, countOutcome, UNATTRIBUTED } from './ingest.mjs';
import { purgeAll, purgeChannels } from './lifecycle.mjs';
import { mergeWindow } from './merge.mjs';
import { buildInsight, kstDate } from './insight.mjs';
import { verifyJwt } from './auth.mjs';

const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra } });

function corsFor(origin, src) {
  if (!origin || !src || !(src.origins || []).includes(origin)) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' };
}

async function readBody(request) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY_BYTES) return null;
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.length > MAX_BODY_BYTES) return null;
  return new TextDecoder().decode(buf);
}

export async function handleCollect(request, env, now = Date.now()) {
  const cfg = readConfig(env);
  if (!cfg.collection || !cfg.demo || !cfg.sources) return json(503, { error: 'collection_disabled' });
  const text = await readBody(request);
  const reportDbh = reportDb(env);
  if (text === null) { await countOutcome(reportDbh, 'too_large', now); return json(413, { error: 'too_large' }); }
  let body;
  try { body = JSON.parse(text); } catch (e) { await countOutcome(reportDbh, 'bad_json', now); return json(400, { error: 'bad_json' }); }
  // 등록된 source일 때만 그 source로 센다(고객별 품질 통계 격리). 그 밖은 관리자 전용 '_unattributed'
  const sid = body && typeof body === 'object' && typeof body.source_id === 'string' && Object.prototype.hasOwnProperty.call(cfg.sources, body.source_id) ? body.source_id : UNATTRIBUTED;
  const v = validateBatch(body, { cfg, now });
  if (!v.ok) { await countOutcome(reportDbh, `rejected:${v.reason}`, now, sid); return json(v.status, { error: v.reason }); }
  const origin = request.headers.get('Origin');
  // Origin은 필요조건일 뿐 인증이 아니다. 서버 연동 source는 HMAC 서명을 요구한다.
  if (v.source.origins && v.source.origins.length && origin && !v.source.origins.includes(origin)) { await countOutcome(reportDbh, 'rejected:origin', now, sid); return json(403, { error: 'origin' }); }
  if (v.source.hmac_secret_env) {
    const secret = env[v.source.hmac_secret_env];
    const sig = request.headers.get('X-Audience-Signature') || '';
    if (!secret || !timingSafeEqualHex(await hmacHex(secret, text), sig)) { await countOutcome(reportDbh, 'rejected:signature', now, sid); return json(401, { error: 'signature' }); }
  } else if (!origin) {
    await countOutcome(reportDbh, 'rejected:origin', now, sid); return json(403, { error: 'origin' });
  }
  const db = shardDb(env, shardIndex(body.source_id, body.batch_id, cfg.shards));
  if (!db) return json(503, { error: 'shard_unavailable' });
  const prevDbs = [];
  if (cfg.prevShards) {
    const p = shardDb(env, shardIndex(body.source_id, body.batch_id, cfg.prevShards));
    if (!p) return json(503, { error: 'shard_unavailable' }); // 전환 중 이전 shard를 못 보면 중복을 놓칠 수 있으므로 받지 않는다
    prevDbs.push(p);
  }
  const r = await ingestBatch(db, body, { now, receiptKey: cfg.receiptKeys[0] || '', prevKeys: cfg.receiptKeys.slice(1), prevDbs });
  await countOutcome(reportDbh, r.outcome, now, sid);
  return json(r.status, { status: r.outcome }, corsFor(origin, v.source));
}

export async function handleReport(request, env, nowSec = Math.floor(Date.now() / 1000)) {
  const cfg = readConfig(env);
  // 합성 데이터 단계: DEMO_MODE와 포털 스위치가 둘 다 켜져야 한다(어느 하나만으로는 열리지 않음)
  if (!(cfg.demo && cfg.portal)) return json(503, { error: 'portal_disabled' });
  if (!cfg.tenants || !cfg.sources) return json(503, { error: 'config' });
  const auth = request.headers.get('Authorization') || '';
  const claims = await verifyJwt(auth.startsWith('Bearer ') ? auth.slice(7) : '', cfg.jwt, nowSec);
  if (!claims) return json(401, { error: 'unauthorized' });
  const url = new URL(request.url);
  const name = url.pathname.slice('/api/v3/reports/'.length);
  const scope = tenantScope(cfg, claims, url.searchParams.get('channel'));
  if (!scope) return json(403, { error: 'channel_not_allowed' });
  const asOf = cfg.demoAsOf || kstDate(nowSec - 86400);
  const r = await buildInsight(name, { db: reportDb(env), scope, cfg, role: claims.role, q: url.searchParams, asOf, tenantLabel: cfg.tenants[claims.tenant].label || claims.tenant });
  return json(r.status, r.body);
}

// 토큰의 tenant 범위만 연다. 범위의 단위는 (source, channel) 조합이다: tenant에 속한 source가 그 channel에 대해
// 권리 레지스터상 dashboard ALLOWED여야 하고, 즉시 차단·파기 목록에 없어야 한다. 다른 source의 같은 channel 데이터는 열리지 않는다.
// 테넌트 간 합산 범위는 만들지 않는다(관리자도 토큰을 바꿔 한 테넌트씩 본다).
export function tenantScope(cfg, claims, requested) {
  const tenant = (cfg.tenants || {})[claims.tenant];
  if (!tenant) return null;
  const pairs = [];
  for (const s of tenant.sources || []) {
    const src = cfg.sources[s];
    if (!src) continue;
    for (const ch of tenant.channels || []) {
      if (requested && ch !== requested) continue;
      if (cfg.blocked.has(ch) || cfg.purged.has(ch)) continue;
      if (((src.channels || {})[ch] || {}).dashboard === true) pairs.push(`${s}|${ch}`);
    }
  }
  if (!pairs.length) return null;
  return { pairs, sources: [...new Set(pairs.map((p) => p.split('|')[0]))], channels: [...new Set(pairs.map((p) => p.split('|')[1]))] };
}

// shard 점검: 설정된 shard가 모두 바인딩되어 있고 응답해야 merge한다. 하나라도 빠지면 이번 회차는 건너뛰고
// 리포트는 마지막 완전한 merge 상태를 유지한다(부분 집계를 공개하지 않음). 결과는 merge_health에 남긴다.
export async function checkShards(env, cfg) {
  const n = shardSpan(cfg);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const db = shardDb(env, i);
    if (!db) { out.push({ i, ok: false, why: 'missing' }); continue; }
    try { await db.prepare('SELECT COUNT(*) n FROM minute_rollup WHERE minute < 0').first(); out.push({ i, ok: true, db }); } catch (e) { out.push({ i, ok: false, why: 'error' }); }
  }
  return { expected: n, healthy: out.filter((x) => x.ok).length, shards: out.filter((x) => x.ok).map((x) => x.db), failed: out.filter((x) => !x.ok).map((x) => `${x.i}:${x.why}`) };
}

// merge 창을 지난 merge 시각 기준으로 넓힐 때 거슬러 가는 최대 폭. late window(23시간)와 합쳐 47시간으로,
// shard 분 집계 보관(48시간, lifecycle.mjs)보다 짧아야 한다.
export const MERGE_CATCHUP_MS = 24 * 3600_000;

export async function runScheduled(env, now = Date.now()) {
  const cfg = readConfig(env);
  const report = reportDb(env);
  const health = await checkShards(env, cfg);
  const ok = health.healthy === health.expected;
  let merged = { skipped: true };
  let detail = ok ? '' : `shard ${health.failed.join(',')}`;
  if (ok) {
    // late window 전체를 다시 합산(절대값 upsert라 재실행 안전).
    // 창 시작은 "지난 merge 시각 − late window"다. 지난 merge 뒤에 수락된 행의 분은 모두 그 시각 이후이므로,
    // cron이 늦거나 건너뛰어도 수락된 행이 창 밖으로 밀려 리포트에서 빠지지 않는다(OAI-004 E-3a).
    // merge 기록이 없거나 너무 오래됐으면 MERGE_CATCHUP_MS까지만 거슬러 간다(분 집계 보관 48시간 안).
    const to = Math.ceil(now / 1000 / 900) * 900;
    const st = await report.prepare("SELECT last_run_at FROM merge_state WHERE name = 'rollup'").first();
    const since = Math.max(now - MERGE_CATCHUP_MS, st ? Math.min(now, st.last_run_at) : now - MERGE_CATCHUP_MS);
    const from = Math.floor((since - LATE_WINDOW_MS) / 1000 / 900) * 900;
    try { merged = await mergeWindow({ shards: health.shards, report, from, to, now, lateWindowSec: LATE_WINDOW_MS / 1000 }); } catch (e) { detail = 'merge_error'; merged = { skipped: true }; }
  }
  await report.prepare(`INSERT INTO merge_health (name, ok, checked_at, expected, healthy, detail) VALUES ('rollup', ?1, ?2, ?3, ?4, ?5)
    ON CONFLICT (name) DO UPDATE SET ok = excluded.ok, checked_at = excluded.checked_at, expected = excluded.expected, healthy = excluded.healthy, detail = excluded.detail`)
    .bind(ok && !merged.skipped ? 1 : 0, now, health.expected, health.healthy, detail).run();
  // 보관 기간 파기 + 파기 대상 채널 재파기(복원 뒤에도 매 회차 다시 지움)
  const purged = [];
  for (const db of new Set([...health.shards, report])) {
    purged.push(await purgeAll(db, now));
    if (cfg.purged.size) purged.push(await purgeChannels(db, [...cfg.purged]));
  }
  return { ...merged, health: { ok: ok && !merged.skipped, expected: health.expected, healthy: health.healthy, detail }, purged };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/v3/collect') {
        if (request.method === 'OPTIONS') {
          const cfg = readConfig(env);
          const origin = request.headers.get('Origin');
          const ok = cfg.sources && Object.values(cfg.sources).some((s) => (s.origins || []).includes(origin));
          return new Response(null, { status: ok ? 204 : 403, headers: ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', 'Vary': 'Origin' } : {} });
        }
        if (request.method !== 'POST') return json(405, { error: 'method' }, { Allow: 'POST' });
        return await handleCollect(request, env);
      }
      if (url.pathname.startsWith('/api/v3/reports/')) {
        if (request.method !== 'GET') return json(405, { error: 'method' }, { Allow: 'GET' });
        return await handleReport(request, env);
      }
      return json(404, { error: 'not_found' });
    } catch (e) {
      return json(500, { error: 'server' });
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  }
};
