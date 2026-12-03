// fixture 원장 합계와 1분/15분/일 집계가 정확히 같은지 확인한다(가상 데이터, 로컬 D1 에뮬레이터).
// 순서를 섞고 일부 배치를 중복 재전송해도 결과가 같아야 한다. merge 재실행도 같은 결과.
//   node scripts/verify-audience-rollups.mjs [--shards 4]
import { generate } from './generate-audience-fixtures.mjs';
import { createD1 } from '../audience-collector/tests/d1-shim.mjs';
import { MIGRATIONS } from '../audience-collector/tests/helpers.mjs';
import { handleCollect, runScheduled } from '../audience-collector/worker/index.mjs';

export async function verify({ shards = 4, seed = 11 } = {}) {
  const fx = generate({ seed, sessions: 80, hours: 4 });
  const env = {
    DEMO_MODE: 'true', AUDIENCE_COLLECTION_ENABLED: 'true', AUDIENCE_RECEIPT_KEY: 'receipt-key-receipt-key-receipt-key-0001', AUDIENCE_SHARDS: String(shards),
    AUDIENCE_SOURCES: JSON.stringify({ demo_partner: { platforms: ['pwa'], origins: ['http://localhost:8790'], channels: Object.fromEntries(['demo_a', 'demo_b', 'demo_c'].map((c) => [c, { collection: true, dashboard: true, rights_until: '2099-01-01' }])) } }),
    AUDIENCE_REPORT_DB: createD1(MIGRATIONS)
  };
  for (let i = 0; i < shards; i += 1) env[`AUDIENCE_DB_${i}`] = createD1(MIGRATIONS);
  const now = fx.meta.startMs + (fx.meta.hours + 8) * 3600_000; // 최장 세션(약 2.4시간)보다 뒤, late window(23h) 안
  // 섞기 + 30% 중복 재전송
  const order = [...fx.batches, ...fx.batches.filter((_, i) => i % 3 === 0)].sort((a, b) => (a.batch_id > b.batch_id ? 1 : -1));
  const outcomes = {};
  for (const b of order) {
    const r = await handleCollect(new Request('http://x/v3/collect', { method: 'POST', headers: { Origin: 'http://localhost:8790' }, body: JSON.stringify(b) }), env, now);
    const k = `${r.status}:${(await r.json()).status}`; outcomes[k] = (outcomes[k] || 0) + 1;
  }
  await runScheduled(env, now);
  await runScheduled(env, now); // 재실행
  const db = env.AUDIENCE_REPORT_DB.raw;
  const truthTotal = Object.values(fx.truth).reduce((a, b) => a + b, 0);
  const m1 = db.prepare('SELECT minute, channel, SUM(played_ms) p FROM report_minute GROUP BY minute, channel').all();
  let mismatches = 0;
  for (const r of m1) if (fx.truth[`${r.minute}|${r.channel}`] !== r.p) mismatches += 1;
  if (m1.length !== Object.keys(fx.truth).length) mismatches += Math.abs(m1.length - Object.keys(fx.truth).length);
  const q15 = db.prepare('SELECT SUM(played_ms) p FROM report_15m').get().p;
  const daily = db.prepare("SELECT strftime('%Y-%m-%d', bucket, 'unixepoch') d, SUM(played_ms) p FROM report_15m GROUP BY d").all();
  const dailySum = daily.reduce((a, r) => a + r.p, 0);
  const rev = db.prepare('SELECT MAX(revision) r FROM report_15m').get().r;
  const ok = mismatches === 0 && q15 === truthTotal && dailySum === truthTotal && rev === 1;
  return { ok, batches: fx.batches.length, sent: order.length, outcomes, truthTotal, minuteCells: m1.length, mismatches, q15, dailySum, maxRevision: rev };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const shards = Number((process.argv.find((a, i, arr) => arr[i - 1] === '--shards')) || 4);
  verify({ shards }).then((r) => { console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 1); });
}
