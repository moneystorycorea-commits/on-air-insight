// Audience collector Worker (G1: 가상 데이터 전용, 운영 배포 금지)
//   POST /v3/collect                 SDK 배치 수신
//   GET  /api/v3/reports/{name}      On-Air Insight 고정 리포트(JWT 필요, insight.mjs)
//   scheduled                        영수증 정리 + 15분 merge
// 모든 스위치 기본 OFF. DEMO_MODE가 아니면 수집·리포트 모두 거부한다.
import { readConfig, shardIndex, shardDb, reportDb } from './config.mjs';
import { validateBatch, MAX_BODY_BYTES, LATE_WINDOW_MS, hmacHex, timingSafeEqualHex } from './validate.mjs';
import { ingestBatch, countOutcome } from './ingest.mjs';
import { purgeAll } from './lifecycle.mjs';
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
  const v = validateBatch(body, { cfg, now });
  if (!v.ok) { await countOutcome(reportDbh, `rejected:${v.reason}`, now); return json(v.status, { error: v.reason }); }
  const origin = request.headers.get('Origin');
  // Origin은 필요조건일 뿐 인증이 아니다. 서버 연동 source는 HMAC 서명을 요구한다.
  if (v.source.origins && v.source.origins.length && origin && !v.source.origins.includes(origin)) { await countOutcome(reportDbh, 'rejected:origin', now); return json(403, { error: 'origin' }); }
  if (v.source.hmac_secret_env) {
    const secret = env[v.source.hmac_secret_env];
    const sig = request.headers.get('X-Audience-Signature') || '';
    if (!secret || !timingSafeEqualHex(await hmacHex(secret, text), sig)) { await countOutcome(reportDbh, 'rejected:signature', now); return json(401, { error: 'signature' }); }
  } else if (!origin) {
    await countOutcome(reportDbh, 'rejected:origin', now); return json(403, { error: 'origin' });
  }
  const db = shardDb(env, shardIndex(body.source_id, body.batch_id, cfg.shards));
  if (!db) return json(503, { error: 'shard_unavailable' });
  const r = await ingestBatch(db, body, { now, receiptKey: env.AUDIENCE_RECEIPT_KEY || '' });
  await countOutcome(reportDbh, r.outcome, now);
  return json(r.status, { status: r.outcome }, corsFor(origin, v.source));
}

export async function handleReport(request, env, nowSec = Math.floor(Date.now() / 1000)) {
  const cfg = readConfig(env);
  if (!cfg.demo && !cfg.portal) return json(503, { error: 'portal_disabled' });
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

// 토큰의 tenant 범위만 연다. 채널은 (1) tenant에 속하고 (2) 권리 레지스터에서 dashboard가 ALLOWED이며 (3) 즉시 차단 목록에 없어야 한다.
// 테넌트 간 합산 범위는 만들지 않는다(관리자도 토큰을 바꿔 한 테넌트씩 본다).
export function tenantScope(cfg, claims, requested) {
  const tenant = (cfg.tenants || {})[claims.tenant];
  if (!tenant) return null;
  const sources = (tenant.sources || []).filter((s) => cfg.sources[s]);
  const allowed = (tenant.channels || []).filter((ch) => !cfg.blocked.has(ch) && sources.some((s) => ((cfg.sources[s].channels || {})[ch] || {}).dashboard === true));
  const channels = requested ? (allowed.includes(requested) ? [requested] : []) : allowed;
  return channels.length ? { sources, channels } : null;
}

export async function runScheduled(env, now = Date.now()) {
  const cfg = readConfig(env);
  const shards = Array.from({ length: cfg.shards }, (_, i) => shardDb(env, i)).filter(Boolean);
  // 1) late window 전체를 다시 합산(절대값 upsert라 재실행 안전) 2) 보관 기간이 지난 행 파기
  const to = Math.ceil(now / 1000 / 900) * 900;
  const from = Math.floor((now - LATE_WINDOW_MS) / 1000 / 900) * 900;
  const merged = await mergeWindow({ shards, report: reportDb(env), from, to, now, lateWindowSec: LATE_WINDOW_MS / 1000 });
  const purged = [];
  for (const db of new Set([...shards, reportDb(env)])) purged.push(await purgeAll(db, now));
  return { ...merged, purged };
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
