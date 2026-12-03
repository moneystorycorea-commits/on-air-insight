// 로컬 데모 서버: On-Air Insight 합성 시나리오로 데모 PWA와 리포트 API를 localhost에서만 띄운다.
//   node scripts/serve-audience-demo.mjs [--port 8790]   →  http://localhost:8790/
// 외부 네트워크·Cloudflare를 쓰지 않는다. 데모 토큰 발급(/demo-token)은 이 로컬 서버에만 있다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarioEnv } from '../audience-collector/tests/scenario-env.mjs';
import { handleReport } from '../audience-collector/worker/index.mjs';
import { signDemoJwt } from '../audience-collector/worker/auth.mjs';
import { SECRET } from '../audience-collector/tests/helpers.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'analytics-pwa');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 8790;
const ORIGIN = `http://localhost:${port}`;
const TENANTS = ['onair_a', 'onair_b'];

// On-Air Insight 합성 시나리오(scripts/generate-onair-scenario.mjs)를 리포트 DB에 실은 환경. 수집은 꺼 둔다.
export async function createDemo() {
  return scenarioEnv();
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json' };

export function createServer(env) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, ORIGIN);
    if (url.pathname === '/demo-token') {
      // 고객 역할은 테넌트 A로 고정. 관리자만 테넌트를 고를 수 있다(테넌트 간 합산 토큰은 없음).
      const role = url.searchParams.get('role') === 'admin' ? 'admin' : 'customer';
      const asked = url.searchParams.get('tenant');
      const tenant = role === 'admin' && TENANTS.includes(asked) ? asked : 'onair_a';
      const exp = Math.floor(Date.now() / 1000) + 900;
      const t = await signDemoJwt({ iss: 'demo-issuer', aud: 'audience-demo', role, tenant, exp }, SECRET);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ t, exp }));
    }
    if (url.pathname.startsWith('/api/v3/reports/')) {
      const r = await handleReport(new Request(url, { headers: { Authorization: req.headers.authorization || '' } }), env);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(await r.text());
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(ROOT, path.normalize(rel));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not Found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' });
    fs.createReadStream(file).pipe(res);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = await createDemo();
  createServer(env).listen(port, '127.0.0.1', () => console.log(`DEMO: ${ORIGIN}/  (가상 데이터, 로컬 전용)`));
}
