// On-Air Insight 합성 시나리오를 실은 테스트·데모 환경(2 테넌트, 리포트 DB 1개, 테넌트 범위는 source·channel로 분리)
import { createD1 } from './d1-shim.mjs';
import { MIGRATIONS, SECRET } from './helpers.mjs';
import { loadScenario, generateScenario } from '../../scripts/generate-onair-scenario.mjs';
import { signDemoJwt } from '../worker/auth.mjs';

export const AS_OF = '2026-12-01';
export const AS_OF_SEC = Date.parse('2026-12-02T09:00:00+09:00') / 1000;
const ch = (o = {}) => ({ collection: true, dashboard: true, platforms: [], rights_until: '2027-12-31', ...o });

export async function scenarioEnv(over = {}) {
  const db = createD1(MIGRATIONS);
  await loadScenario(db, generateScenario());
  return {
    DEMO_MODE: 'true', AUDIENCE_PARTNER_PORTAL_ENABLED: 'true', AUDIENCE_COLLECTION_ENABLED: 'false', AUDIENCE_DEMO_AS_OF: AS_OF,
    AUDIENCE_JWT_SECRET: SECRET, AUDIENCE_JWT_ISS: 'demo-issuer', AUDIENCE_JWT_AUD: 'audience-demo',
    AUDIENCE_SOURCES: JSON.stringify({
      demo_onair_a: { platforms: ['web', 'android', 'car'], origins: [], channels: { demo_fm: ch() } },
      demo_onair_b: { platforms: ['web'], origins: [], channels: { demo_fm_b: ch() } }
    }),
    AUDIENCE_TENANTS: JSON.stringify({
      onair_a: { label: '데모 방송 A (가상)', sources: ['demo_onair_a'], channels: ['demo_fm'] },
      onair_b: { label: '데모 방송 B (가상)', sources: ['demo_onair_b'], channels: ['demo_fm_b'] }
    }),
    AUDIENCE_REPORT_DB: db, AUDIENCE_DB_0: db,
    ...over
  };
}
export function scenarioToken(claims = {}) {
  return signDemoJwt({ iss: 'demo-issuer', aud: 'audience-demo', tenant: 'onair_a', role: 'customer', exp: AS_OF_SEC + 3600, ...claims }, SECRET);
}
