// 실제 workerd + 로컬 D1(Miniflare)에서 수집기의 중복 방지·원자성을 확인한다. 네트워크·Cloudflare 계정 불필요.
//   npm i --no-save miniflare@4 && node scripts/verify-audience-d1-local.mjs
// 확인 항목: D1 batch 롤백(실패 시 영수증·집계 모두 없음), 같은 배치 10회 동시 재전송 1회 반영, payload mismatch 409,
//           scheduled merge 후 리포트 API 값 일치, OAI-004 경계(E-1 자정·E-3a late 끝자락), 합성 시나리오를 실제 D1에 싣고 On-Air Insight 진단 7건·전후 비교가 Node 결과와 같은지.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(process.cwd(), 'noop.js'));
let Miniflare;
try { ({ Miniflare } = req('miniflare')); } catch (e) { console.error('miniflare가 없습니다: npm i --no-save miniflare@4'); process.exit(2); }

const ORIGIN = 'http://localhost:8790';
const mf = new Miniflare({
  modules: true,
  scriptPath: path.join(ROOT, 'audience-collector/worker/index.mjs'),
  modulesRoot: ROOT,
  compatibilityDate: '2025-09-01',
  d1Databases: ['AUDIENCE_DB_0'],
  bindings: {
    DEMO_MODE: 'true', AUDIENCE_PARTNER_PORTAL_ENABLED: 'true', AUDIENCE_COLLECTION_ENABLED: 'true', AUDIENCE_RECEIPT_KEY: 'receipt-key-receipt-key-receipt-key-0001', AUDIENCE_SHARDS: '1',
    AUDIENCE_JWT_SECRET: 'local-verify-secret-local-verify-secret', AUDIENCE_JWT_ISS: 'demo-issuer', AUDIENCE_JWT_AUD: 'audience-demo',
    AUDIENCE_TENANTS: JSON.stringify({ demo_admin: { sources: ['demo_partner'], channels: ['demo_a', 'demo_b'] } }),
    AUDIENCE_SOURCES: JSON.stringify({ demo_partner: { platforms: ['pwa'], origins: [ORIGIN], channels: { demo_a: { collection: true, dashboard: true, rights_until: '2099-01-01' }, demo_b: { collection: true, dashboard: true, rights_until: '2099-01-01' } } } })
  }
});
const results = [];
async function migrate(db) {
  for (const f of ['0001_init.sql', '0002_reference.sql']) {
    const sql = fs.readFileSync(path.join(ROOT, 'audience-collector/migrations', f), 'utf8')
      .split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
    for (const s of sql) await db.prepare(s).run();
  }
}
const check = (name, cond, detail = '') => { results.push({ name, pass: !!cond, detail }); };
try {
  const db = await mf.getD1Database('AUDIENCE_DB_0');
  await migrate(db);

  // 1) D1 batch 원자성: 두 번째 문이 NOT NULL 위반이면 첫 번째 영수증도 남지 않아야 한다
  let threw = false;
  try {
    await db.batch([
      db.prepare('INSERT INTO batch_receipts (receipt_key, source_id, payload_hash, received_min) VALUES (?1, ?2, ?3, ?4)').bind('atomic-test', 'demo_partner', 'h', 60),
      db.prepare('INSERT INTO minute_rollup (minute, source_id, platform, channel, updated_at) VALUES (?1, ?2, ?3, NULL, ?4)').bind(60, 'demo_partner', 'pwa', Date.now())
    ]);
  } catch (e) { threw = true; }
  const left = await db.prepare("SELECT COUNT(*) n FROM batch_receipts WHERE receipt_key = 'atomic-test'").first('n');
  check('D1 batch 실패 시 전체 롤백', threw && left === 0, `threw=${threw} receipts=${left}`);

  // 2) Worker 경유: 같은 배치 10회 동시 → 1회 반영
  const minute = Math.floor((Date.now() - 5 * 60_000) / 60_000) * 60;
  const body = { v: 3, source_id: 'demo_partner', batch_id: crypto.randomUUID(), platform: 'pwa', rows: [{ minute, channel: 'demo_a', played_ms: 42000, muted_ms: 0, buffering_ms: 500, starts: 1, attempts: 1, qualified5: 0, stops: 0 }] };
  const send = (b) => mf.dispatchFetch('http://collector.local/v3/collect', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(b) });
  const rs = await Promise.all(Array.from({ length: 10 }, () => send(body)));
  const statuses = await Promise.all(rs.map(async (r) => `${r.status}:${(await r.json()).status}`));
  const agg = await db.prepare('SELECT SUM(played_ms) p, SUM(batches) b FROM minute_rollup').first();
  check('동시 10회 재전송 → 집계 1회', agg.p === 42000 && agg.b === 1, `statuses=${[...new Set(statuses)].join(',')} played=${agg.p}`);
  check('응답: accepted 1 + duplicate 9', statuses.filter((s) => s === '200:accepted').length === 1 && statuses.filter((s) => s === '200:duplicate').length === 9, statuses.join(','));

  // 3) 같은 ID 다른 내용 → 409, 집계 불변
  const r3 = await send({ ...body, rows: [{ ...body.rows[0], played_ms: 1000 }] });
  const agg3 = await db.prepare('SELECT SUM(played_ms) p FROM minute_rollup').first('p');
  check('payload mismatch → 409, 집계 불변', r3.status === 409 && agg3 === 42000, `status=${r3.status} played=${agg3}`);

  // 4) scheduled merge + 리포트 API (실제 D1의 json_each·upsert 문법 확인)
  const worker = await mf.getWorker();
  await worker.scheduled({ cron: '*/15 * * * *' });
  const { signDemoJwt } = await import(path.join(ROOT, 'audience-collector/worker/auth.mjs'));
  const tok = await signDemoJwt({ iss: 'demo-issuer', aud: 'audience-demo', tenant: 'demo_admin', role: 'admin', exp: Math.floor(Date.now() / 1000) + 600 }, 'local-verify-secret-local-verify-secret');
  const day = new Date((minute + 9 * 3600) * 1000).toISOString().slice(0, 10);
  const rep = await mf.dispatchFetch(`http://collector.local/api/v3/reports/qoe?from=${day}`, { headers: { Authorization: `Bearer ${tok}` } });
  const repBody = await rep.json();
  const a = repBody.data && repBody.data.by_platform.find((x) => x.platform === 'pwa');
  check('merge → 리포트 qoe 값 일치', rep.status === 200 && a && a.attempts === 1 && a.buffering_ratio === +(500 / 42500).toFixed(4) && /^DEMO/.test(repBody.meta.banner), `status=${rep.status} ${JSON.stringify(a)}`);

  // 4b) OAI-004 경계(E-1 자정, E-3a late 끝자락)를 실제 D1 merge SQL로 확인. 실제 시계를 쓰므로 원장 행을 직접 넣고
  //     지난 merge 시각(merge_state.last_run_at)을 2시간 전으로 둔다. 수정 전 코드라면 E-3a 행이 창 밖이라 빠진다.
  {
    const { ROLLUP_SQL } = await import(path.join(ROOT, 'audience-collector/worker/ingest.mjs'));
    const { LATE_WINDOW_MS } = await import(path.join(ROOT, 'audience-collector/worker/validate.mjs'));
    const now = Date.now(); const lastRun = now - 2 * 3600_000;
    const put = (minuteSec, played) => db.prepare(ROLLUP_SQL).bind(minuteSec, 'demo_partner', 'pwa', 'unknown', 'demo_b', played, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, now);
    const edgeMin = Math.floor((lastRun - LATE_WINDOW_MS) / 60_000) * 60 + 60; // 지난 merge 직후 수락될 수 있었던 가장 이른 분
    const kstToday = new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
    const mid = Date.parse(`${kstToday}T00:00:00+09:00`) / 1000; // 가장 최근 KST 자정(24시간 이내)
    await db.batch([put(edgeMin, 7000), ...[-2, -1, 0, 1, 2].map((k) => put(mid + k * 60, 1000 * (k + 3)))]);
    await db.prepare("UPDATE merge_state SET last_run_at = ?1 WHERE name = 'rollup'").bind(lastRun).run();
    await worker.scheduled({ cron: '*/15 * * * *' });
    const edge = await db.prepare("SELECT played_ms FROM report_minute WHERE channel = 'demo_b' AND minute = ?1").bind(edgeMin).first('played_ms');
    check('E-3a 실제 D1: 지난 merge 직후 late 끝자락 행이 리포트에 반영', edge === 7000, `played=${edge}`);
    const day = async (table, col, from, to) => db.prepare(`SELECT COALESCE(SUM(played_ms), 0) s FROM ${table} WHERE channel = 'demo_b' AND ${col} >= ?1 AND ${col} < ?2 AND ${col} != ?3`).bind(from, to, edgeMin - edgeMin % 900).first('s');
    const prevM = await db.prepare("SELECT COALESCE(SUM(played_ms), 0) s FROM report_minute WHERE channel = 'demo_b' AND minute >= ?1 AND minute < ?2 AND minute != ?3").bind(mid - 86400, mid, edgeMin).first('s');
    const prev15 = await day('report_15m', 'bucket', mid - 86400, mid);
    const curM = await db.prepare("SELECT COALESCE(SUM(played_ms), 0) s FROM report_minute WHERE channel = 'demo_b' AND minute >= ?1 AND minute < ?2").bind(mid, mid + 86400).first('s');
    const cur15 = await day('report_15m', 'bucket', mid, mid + 86400);
    check('E-1 실제 D1: KST 자정 00:00 분은 다음 날짜, 1분 합계 = 15분 합계', prevM === 3000 && prev15 === 3000 && curM === 12000 && cur15 === 12000, `prev=${prevM}/${prev15} cur=${curM}/${cur15}`);
  }
} catch (e) {
  check('실행', false, e.stack || String(e));
} finally {
  await mf.dispose();
}

// 5) 합성 시나리오를 실제 workerd D1에 싣고 리포트 엔진 SQL(json_each·EXISTS·정수 나눗셈)을 확인한다
const { generateScenario, loadScenario } = await import(path.join(ROOT, 'scripts/generate-onair-scenario.mjs'));
const { scenarioEnv, scenarioToken, AS_OF_SEC } = await import(path.join(ROOT, 'audience-collector/tests/scenario-env.mjs'));
const { handleReport } = await import(path.join(ROOT, 'audience-collector/worker/index.mjs'));
const nodeEnv = await scenarioEnv();
const plain = Object.fromEntries(Object.entries(nodeEnv).filter(([, v]) => typeof v === 'string'));
const mf2 = new Miniflare({ modules: true, scriptPath: path.join(ROOT, 'audience-collector/worker/index.mjs'), modulesRoot: ROOT, compatibilityDate: '2025-09-01', d1Databases: ['AUDIENCE_REPORT_DB'], bindings: plain });
try {
  const db = await mf2.getD1Database('AUDIENCE_REPORT_DB');
  await migrate(db);
  await loadScenario(db, generateScenario());
  const tok = await scenarioToken({ exp: Math.floor(Date.now() / 1000) + 600 });
  const tokNode = await scenarioToken();
  for (const name of ['diagnostics', 'compare', 'programs', 'quality']) {
    const real = await (await mf2.dispatchFetch(`http://collector.local/api/v3/reports/${name}`, { headers: { Authorization: `Bearer ${tok}` } })).json();
    const node = await (await handleReport(new Request(`http://x/api/v3/reports/${name}`, { headers: { Authorization: `Bearer ${tokNode}` } }), nodeEnv, AS_OF_SEC)).json();
    const same = JSON.stringify(real.data) === JSON.stringify(node.data);
    const extra = name === 'diagnostics' ? ` cards=${(real.data.cards || []).map((c) => c.key).join(',')}` : '';
    check(`실제 D1 = Node 시뮬레이터: ${name}`, same && (name !== 'diagnostics' || real.data.cards.length === 7), extra || (same ? '' : JSON.stringify(real).slice(0, 300)));
  }
} catch (e) {
  check('시나리오 실행', false, e.stack || String(e));
} finally {
  await mf2.dispose();
}
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
