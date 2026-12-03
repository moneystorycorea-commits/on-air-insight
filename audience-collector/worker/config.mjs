// 환경 설정 해석. 모든 스위치는 기본 꺼짐이며, 설정을 읽지 못하면 fail closed.
export const on = (v) => String(v ?? '').trim().toLowerCase() === 'true';

export function readConfig(env) {
  const parse = (k) => { try { return JSON.parse(env[k] || '{}'); } catch (e) { return null; } };
  const sources = parse('AUDIENCE_SOURCES');
  const tenants = parse('AUDIENCE_TENANTS');
  return {
    demo: on(env.DEMO_MODE),
    collection: on(env.AUDIENCE_COLLECTION_ENABLED),
    portal: on(env.AUDIENCE_PARTNER_PORTAL_ENABLED),
    exportEnabled: on(env.AUDIENCE_EXPORT_ENABLED),
    commercial: on(env.AUDIENCE_COMMERCIAL_ENABLED),
    campaign: on(env.AUDIENCE_CAMPAIGN_ENABLED),
    sources: sources && typeof sources === 'object' ? sources : null,
    tenants: tenants && typeof tenants === 'object' ? tenants : null,
    shards: Math.max(1, Math.min(16, Number(env.AUDIENCE_SHARDS) || 1)),
    jwt: { secret: env.AUDIENCE_JWT_SECRET || '', iss: env.AUDIENCE_JWT_ISS || '', aud: env.AUDIENCE_JWT_AUD || '' },
    // 채널 즉시 차단 목록(쉼표 구분). 수집과 리포트 모두에서 해당 채널을 제외한다.
    blocked: new Set(String(env.AUDIENCE_BLOCKED_CHANNELS || '').split(',').map((x) => x.trim()).filter(Boolean)),
    demoAsOf: on(env.DEMO_MODE) && /^\d{4}-\d{2}-\d{2}$/.test(env.AUDIENCE_DEMO_AS_OF || '') ? env.AUDIENCE_DEMO_AS_OF : null,
    minCell: Math.max(1, Number(env.AUDIENCE_MIN_CELL_STARTS) || 5)
  };
}

// 이 단계(G1)에서는 가상 데이터만 받는다: DEMO_MODE가 아니거나 id가 demo_로 시작하지 않으면 거부한다.
export const isDemoId = (s) => typeof s === 'string' && /^demo_[a-z0-9_]{1,40}$/.test(s);

export function shardIndex(sourceId, batchId, n) {
  let h = 0x811c9dc5;
  const s = `${sourceId}:${batchId}`;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % n;
}
export function shardDb(env, i) { return env[`AUDIENCE_DB_${i}`]; }
export function reportDb(env) { return env.AUDIENCE_REPORT_DB || env.AUDIENCE_DB_0; }
