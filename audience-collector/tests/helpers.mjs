import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createD1 } from './d1-shim.mjs';
import { signDemoJwt } from '../worker/auth.mjs';

export const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
export const SECRET = 'demo-secret-demo-secret-demo-secret-0123';
export const NOW = Date.UTC(2026, 11, 1, 3, 0, 0);
export const ORIGIN = 'http://localhost:8790';

export function makeEnv(over = {}) {
  const shards = Number(over.AUDIENCE_SHARDS || 1);
  const env = {
    DEMO_MODE: 'true', AUDIENCE_COLLECTION_ENABLED: 'true', AUDIENCE_PARTNER_PORTAL_ENABLED: 'false',
    AUDIENCE_SHARDS: String(shards), AUDIENCE_JWT_SECRET: SECRET, AUDIENCE_JWT_ISS: 'demo-issuer', AUDIENCE_JWT_AUD: 'audience-demo',
    AUDIENCE_MIN_CELL_STARTS: '5',
    AUDIENCE_SOURCES: JSON.stringify({
      demo_partner: { platforms: ['web', 'pwa'], origins: [ORIGIN], channels: { demo_a: { collection: true, dashboard: true, rights_until: '2027-12-31' }, demo_b: { collection: true, dashboard: true, rights_until: '2027-12-31' }, demo_c: { collection: true, dashboard: true, rights_until: '2027-12-31' }, demo_d: { collection: true, dashboard: true, rights_until: '2026-11-30' } } },
      demo_server: { platforms: ['android'], hmac_secret_env: 'DEMO_SERVER_HMAC', channels: { demo_a: { collection: true, dashboard: true, rights_until: '2027-12-31' } } }
    }),
    AUDIENCE_TENANTS: JSON.stringify({
      demo_broadcaster: { sources: ['demo_partner'], channels: ['demo_a', 'demo_b'] },
      demo_admin: { sources: ['demo_partner', 'demo_server'], channels: ['demo_a', 'demo_b', 'demo_c', 'demo_d'] }
    }),
    DEMO_SERVER_HMAC: 'server-hmac-secret',
    AUDIENCE_RECEIPT_KEY: 'receipt-key-receipt-key-receipt-key-0001',
    ...over
  };
  for (let i = 0; i < shards; i += 1) env[`AUDIENCE_DB_${i}`] = createD1(MIGRATIONS);
  if (shards > 1) env.AUDIENCE_REPORT_DB = createD1(MIGRATIONS);
  return env;
}

let seq = 0;
export function uuid() { seq += 1; return `${'0'.repeat(8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`; }

export function row(minuteMs, channel, o = {}) {
  return { minute: Math.floor(minuteMs / 60000) * 60, channel, played_ms: 30000, muted_ms: 0, buffering_ms: 1000, starts: 1, attempts: 1, qualified5: 0, stops: 0, ...o };
}
export function batch(rows, o = {}) {
  return { v: 3, source_id: 'demo_partner', batch_id: uuid(), platform: 'pwa', rows, ...o };
}
export function post(body, { origin = ORIGIN, headers = {} } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request('http://collector.local/v3/collect', { method: 'POST', body: text, headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...headers } });
}
export async function token(claims = {}) {
  return signDemoJwt({ iss: 'demo-issuer', aud: 'audience-demo', tenant: 'demo_broadcaster', role: 'customer', exp: Math.floor(NOW / 1000) + 3600, ...claims }, SECRET);
}
export function get(pathq, tok) {
  return new Request(`http://collector.local${pathq}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
}
